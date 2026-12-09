import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ID = /^[a-f0-9-]{36}$/;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_CHANGES = 500;

export class PaperGitError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const fail = (code) => { throw new PaperGitError(code); };
const nul = (value) => value.split('\0').filter(Boolean);
const assertHash = (value) => { if (typeof value !== 'string' || !HEX.test(value)) fail('bad-version'); };
const digest = (data) => data === null ? null : createHash('sha256').update(data).digest('hex');

export function paperPath(path) {
  if (typeof path !== 'string' || !path || /[\\:\x00-\x1f\x7f]/u.test(path) ||
    path.split('/').some((p) => !p || p === '.' || p === '..' || /^\.git[. ]*$/i.test(p) || /[. ]$/.test(p))) {
    fail('bad-path');
  }
  return path;
}

function selectablePath(path) {
  try {
    paperPath(path);
    return !/(^|\/)(?:\.env(?:\..*)?|\.DS_Store|Thumbs\.db|id_(?:rsa|dsa|ecdsa|ed25519))$|\.(?:pdf|aux|bbl|blg|fls|fdb_latexmk|log|synctex(?:\.gz)?|pem|key|p12|pfx)$/i.test(path);
  } catch {
    return false;
  }
}

function gitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG|EXTERNAL_DIFF|TRACE)/i.test(key)) {
      delete env[key];
    }
  }
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_LITERAL_PATHSPECS: '1',
    GIT_NO_REPLACE_OBJECTS: '1' };
}

export async function git(root, args, options = {}) {
  const result = await exec('git', [
    '-c', 'core.fsmonitor=false',
    '-c', 'http.followRedirects=false',
    '-c', 'protocol.allow=never',
    '-c', 'protocol.https.allow=always',
    '-c', 'protocol.ssh.allow=always',
    ...args
  ], { cwd: root, env: gitEnv(), windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, ...options });
  return result.stdout;
}

async function gitOptional(root, args) {
  try {
    return (await git(root, args)).trim();
  } catch (error) {
    if (error.code === 1) return null;
    throw error;
  }
}

export async function projectRoot(path, active) {
  if (typeof path !== 'string' || typeof active !== 'string') fail('wrong-project');
  const [root, current] = await Promise.all([realpath(path), realpath(active)]);
  if (root !== current || !(await stat(root)).isDirectory()) fail('wrong-project');
  return root;
}

export async function repoRoot(root) {
  let top;
  try {
    top = await git(root, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (error.code === 'ENOENT') fail('no-git');
    if (/not a git repository/i.test(error.stderr || '')) return false;
    fail('unsafe-repo');
  }
  if (await realpath(top.replace(/\r?\n$/, '')) !== root) fail('parent-repo');
  return true;
}

export async function requireRepo(root) {
  if (!await repoRoot(root)) fail('no-repo');
}

export async function initRepo(root) {
  if (!await repoRoot(root)) await git(root, ['init', '--initial-branch=main']);
}

export async function branchState(root) {
  await requireRepo(root);
  const [branch, head] = await Promise.all([
    gitOptional(root, ['symbolic-ref', '-q', '--short', 'HEAD']),
    gitOptional(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  ]);
  return { branch, head };
}

async function fileAt(root, path, allowMissingParent = false) {
  const parts = paperPath(path).split('/');
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info && (allowMissingParent || i === parts.length - 1)) return { file: join(root, ...parts), info: null };
    if (!info || (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())) fail('unsafe-path');
    if (process.platform === 'win32' && await realpath(current) !== current) fail('unsafe-path');
  }
  return { file: current, info: await lstat(current) };
}

async function initialChanges(root) {
  const dir = await mkdtemp(join(tmpdir(), 'typwriter-index-'));
  try {
    await git(dir, ['init', '--bare', '--template=']);
    return await git(root, [`--git-dir=${dir}`, `--work-tree=${root}`, 'ls-files', '--others', '--exclude-standard', '-z']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function changesAt(root, hasRepo) {
  const status = hasRepo
    ? await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])
    : await initialChanges(root);
  const entries = nul(status).map((item) => hasRepo ? { path: item.slice(3), state: item.slice(0, 2) } : { path: item, state: '??' });
  const eligible = entries.filter(({ path }) => selectablePath(path));
  return {
    changes: eligible.slice(0, MAX_CHANGES),
    excluded: entries.length - eligible.length,
    truncated: eligible.length > MAX_CHANGES
  };
}

async function history(root, head) {
  if (!head) return [];
  const fields = (await git(root, ['log', '--no-show-signature', '-60', '-z', '--format=%H%x00%aI%x00%s', head])).split('\0');
  const items = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    items.push({ hash: fields[i], date: fields[i + 1], name: fields[i + 2] || fields[i].slice(0, 7) });
  }
  return items;
}

export async function paperStatus(root) {
  const hasRepo = await repoRoot(root);
  if (!hasRepo) {
    return { hasRepo, branch: null, head: null, history: [], recoveries: [], ...await changesAt(root, false) };
  }
  const { branch, head } = await branchState(root);
  const [changes, versions, recoveries] = await Promise.all([changesAt(root, true), history(root, head), listRecovery(root)]);
  return { hasRepo, branch, head, history: versions, recoveries, ...changes };
}

export async function savePaper(root, name, paths) {
  if (typeof name !== 'string' || !name.trim() || name.length > 160 || /[\r\n\x00]/.test(name)) fail('bad-name');
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_CHANGES || !paths.every(selectablePath)) fail('bad-path');
  await initRepo(root);
  const { branch } = await branchState(root);
  if (!branch) fail('detached');
  const selected = [...new Set(paths)];
  const { changes } = await changesAt(root, true);
  const states = new Map(changes.map(({ path, state }) => [path, state]));
  for (const path of selected) {
    if (!states.has(path)) fail('changed-files');
    await fileAt(root, path, states.get(path).includes('D'));
    if (/U|AA|DD/.test(states.get(path))) fail('conflict');
  }
  const newFiles = selected.filter((path) => states.get(path) === '??');
  // --only preserves unrelated staged work. Git requires intent-to-add on selected new files.
  if (newFiles.length) await git(root, ['add', '--intent-to-add', '--', ...newFiles]);
  try {
    await git(root, ['commit', '--only', '-m', name.trim(), '--', ...selected], { timeout: 30_000 });
  } catch (error) {
    if (newFiles.length) await git(root, ['rm', '--cached', '--ignore-unmatch', '--', ...newFiles]).catch(() => {});
    if (/identity unknown|auto-detect email/i.test(error.stderr || '')) fail('git-identity');
    fail('save-failed');
  }
  return branchState(root);
}

async function knownVersion(root, hash) {
  assertHash(hash);
  const { head } = await branchState(root);
  if (!head) fail('bad-version');
  try {
    await git(root, ['merge-base', '--is-ancestor', hash, head]);
  } catch {
    fail('bad-version');
  }
}

export async function versionFiles(root, hash) {
  await knownVersion(root, hash);
  const files = nul(await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', hash, '--']));
  return files.filter(selectablePath).slice(0, MAX_CHANGES);
}

export async function comparePaper(root, hash, path) {
  await knownVersion(root, hash);
  paperPath(path);
  const diff = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', hash, '--', path]);
  return diff.slice(0, 200_000);
}

async function recoveryDir(root) {
  const dir = (await git(root, ['rev-parse', '--absolute-git-dir'])).replace(/\r?\n$/, '');
  return join(dir, 'typwriter-recovery');
}

async function listRecovery(root) {
  const dir = await recoveryDir(root);
  const files = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const list = await Promise.all(files.filter((item) => item.isFile() && ID.test(item.name)).slice(0, 100).map(async ({ name: id }) => {
    try {
      const { path, date } = JSON.parse(await readFile(join(dir, id), 'utf8'));
      return { id, path: paperPath(path), date };
    } catch {
      return null;
    }
  }));
  return list.filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
}

async function currentFile(root, path) {
  const { file, info } = await fileAt(root, path);
  if (info?.size > MAX_FILE) fail('file-too-large');
  return { file, info, current: info ? await readFile(file) : null };
}

async function changeFile(file, data, mode) {
  if (data === null) {
    await unlink(file);
    return;
  }
  const temporary = join(dirname(file), `.typwriter-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: mode ? mode & 0o777 : 0o644 });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function historicalFile(root, hash, path) {
  const [entry] = nul(await git(root, ['ls-tree', '-z', hash, '--', path]));
  if (!entry || !/^100(?:644|755) blob /.test(entry)) fail('no-old-file');
  const object = entry.split(' ')[2]?.split('\t')[0];
  assertHash(object);
  if (Number(await git(root, ['cat-file', '-s', object])) > MAX_FILE) fail('file-too-large');
  return git(root, ['cat-file', 'blob', object], { encoding: 'buffer' });
}

async function replaceWithRecovery(root, path, { file, info, current }, replacement) {
  if (replacement.length > MAX_FILE) fail('file-too-large');
  if (digest(current) === digest(replacement)) fail('already-restored');
  const dir = await recoveryDir(root);
  await mkdir(dir, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(dir)).isDirectory()) fail('unsafe-path');
  const id = randomUUID();
  const backup = join(dir, id);
  await writeFile(backup, JSON.stringify({
    path, date: new Date().toISOString(), current: current?.toString('base64') ?? null, mode: info?.mode, restored: digest(replacement)
  }), { flag: 'wx', mode: 0o600 });
  try {
    if (digest((await currentFile(root, path)).current) !== digest(current)) fail('changed-files');
    await changeFile(file, replacement, info?.mode);
  } catch (error) {
    await unlink(backup).catch(() => {});
    throw error;
  }
  return id;
}

export async function restorePaper(root, hash, path) {
  await knownVersion(root, hash);
  const working = await currentFile(root, path);
  return replaceWithRecovery(root, path, working, await historicalFile(root, hash, path));
}

function decodePaperText(data) {
  if (!data || data.includes(0)) fail('not-text-file');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    fail('not-text-file');
  }
}

const normalizeLines = (text) => text.replace(/\r\n?/g, '\n');
const withoutBom = (text) => text.replace(/^\uFEFF/u, '');

async function excerptFiles(root, hash, path) {
  await knownVersion(root, hash);
  const working = await currentFile(root, path);
  const raw = decodePaperText(working.current);
  const historical = withoutBom(decodePaperText(await historicalFile(root, hash, path)));
  return { working, raw, historical: normalizeLines(historical), revision: digest(working.current) };
}

export async function readExcerpts(root, hash, path) {
  const { raw, historical, revision } = await excerptFiles(root, hash, path);
  return { current: normalizeLines(withoutBom(raw)), historical, revision };
}

function validRange(text, range) {
  const lowSurrogate = (offset) => {
    const code = text.charCodeAt(offset);
    return code >= 0xDC00 && code <= 0xDFFF;
  };
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) ||
    range[0] < 0 || range[0] >= range[1] || range[1] > text.length || range.some(lowSurrogate)) fail('bad-excerpt');
  return range;
}

function rawOffset(text, offset) {
  let raw = 0;
  for (let i = 0; i < offset; i++) {
    raw += text[raw] === '\r' && text[raw + 1] === '\n' ? 2 : 1;
  }
  return raw;
}

export async function restoreExcerpt(root, hash, path, expected, oldRange, currentRange) {
  const { working, raw, historical, revision } = await excerptFiles(root, hash, path);
  if (revision !== expected) fail('excerpt-changed');
  const text = withoutBom(raw);
  const [oldStart, oldEnd] = validRange(historical, oldRange);
  const [start, end] = validRange(normalizeLines(text), currentRange).map((offset) => rawOffset(text, offset));
  const newline = /\r\n?|\n/.exec(text.slice(start, end))?.[0] ?? /\r\n?|\n/.exec(text)?.[0] ?? '\n';
  const replacement = historical.slice(oldStart, oldEnd).replace(/\n/g, newline);
  const bom = raw.length === text.length ? '' : '\uFEFF';
  return replaceWithRecovery(root, path, working, Buffer.from(bom + text.slice(0, start) + replacement + text.slice(end)));
}

export async function undoRestore(root, id) {
  await requireRepo(root);
  if (typeof id !== 'string' || !ID.test(id)) fail('bad-version');
  const backup = join(await recoveryDir(root), id);
  if (!(await lstat(backup)).isFile()) fail('unsafe-path');
  const saved = JSON.parse(await readFile(backup, 'utf8'));
  const { file, current } = await currentFile(root, saved.path);
  if (digest(current) !== saved.restored) fail('restore-changed');
  await changeFile(file, saved.current === null ? null : Buffer.from(saved.current, 'base64'), saved.mode);
  await unlink(backup);
}
