// 沙箱化的 Git 引擎：源代码管理面板、文件树徽标与「历史」背后的 git:* 通道，
// 由 src/browser/shim.js 挂到 window.texpileNative 上。
//
// 渲染端（app/）是按 Texpile 的 Electron git 服务编译的（electron/src/git/*），
// 所以这里的每个函数都按渲染端发送的参数顺序接收，并返回它读取的形状：
// { ok, reason: 'no-git' | 'not-a-repo' | 'unsafe', failure, error, ... }。
// 渲染端的顺序与名字的直白读法不同时，以渲染端为准：
// gitRestore(root, hash, message)、gitSync(root, message)、gitCombine(root, message)。
//
// 沙箱规则，对每次调用都生效：
//   - git 只通过 execFile('git', argv) 运行，绝不经过 shell；带 windowsHide、32 MiB 输出上限、
//     GIT_TERMINAL_PROMPT=0（没有东西能等在一个没人看得见的终端上）、LC_ALL=C（失败按 git 的
//     英文措辞分类）和 `-c core.quotepath=false`，中文或其它非 ASCII 论文路径按磁盘原样返回。
//   - 根目录和每个文件参数都用 assertInsideRoots 做 realpath 围栏，限制在 allowedRoots() 内
//     （否则 EACCES），git 的 cwd 永远是围栏内的文件夹。继承的 GIT_DIR、GIT_WORK_TREE 之类被
//     丢弃，环境无法把 git 指向另一个仓库。
//   - ref、分支名、远端名与 URL 在进入 argv 前先校验；所有路径都放在 `--` 之后，并作为
//     :(literal) pathspec：`-n` 与 `figure[1].typ` 都不再有特殊含义。
//   - 仓库起点在已打开文件夹之上时，仓库按该文件夹范围使用，但重写整个工作树的操作
//     （switch、sync、combine）在那里被拒绝：它们会改动所有允许根之外的文件。
//   - 仓库自己的配置不能让一次单纯的状态读取启动程序（core.fsmonitor 被强制关闭），
//     也不能让 fetch 使用会执行命令的 ext:: 传输。
//   - 只有围栏越界会抛错（EACCES，与 fs:* 处理器一致）；git 失败一律 resolve。
//
// 移植自 ORCA-TypstWriter/src/orca/orca-git.js（去掉 Orca CLI 依赖），并补齐上游
// electron/src/git/* 里的 git:push、git:fileLog、git:clone（带进度）、git:cancelClone。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_BUFFER = 32 * 1024 * 1024;
const READ_TIMEOUT_MS = 2 * 60_000;
/** 提交、切换与合并会跑作者的钩子与过滤器（Git LFS），还可能等 gpg */
const WRITE_TIMEOUT_MS = 10 * 60_000;
const NET_TIMEOUT_MS = 10 * 60_000;
/** 自动检查新版本不问任何人，所以更早放弃 */
const QUIET_FETCH_TIMEOUT_MS = 3 * 60_000;
/** 「这个文件夹是不是仓库」的答案复用多久：状态轮询很频繁 */
const REPO_RECHECK_MS = 3000;
/** Windows 命令行上限 32,767 字符 */
const MAX_CLI_LENGTH = 30000;
/** 新文件至少这么多的文件夹显示为一行 */
export const FOLDER_ROW_AT = 200;
/** 超过此数的行不进状态列表，列表会说明一共多少行 */
export const MAX_ROWS = 2000;
const MAX_LOG = 2000;
const MAX_MESSAGE_BYTES = 16000;

/** 这里每个 git 都带的 `-c` 设置；命令行配置优先于仓库自己的 */
const BASE_CONFIG = [
  '-c',
  'core.quotepath=false',
  // 项目的 .git/config 可以为每次 status 指定一个要运行的程序：显式关闭，新旧 git 都认
  '-c',
  'core.fsmonitor=false',
  '-c',
  'color.ui=false',
  // 作者的 `true` 会把 gpg 的输出混进日志，被解析成一个版本
  '-c',
  'log.showSignature=false'
];
/** 会连到远端的命令：ext:: 会执行命令而不是取回任何东西 */
const NET_CONFIG = ['-c', 'protocol.ext.allow=never'];

/** 会把 git 指向围栏 cwd 之外另一个仓库的继承变量 */
const REDIRECTING_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX'
]);

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';
const fold = (s) => (CASE_INSENSITIVE ? String(s).toLowerCase() : String(s));

// ---- 围栏 ----------------------------------------------------------------------------------------

/** 即使目标叶子还不存在也能规范化路径：向上找到最深的存在的祖先，realpath 后再拼回去 */
async function canonicalizePath(targetPath) {
  let cur = resolve(String(targetPath || ''));
  const trailing = [];
  for (;;) {
    try {
      const real = await realpath(cur);
      return trailing.length ? join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return null;
      trailing.push(basename(cur));
      cur = parent;
    }
  }
}

function isWithinBase(realRoot, canonicalTarget) {
  const r = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const t = process.platform === 'win32' ? canonicalTarget.toLowerCase() : canonicalTarget;
  const rel = relative(r, t);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * 用 realpath 守住工作区边界。allowedRoots 为空或 targetPath 逃出每个根时抛 EACCES。
 * 返回规范化后的绝对路径（后续所有 git 调用都用它）。
 */
export async function assertInsideRoots(targetPath, allowedRoots) {
  const roots = (Array.isArray(allowedRoots) ? allowedRoots : []).filter((r) => typeof r === 'string' && r.trim());
  if (!roots.length || !targetPath || !String(targetPath).trim()) {
    throw Object.assign(new Error('EACCES: path outside allowed workspace roots'), { code: 'EACCES' });
  }
  const canonicalTarget = await canonicalizePath(targetPath);
  if (!canonicalTarget) {
    throw Object.assign(new Error(`EACCES: unresolvable path ${targetPath}`), { code: 'EACCES' });
  }
  for (const root of roots) {
    const realRoot = await realpath(resolve(root)).catch(() => null);
    if (realRoot && isWithinBase(realRoot, canonicalTarget)) return canonicalTarget;
  }
  throw Object.assign(new Error(`EACCES: path outside allowed workspace roots (${targetPath})`), { code: 'EACCES' });
}

// ---- 进程 ----------------------------------------------------------------------------------------

/**
 * 这里每个 git 的环境：用户自己的（~/.gitconfig、凭据助手、ssh agent 都能用），
 * 去掉会重定向仓库的变量，再加上固定的沙箱设置。
 * GIT_OPTIONAL_LOCKS=0 让状态轮询不去拿 .git/index.lock（曾让同一时刻的提交失败）。
 * GIT_EDITOR=':' 是 git 自己的「不用编辑器」，不会有隐藏的编辑器窗口挂住。
 */
function gitEnv(extra) {
  const inherited = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !REDIRECTING_ENV.has(key.toUpperCase())) inherited[key] = value;
  }
  return {
    ...inherited,
    ...(extra || {}),
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    LANGUAGE: 'en',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_EDITOR: ':',
    GIT_MERGE_AUTOEDIT: 'no'
  };
}

/**
 * 一次 git 进程。永不 reject：
 * { ok, code, stdout, stderr, missing, timedOut, tooLarge, cancelled, error }。
 * `onStderrLine` 给需要边跑边看的命令（clone --progress）用；`signal` 中止时杀掉子进程并标记 cancelled。
 */
function runGit(args, { cwd, timeoutMs = READ_TIMEOUT_MS, env = null, net = false, onStderrLine = null, signal = null } = {}) {
  const argv = [...BASE_CONFIG, ...(net ? NET_CONFIG : []), ...args];
  return new Promise((done) => {
    const settle = (fields) =>
      done({
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        missing: false,
        timedOut: false,
        tooLarge: false,
        cancelled: false,
        error: null,
        timeoutMs,
        ...fields
      });
    let child;
    let cancelled = false;
    try {
      child = execFile(
        'git',
        argv,
        { cwd, windowsHide: true, maxBuffer: MAX_BUFFER, env: gitEnv(env), timeout: timeoutMs, encoding: 'utf8' },
        (err, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : String(stdout ?? '');
          const errOut = typeof stderr === 'string' ? stderr : String(stderr ?? '');
          if (!err) return settle({ ok: true, code: 0, stdout: out, stderr: errOut });
          const tooLarge = err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
          settle({
            code: typeof err.code === 'number' ? err.code : null,
            stdout: out,
            stderr: errOut,
            // ENOENT 也是 cwd 消失时的样子；只有 git 不在才算缺 git
            missing: err.code === 'ENOENT' && (!cwd || existsSync(cwd)),
            timedOut: Boolean(err.killed) && !tooLarge && !cancelled,
            tooLarge,
            cancelled,
            error: String(err.message || err).split(/\r?\n/)[0]
          });
        }
      );
    } catch (e) {
      // argv 根本给不了 git（比如有 NUL 字节）
      settle({ error: String(e?.message || e) });
      return;
    }
    if (onStderrLine && child.stderr) {
      let pending = '';
      child.stderr.on('data', (chunk) => {
        pending += String(chunk);
        let at;
        while ((at = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, at).replace(/\r$/, '');
          pending = pending.slice(at + 1);
          try {
            onStderrLine(line);
          } catch {
            /* 进度回调出错不影响 git 本身 */
          }
        }
      });
      child.stderr.on('end', () => {
        if (!pending.trim()) return;
        try {
          onStderrLine(pending.replace(/\r$/, ''));
        } catch {
          /* ignore */
        }
      });
    }
    if (signal) {
      if (signal.aborted) {
        cancelled = true;
        child.kill('SIGTERM');
      } else {
        signal.addEventListener(
          'abort',
          () => {
            cancelled = true;
            child.kill('SIGTERM');
          },
          { once: true }
        );
      }
    }
  });
}

const textOf = (r) => `${r.stdout || ''}\n${r.stderr || ''}`;

function messageOf(r) {
  if (r.timedOut) return `git did not finish within ${Math.max(1, Math.round(r.timeoutMs / 60000))} min and was stopped`;
  if (r.tooLarge) return 'git printed more than 32 MiB';
  const text = (r.stderr || '').trim() || (r.stdout || '').trim() || r.error || `git exited with code ${r.code ?? '?'}`;
  return text.slice(0, 4000);
}

// 另一个 git 正持有锁：终端、其它编辑器
const LOCKED_RE = /index\.lock|unable to create '[^']*\.lock'|cannot lock ref/i;
// "cannot lock ref 'refs/heads/draft/v2': 'refs/heads/draft' exists"：名字冲突，等多久都没用
const NAME_CLASH_RE = /exists; cannot create|cannot lock ref '[^']*': '[^']*' exists/i;

/** 仓库被锁时再来一次，像 VS Code 那样：最多再试十次，一共约 19 秒 */
async function retryLocked(attempt) {
  for (let n = 1; ; n++) {
    const r = await attempt();
    const text = textOf(r);
    if (r.ok || n > 10 || !LOCKED_RE.test(text) || NAME_CLASH_RE.test(text)) return r;
    await new Promise((wake) => setTimeout(wake, n * n * 50));
  }
}

const OK_RUN = Object.freeze({ ok: true, code: 0, stdout: '', stderr: '', missing: false, timedOut: false, tooLarge: false, error: null });

/** 文件列表切成能放进一行命令的块，连每个路径周围的引号和空格一起算 */
export function* splitInChunks(items, max = MAX_CLI_LENGTH) {
  let chunk = [];
  let length = 0;
  for (const item of items) {
    const cost = item.length + 3;
    if (length + cost > max && chunk.length) {
      yield chunk;
      chunk = [];
      length = 0;
    }
    chunk.push(item);
    length += cost;
  }
  if (chunk.length) yield chunk;
}

async function runInChunks(items, run) {
  let last = OK_RUN;
  for (const chunk of splitInChunks(items)) {
    last = await run(chunk);
    if (!last.ok) return last;
  }
  return last;
}

/** 给不能切块的命令（commit）：超过上限时列表放进文件（git 2.25+） */
async function withPathspecs(specs, run) {
  const parts = [...splitInChunks(specs)];
  if (parts.length <= 1) return run(['--', ...(parts[0] ?? [])]);
  const dir = await mkdtemp(join(tmpdir(), 'typwriter-pathspec-'));
  try {
    const file = join(dir, 'paths');
    await writeFile(file, specs.join('\0'));
    return await run([`--pathspec-from-file=${file}`, '--pathspec-file-nul']);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- 校验 -----------------------------------------------------------------------------------------

/** 来自窗口的版本号：HEAD 或提交哈希，可带一步父级。其它一律在到达 git 前拒绝，
 *  尤其是以 '-' 开头的（`--output=<path>` 会写文件） */
export function isShowableRef(ref) {
  return typeof ref === 'string' && /^(HEAD|[0-9a-f]{4,64})(\^[0-9]?|~[0-9]{1,4})?$/i.test(ref);
}

const isCommitHash = (ref) => typeof ref === 'string' && /^[0-9a-f]{4,64}$/i.test(ref);

/** git 的 ref 名规则（check-ref-format --branch），另外：永不当选项，永远没有空格 */
export function isBranchName(name) {
  if (typeof name !== 'string' || !name || name.length > 255) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  if (name === '@' || name === 'HEAD') return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false;
  return name.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

/** 远端名会进入 ref 与配置键；这些是值得输入的 */
export function isRemoteName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.endsWith('.lock') && !name.includes('..');
}

/** 地址是位置参数：以 '-' 开头的会被当选项；ext:: 与 fd:: 传输会执行命令而不是取回东西 */
export function isRemoteUrl(url) {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  // eslint-disable-next-line no-control-regex
  return !!u && u.length <= 2048 && !u.startsWith('-') && !/[\s\x00-\x1f\x7f]/.test(u) && !/^(ext|fd)::/i.test(u);
}

/** git 能作为单个参数接受的消息：非空、没有 NUL、短到能放进命令行 */
function badMessage(message, { required = true } = {}) {
  if (typeof message !== 'string' || !message.trim()) return required ? 'A commit message is required' : null;
  if (message.includes('\0')) return 'The message contains a NUL character';
  if (Buffer.byteLength(message, 'utf8') > MAX_MESSAGE_BYTES) return 'The message is too long';
  return null;
}

/** 合并用的 `-m` 与消息，或者什么都不给、让 git 用自己的 */
function mergeMessage(message) {
  const text = typeof message === 'string' ? message.trim() : '';
  return text ? ['-m', text] : [];
}

// eslint-disable-next-line no-control-regex
const IDENT_BAD = /[\x00-\x1f\x7f<>]/;

/** 一个文件夹名，不是路径：没有分隔符，没有 Windows 拒绝的字符，不是 . 或 .. */
export function isFolderName(name) {
  if (typeof name !== 'string') return false;
  const refused = [...name].some((c) => c.charCodeAt(0) < 32 || '/\\:*?"<>|'.includes(c));
  return !!name && name === name.trim() && !refused && name !== '.' && name !== '..';
}

// 一个别的账号看不到的私有仓库，在 GitHub 与 GitLab 上看起来像不存在，所以这句话要两边都查；
// 在明确说出来的登录失败之后再查。
const NOT_FOUND_RE = /repository not found|does not appear to be a git repository|returned error: 404|not found|does not exist/i;

/** 为什么克隆没有发生：'exists' | 'not-found' | 'invalid' | 'auth' | 'network' | 'cancelled' | 'checkout' | 'other' */
export function classifyCloneError(message) {
  const push = classifyPushError(message);
  if (push === 'auth') return 'auth';
  // 这个账号无权读取的仓库，从外面看就像不存在
  if (push === 'forbidden') return 'not-found';
  if (NOT_FOUND_RE.test(String(message ?? ''))) return 'not-found';
  return push === 'network' ? 'network' : 'other';
}

/**
 * `git clone --progress` 写在 stderr 上的一行，解析成 { stage, percent }（stage 为小写：
 * 'receiving'、'resolving'、'counting'…，与 simple-git 的进度插件同名）。不是进度的行返回 null。
 */
export function parseCloneProgress(line) {
  const text = String(line ?? '').replace(/^remote:\s?/, '').trim();
  const m = /^(Enumerating|Counting|Compressing|Receiving|Resolving|Updating|Checking out)(?: objects| deltas| files)?:\s+(\d+)%/i.exec(text);
  if (!m) return null;
  return { stage: m[1].toLowerCase(), percent: Number(m[2]) };
}

// ---- 解析 ------------------------------------------------------------------------------------------

const statusCode = (c) => (!c || c === '.' ? ' ' : c);

function nthSpace(s, n) {
  let at = -1;
  for (let k = 0; k < n; k++) {
    at = s.indexOf(' ', at + 1);
    if (at < 0) return -1;
  }
  return at;
}

/**
 * `git status --porcelain=v2 --branch -z`，翻译成 porcelain v1 的词汇，也就是渲染端读的：
 * x/y 未改动是 ' '，未跟踪是 '?'。路径是仓库相对的，与 git 打印的一致。
 */
export function parseStatusV2(raw) {
  const out = { branch: null, detached: false, head: '', upstream: null, ab: null, files: [] };
  const records = String(raw ?? '').split('\0');
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      const space = rec.indexOf(' ', 2);
      const key = space < 0 ? rec.slice(2) : rec.slice(2, space);
      const value = space < 0 ? '' : rec.slice(space + 1);
      if (key === 'branch.oid') out.head = value === '(initial)' ? '' : value;
      else if (key === 'branch.head') {
        out.detached = value === '(detached)';
        out.branch = out.detached ? null : value;
      } else if (key === 'branch.upstream') out.upstream = value || null;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) out.ab = [Number(m[1]), Number(m[2])];
      }
      continue;
    }
    const kind = rec[0];
    if (kind === '1' || kind === '2' || kind === 'u') {
      // 普通、重命名/复制与未合并记录在路径前分别有 8、9、10 个字段
      const at = nthSpace(rec, kind === '1' ? 8 : kind === '2' ? 9 : 10);
      if (at < 0) continue;
      const file = { path: rec.slice(at + 1), x: statusCode(rec[2]), y: statusCode(rec[3]) };
      // 重命名在它后面那条记录里说明它从哪来
      if (kind === '2') file.from = records[++i] ?? '';
      out.files.push(file);
    } else if (kind === '?') {
      out.files.push({ path: rec.slice(2), x: '?', y: '?' });
    }
  }
  return out;
}

/** git 的未合并状态码：任一侧是 U，或两侧都新增/删除了同一路径 */
export function isUnmerged(x, y) {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

// git 在标题或作者名里不会输出的仅有两个字节
const LOG_FORMAT = '%x00%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1e%b';

export function parseGitLog(raw) {
  const entries = [];
  for (const chunk of String(raw ?? '').split('\x00')) {
    if (!chunk.trim()) continue;
    const [hash, short, author, date, parents, ...rest] = chunk.trim().split('\x1f');
    // 消息放最后，消息里的分隔符不会挤乱前面的字段
    const [subject, ...bodyParts] = rest.join('\x1f').split('\x1e');
    if (!hash) continue;
    const body = bodyParts.join('\x1e').trim();
    entries.push({
      hash,
      short: short ?? '',
      author: author ?? '',
      date: date ?? '',
      parentCount: (parents ?? '').trim() ? (parents ?? '').trim().split(/\s+/).length : 0,
      subject: (subject ?? '').trim(),
      ...(body ? { body } : {})
    });
  }
  return entries;
}

/** `git log -z --format=%x01%H --name-only`：每个版本的哈希与文件在其中的名字（仓库相对） */
export function parseFileNames(raw) {
  const out = new Map();
  let hash = '';
  for (const token of String(raw ?? '').split('\0')) {
    if (token.startsWith('\x01')) hash = token.slice(1).trim();
    else if (hash && token.replace(/^\n/, '') && !out.has(hash)) out.set(hash, token.replace(/^\n/, ''));
  }
  return out;
}

/** `--name-status -z`：一个字母，然后一个路径；重命名或复制则是两个（旧、新） */
export function parseNameStatus(raw) {
  const out = [];
  const parts = String(raw ?? '').split('\0');
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++].trim();
    if (!code) continue;
    const letter = code[0].toUpperCase();
    const two = letter === 'R' || letter === 'C';
    const from = two ? parts[i++] : undefined;
    const path = parts[i++];
    if (!path) continue;
    if (letter === 'D') out.push({ path, status: 'D' });
    else if (letter === 'R') out.push({ path, status: 'R', from });
    else if (letter === 'A' || letter === 'C') out.push({ path, status: 'A' });
    else out.push({ path, status: 'M' });
  }
  return out;
}

/** for-each-ref 的行：短名、第二个字段（上游或 symref）与日期 */
export function parseRefs(raw) {
  const refs = [];
  for (const line of String(raw ?? '').split('\n')) {
    const [name, second, date] = line.replace(/\r$/, '').split('\x1f');
    if (name) refs.push({ name, upstream: second || null, date: date ?? '' });
  }
  return refs;
}

/** http(s) 地址去掉用户部分（token 可能藏在那里：https://<token>@host） */
export function withoutSignIn(url) {
  return String(url ?? '').replace(/^(https?:\/\/)[^/]*@/i, '$1');
}

/** `git remote -v`：每个远端一次，带它 push 到的地址，去掉登录信息 */
export function parseRemotes(raw) {
  const byName = new Map();
  for (const line of String(raw ?? '').split('\n')) {
    const m = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line.replace(/\r$/, ''));
    if (!m) continue;
    const entry = byName.get(m[1]) ?? { name: m[1], fetch: '', push: '' };
    if (!entry[m[3]]) entry[m[3]] = m[2];
    byName.set(m[1], entry);
  }
  return [...byName.values()].map((r) => ({ name: r.name, url: withoutSignIn(r.push || r.fetch) }));
}

/** git 拒绝的仓库所建议的 safe.directory 值，或它点名的那个 */
export function unsafeRepoFrom(message) {
  if (!/dubious ownership/i.test(String(message ?? ''))) return null;
  const suggested = /safe\.directory\s+(.+?)\s*$/m.exec(message)?.[1];
  const named = /repository at '([^']+)'/.exec(message)?.[1];
  const path = (suggested ?? named ?? '').replace(/^'(.*)'$/, '$1').trim();
  return path || null;
}

export const OVERWRITE_RE = /would be overwritten by (merge|checkout)/i;

/** git 在「...would be overwritten by merge/checkout:」下面列出的文件，tab 缩进 */
export function parseBlockingFiles(message) {
  const out = [];
  let listing = false;
  for (const line of String(message ?? '').split('\n')) {
    if (OVERWRITE_RE.test(line)) {
      listing = true;
      continue;
    }
    if (!listing) continue;
    if (/^\s+\S/.test(line)) out.push(line.trim());
    else if (line.trim()) listing = false;
  }
  return out;
}

// 按这个顺序检查：403 既说 "unable to access" 又说一句权限的话，而它是权限问题，不是网络问题
const SECRET_RE = /GH009|push cannot contain secrets|secret scanning/i;
const PROTECTED_RE = /GH006|GH013|protected branch|repository rule violations/i;
const FORBIDDEN_RE = /permission to \S+ denied|returned error: 403/i;
const AUTH_RE =
  /authentication failed|could not read (username|password)|invalid username or password|permission denied|permission to .* denied|terminal prompts disabled|returned error: 40[13]|access denied|no such identity|host key verification failed/i;
const REJECTED_RE = /non-fast-forward|fetch first|updates were rejected|\[rejected\]|behind its remote/i;
const NETWORK_RE =
  /could not resolve host|connection (timed out|refused|reset)|network is unreachable|failed to connect|operation timed out|unable to access|proxy|did not finish within/i;

/** 为什么上传或 fetch 没有发生；面板把每一种变成自己的那句话 */
export function classifyPushError(message) {
  const text = String(message ?? '');
  if (SECRET_RE.test(text)) return 'secret';
  if (PROTECTED_RE.test(text)) return 'protected';
  if (FORBIDDEN_RE.test(text)) return 'forbidden';
  if (AUTH_RE.test(text)) return 'auth';
  if (REJECTED_RE.test(text)) return 'rejected';
  if (NETWORK_RE.test(text)) return 'network';
  return 'other';
}

const MARKER = /^<{7}\s|^={7}$|^>{7}\s|^\|{7}(\s|$)/;
const DIVIDER = /^={7}$/;

function headingsIn(text) {
  const lines = text.split(/\r\n|\r|\n/);
  return lines.flatMap((line, i) => (i > 0 && DIVIDER.test(line) && lines[i - 1].trim() ? [lines[i - 1]] : []));
}

/** 文件里是否还有合并标记的地方。`sides`：每一侧的文件内容；单独一行 ======= 在一侧也有同样
 *  上一行时，是 Markdown 标题的下划线 */
export function hasConflictMarkers(text, sides = []) {
  const s = String(text ?? '');
  if (!s.includes('<<<<<<<') && !s.includes('=======') && !s.includes('>>>>>>>') && !s.includes('|||||||')) return false;
  const headings = new Set(sides.flatMap(headingsIn));
  const lines = s.split(/\r\n|\r|\n/);
  return lines.some((line, i) => MARKER.test(line) && !(DIVIDER.test(line) && i > 0 && headings.has(lines[i - 1])));
}

/** 把每个大的未跟踪文件夹里的文件换成文件夹的一行 */
export function collapseUntracked(entries, folders, min = FOLDER_ROW_AT) {
  const big = folders
    .map((f) => (f.endsWith(sep) || f.endsWith('/') ? f : f + sep))
    .map((prefix) => ({ prefix, count: entries.filter((e) => e.x === '?' && e.path.startsWith(prefix)).length }))
    .filter((f) => f.count >= min);
  if (!big.length) return entries;
  const out = [];
  const placed = new Set();
  for (const e of entries) {
    const folder = e.x === '?' ? big.find((f) => e.path.startsWith(f.prefix)) : undefined;
    if (!folder) {
      out.push(e);
      continue;
    }
    if (placed.has(folder.prefix)) continue;
    placed.add(folder.prefix);
    out.push({ path: folder.prefix.slice(0, -1), x: '?', y: '?', files: folder.count });
  }
  return out;
}

/** 列表在 MAX_ROWS 处截断；`keep` 选中的行（合并的冲突）永远保留 */
export function capRows(rows, keep = () => false, max = MAX_ROWS) {
  if (rows.length <= max) return { rows };
  let room = max - rows.filter(keep).length;
  const kept = rows.filter((r) => {
    if (keep(r)) return true;
    room -= 1;
    return room >= 0;
  });
  return { rows: kept, truncated: rows.length };
}

/** git 在等别人完成一个操作时留下的东西 */
function operationIn(gitDir) {
  if (!gitDir) return null;
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) return 'rebase';
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'merge';
  if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
  if (existsSync(join(gitDir, 'REVERT_HEAD'))) return 'revert';
  return null;
}

/** git 自己的二进制判定：前 8000 字节里有 NUL */
async function looksBinary(abs) {
  let file;
  try {
    file = await open(abs, 'r');
    const head = Buffer.alloc(8000);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    await file?.close().catch(() => {});
  }
}

/** 两侧都改了、靠保留某一整侧来定的文件，以及原因 */
async function wholeFileChoice(x, y, abs) {
  if (x === 'U' && y === 'D') return existsSync(abs) ? 'deleted-by-them' : null;
  if (x === 'D' && y === 'U') return existsSync(abs) ? 'deleted-by-us' : null;
  if ((x === 'U' && y === 'U') || (x === 'A' && y === 'A')) return (await looksBinary(abs)) ? 'binary' : null;
  return null;
}

function isOutside(rel) {
  return rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel);
}

/** 仓库相对路径作为只指向它的 pathspec，与 cwd 无关 */
const topSpec = (rel) => `:(top,literal)${rel}`;

/**
 * 围栏内的文件夹在它的仓库里的位置。`prefix` 是 git 的 --show-prefix（'' 或 'papers/thesis/'）；
 * git 打印的是仓库相对路径，窗口持有的是 `folder` 下的绝对路径。从 realpath 后的文件夹向上走，
 * 落在物理顶层目录上。
 */
function repoView(folder, prefix, gitDir) {
  const depth = prefix.split('/').filter(Boolean).length;
  const top = depth ? resolve(folder, ...Array(depth).fill('..')) : folder;
  const foldedPrefix = fold(prefix);
  const holds = (rel) => typeof rel === 'string' && rel.length > prefix.length && fold(rel.slice(0, prefix.length)) === foldedPrefix;
  return {
    folder,
    prefix,
    top,
    gitDir,
    holds,
    /** 仓库相对路径变成文件夹下的绝对路径；在文件夹之外为 null */
    fromGit: (rel) => (holds(rel) ? join(folder, rel.slice(prefix.length)) : null),
    /** 仓库里任何地方的同一路径，给 git 点名在文件夹之外的路径用 */
    anywhere: (rel) => (holds(rel) ? join(folder, rel.slice(prefix.length)) : join(top, rel)),
    /** 文件夹内围栏后的绝对路径变成仓库相对的 git 路径；在外面为 null */
    toGit: (abs) => {
      const rel = relative(folder, abs);
      if (!rel || isOutside(rel)) return null;
      return prefix + rel.split(sep).join('/');
    }
  };
}

const samePath = (a, b) => fold(resolve(a)) === fold(resolve(b));

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

const eaccesError = (what) => Object.assign(new Error(`EACCES: ${what}`), { code: 'EACCES' });
const NOT_FOLDER = Object.freeze({ ok: false, error: 'Not a folder' });

// ---- 引擎 -----------------------------------------------------------------------------------------

/** RPC 通道 → 引擎方法；shim 把每个方法暴露为 window.texpileNative[method] */
export const GIT_CHANNELS = Object.freeze({
  'git:status': 'gitStatus',
  'git:show': 'gitShow',
  'git:showAt': 'gitShowAt',
  'git:fileAt': 'gitFileAt',
  'git:log': 'gitLog',
  'git:fileLog': 'gitFileLog',
  'git:changesIn': 'gitChangesIn',
  'git:changesSince': 'gitChangesSince',
  'git:init': 'gitInit',
  'git:stage': 'gitStage',
  'git:unstage': 'gitUnstage',
  'git:discard': 'gitDiscard',
  'git:commit': 'gitCommit',
  'git:restore': 'gitRestore',
  'git:restoreInTheWay': 'gitRestoreInTheWay',
  'git:identity': 'gitIdentity',
  'git:setIdentity': 'gitSetIdentity',
  'git:branches': 'gitBranches',
  'git:switch': 'gitSwitch',
  'git:remotes': 'gitRemotes',
  'git:addRemote': 'gitAddRemote',
  'git:fetch': 'gitFetch',
  'git:fetchQuiet': 'gitFetchQuiet',
  'git:sync': 'gitSync',
  'git:push': 'gitPush',
  'git:publish': 'gitPublish',
  'git:trustRepo': 'gitTrustRepo',
  'git:combine': 'gitCombine',
  'git:finishCombine': 'gitFinishCombine',
  'git:cancelCombine': 'gitCancelCombine',
  'git:keepSide': 'gitKeepSide',
  'git:recheck': 'gitRecheck',
  // 克隆单独接线（需要进度回调与中止信号），不在这张表里；见 rpc.js
  'git:clone': 'gitClone',
  'git:cancelClone': 'gitCancelClone'
});

/**
 * @param {{ allowedRoots: (() => string[] | Promise<string[]>) | string[], env?: Record<string, string> | null }} opts
 *   `env` 会合并进每个 git 的环境（测试用它隔离 ~/.gitconfig）。
 */
export function createGitEngine({ allowedRoots, env = null } = {}) {
  const rootsNow = async () => {
    const value = typeof allowedRoots === 'function' ? await allowedRoots() : allowedRoots;
    return Array.isArray(value) ? value : [];
  };

  // 「git 不在」与仓库答案按引擎实例记：一个引擎里的答案不会漏到另一个（测试隔离）
  let gitMissing = false;
  const repoCache = new Map();
  /** 正在跑的克隆：中止信号在手里，git:cancelClone 用 */
  const runningClones = new Set();

  const git = async (args, opts = {}) => {
    const r = await runGit(args, { ...opts, env });
    if (r.missing) gitMissing = true;
    return r;
  };

  /** 装好 git 之后的「再检查一次」：忘掉它曾不在，以及每个仓库答案 */
  const gitRecheck = () => {
    gitMissing = false;
    repoCache.clear();
    return { ok: true };
  };

  // ---- 围栏 ----

  const confine = async (p) => {
    if (typeof p !== 'string' || !p.trim()) throw eaccesError('path outside allowed workspace roots');
    return assertInsideRoots(p, await rootsNow());
  };

  const confineDir = async (p) => {
    const safe = await confine(p);
    const st = await stat(safe).catch(() => null);
    return st?.isDirectory() ? safe : null;
  };

  const confineAll = (paths) => Promise.all((Array.isArray(paths) ? paths : []).map((p) => confine(p)));

  const isInsideRoots = async (p) => {
    try {
      await assertInsideRoots(p, await rootsNow());
      return true;
    } catch {
      return false;
    }
  };

  /** 围栏内路径之上最深的现存文件夹，本身也在允许根之内 */
  const fileDir = async (abs) => {
    let dir = dirname(abs);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    return (await isInsideRoots(dir)) ? dir : null;
  };

  // ---- 仓库 ----

  const noGit = (extra = {}) => ({ ok: false, reason: 'no-git', ...extra });

  const reasonOf = (rr, extra = {}) => ({ ok: false, reason: rr.reason, ...(rr.unsafe ? { unsafe: rr.unsafe } : {}), ...extra });

  const gitFailure = (r, extra = {}) => {
    if (r.missing) return noGit(extra);
    const unsafe = unsafeRepoFrom(textOf(r));
    if (unsafe) return { ok: false, reason: 'unsafe', unsafe, ...extra };
    return { ok: false, error: messageOf(r), ...extra };
  };

  const openRepo = async (folder) => {
    if (gitMissing) return { reason: 'no-git' };
    const key = fold(folder);
    const hit = repoCache.get(key);
    if (hit && Date.now() - hit.at < REPO_RECHECK_MS) return hit.value;
    const r = await git(['rev-parse', '--is-inside-work-tree', '--git-dir', '--show-prefix'], { cwd: folder });
    if (r.missing) return { reason: 'no-git' };
    if (!r.ok) {
      // 别的账号拥有的文件夹：git 会说是哪个，gitTrustRepo 可以把它列为 safe
      const unsafe = unsafeRepoFrom(textOf(r));
      if (unsafe) return { reason: 'unsafe', unsafe };
      const value = { reason: 'not-a-repo' };
      // 只复用确定的答案；权限错误或损坏的仓库可能是一时的
      if (/not a git repository/i.test(textOf(r))) repoCache.set(key, { at: Date.now(), value });
      return value;
    }
    const [inside, gitDirLine = '', prefix = ''] = r.stdout.split('\n').map((line) => line.replace(/\r$/, ''));
    // 在 .git 自己里面，或者是个裸仓库：没有工作树可显示
    const value = inside === 'true' && gitDirLine ? { repo: repoView(folder, prefix, resolve(folder, gitDirLine)) } : { reason: 'not-a-repo' };
    repoCache.set(key, { at: Date.now(), value });
    return value;
  };

  /** 围栏后的文件夹 + 仓库，或者要原样交回的结果 */
  const folderRepo = async (root, extra = {}) => {
    const folder = await confineDir(root);
    if (!folder) return { done: { ...NOT_FOLDER, ...extra } };
    const rr = await openRepo(folder);
    if (!rr.repo) return { done: reasonOf(rr, extra) };
    return { folder, repo: rr.repo };
  };

  /** 重写整个工作树的操作需要整个仓库都在允许范围内 */
  const outsideRepo = (repo) => ({
    ok: false,
    error: `This folder is part of a larger repository that starts at ${repo.top}, outside the open folder; switch branches, sync and combine it from that repository's own tools instead.`
  });

  /** 围栏后的绝对路径变成仓库相对的 :(top,literal) pathspec；每一个都在文件夹之内 */
  const specsFor = (repo, absList) => {
    const specs = [];
    for (const abs of absList) {
      const rel = repo.toGit(abs);
      if (!rel) return { error: `Not a file in this folder: ${abs}` };
      specs.push(topSpec(rel));
    }
    return { specs };
  };

  const headOf = async (folder) => {
    const r = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: folder });
    if (r.ok) return { head: r.stdout.trim(), known: true };
    // -q：未出生的 HEAD 以 1 退出且什么都不打印
    return { head: '', known: r.code === 1 && !r.stderr.trim() };
  };

  const statusOf = async (folder, args = []) => {
    const r = await git(['status', '--porcelain=v2', '-z', ...args], { cwd: folder });
    return r.ok ? { ok: true, ...parseStatusV2(r.stdout) } : { ok: false, run: r };
  };

  const mergeInProgress = async (folder) => {
    const r = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: folder });
    return r.ok && r.stdout.trim() !== '';
  };

  const upstreamExists = async (folder) => {
    const r = await git(['rev-parse', '--verify', '-q', '@{u}'], { cwd: folder });
    return r.ok && r.stdout.trim() !== '';
  };

  const aheadBehind = async (folder) => {
    const r = await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], { cwd: folder });
    const [a, b] = r.ok ? r.stdout.trim().split(/\s+/) : [];
    return [Number(a) || 0, Number(b) || 0];
  };

  const currentBranch = async (folder) => {
    const r = await git(['symbolic-ref', '-q', 'HEAD'], { cwd: folder });
    return { branch: r.ok ? r.stdout.trim().replace(/^refs\/heads\//, '') || null : null, run: r };
  };

  /** 这个分支跟踪的远端与远端上的分支，从配置读：拆 'origin/x/y' 分不清叫 'origin/x' 的远端与叫 'x/y' 的分支 */
  const upstreamOf = async (folder, branch) => {
    const [remote, merge] = await Promise.all(
      ['remote', 'merge'].map((k) => git(['config', '--get', `branch.${branch}.${k}`], { cwd: folder }))
    );
    const remoteName = remote.ok ? remote.stdout.trim() : '';
    const mergeRef = merge.ok ? merge.stdout.trim() : '';
    if (!remoteName || !mergeRef) return null;
    return { remote: remoteName, ref: mergeRef.replace(/^refs\/heads\//, '') };
  };

  const remoteNames = async (folder) => {
    const r = await git(['remote'], { cwd: folder });
    return r.ok ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
  };

  /** 两侧都改了的文件是否还留有标记的地方（阶段 2 与 3 是两侧的内容） */
  const stillMarked = async (folder, rel, abs) => {
    let text;
    try {
      text = await readFile(abs, 'utf8');
    } catch {
      return false;
    }
    if (!hasConflictMarkers(text)) return false;
    const sides = await Promise.all(
      [':2:', ':3:'].map(async (stage) => {
        const r = await git(['cat-file', 'blob', `${stage}${rel}`], { cwd: folder });
        return r.ok ? r.stdout : '';
      })
    );
    return hasConflictMarkers(text, sides);
  };

  /** 大的新文件夹各成一行；只有新文件足够多时才问 git */
  const withFolderRows = async (folder, repo, entries, repos) => {
    if (entries.filter((e) => e.x === '?').length < FOLDER_ROW_AT) return entries;
    const listed = await git(['ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '--full-name', '-z', '--', '.'], {
      cwd: folder
    });
    if (!listed.ok) return entries;
    const folders = listed.stdout
      .split('\0')
      .filter((p) => p.endsWith('/'))
      .map((p) => repo.fromGit(p.slice(0, -1)))
      .filter(Boolean);
    const rows = collapseUntracked(entries, folders);
    if (!rows.some((row) => row.files)) return rows;
    // git 称为全新文件夹的里面可能还有被忽略的文件，或一个自己的仓库：永远不整体提供删除
    const ig = await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '--full-name', '-z', '--', '.'], { cwd: folder });
    const ignored = ig.ok
      ? ig.stdout
          .split('\0')
          .filter(Boolean)
          .map((p) => repo.fromGit(p.replace(/\/$/, '')))
          .filter(Boolean)
      : [];
    const kept = [...ignored, ...repos];
    return rows.map((row) => (row.files && kept.some((p) => p.startsWith(row.path + sep)) ? { ...row, ignoredInside: true } : row));
  };

  // 文件在那个版本里不存在（或还没有版本）：空的基线
  const NO_BASELINE_RE = /exists on disk, but not in|does not exist in|unknown revision|bad revision|invalid object name|not a valid object name|ambiguous argument/i;

  const showBlob = async (repo, ref, rel) => {
    const r = await git(['cat-file', 'blob', `${ref}:${rel}`], { cwd: repo.folder });
    if (r.ok) return { ok: true, hasHead: true, content: r.stdout };
    if (r.missing) return noGit({ hasHead: false });
    const msg = messageOf(r);
    if (NO_BASELINE_RE.test(msg)) return { ok: true, hasHead: false, content: '' };
    return { ok: false, hasHead: false, error: msg };
  };

  const showFile = async (filePath, ref) => {
    const abs = await confine(filePath);
    if (!isShowableRef(ref)) return { ok: false, hasHead: false, error: 'Invalid revision' };
    const dir = await fileDir(abs);
    if (!dir) return { ok: false, hasHead: false, error: 'Not a file in an open folder' };
    const rr = await openRepo(dir);
    if (!rr.repo) return reasonOf(rr, { hasHead: false });
    const rel = rr.repo.toGit(abs);
    if (!rel) return { ok: false, hasHead: false, error: 'Not a file in this repository' };
    return showBlob(rr.repo, ref, rel);
  };

  /** git 的仓库相对改动变成绝对路径，只保留文件夹之内的 */
  const insideFolder = (repo, changes) =>
    changes
      .filter((c) => repo.holds(c.path))
      .map((c) => {
        const path = repo.fromGit(c.path);
        if (c.status !== 'R') return { path, status: c.status };
        const from = repo.fromGit(c.from);
        // 从文件夹之外重命名进来的：在这里就是一个新文件
        return from ? { path, status: 'R', from } : { path, status: 'A' };
      });

  /**
   * 更大仓库里的一个文件夹提交什么：文件夹里暂存的，别的都不。外面用终端暂存的文件不在面板的
   * 任何一行里；`--only` 让它保持暂存。
   */
  const onlyInFolder = async (folder, repo) => {
    if (!repo.prefix) return {};
    const r = await git(['diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd: folder });
    if (!r.ok) {
      const { head } = await headOf(folder);
      return head ? { error: messageOf(r) } : {};
    }
    const staged = r.stdout.split('\0').filter(Boolean);
    const inside = staged.filter((p) => repo.holds(p));
    if (inside.length === staged.length) return {};
    if (!inside.length) return { error: 'nothing to commit in this folder' };
    return { specs: inside.map(topSpec) };
  };

  /** `git commit`，HEAD 没动就失败：「nothing to commit」与沉默的钩子都把原因以 1 退出并写在 stdout */
  const commitOrFail = async (folder, args) => {
    const before = await headOf(folder);
    const r = await retryLocked(() => git(['commit', ...args], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    if (r.missing) return noGit();
    const after = await headOf(folder);
    if (after.head && after.head !== before.head) return { ok: true };
    return { ok: false, error: messageOf(r) || 'git did not commit' };
  };

  const commitFolder = async (folder, repo, args) => {
    const only = await onlyInFolder(folder, repo);
    if (only.error) return { ok: false, error: only.error };
    if (!only.specs) return commitOrFail(folder, args);
    return withPathspecs(only.specs, (pathspecArgs) => commitOrFail(folder, [...args, '--only', ...pathspecArgs]));
  };

  /** 与 `upstream` 合并会覆盖的未提交工作，以及所有暂存的东西（仓库相对） */
  const mergeBlockers = async (folder, upstream) => {
    const st = await statusOf(folder, ['--untracked-files=no']);
    if (!st.ok) return { run: st.run };
    const diff = await git(['diff', '--name-only', '--no-renames', '-z', `HEAD...${upstream}`], { cwd: folder });
    const theirs = new Set(diff.ok ? diff.stdout.split('\0') : []);
    return { files: st.files.filter((f) => theirs.has(f.path) || (f.x !== ' ' && f.x !== '?')).map((f) => f.path) };
  };

  // ---- 状态、历史、内容 ----

  async function gitStatus(root) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    // `.`，这个文件夹：在更大的仓库里，其余部分白扫
    const r = await git(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', '.'], { cwd: folder });
    if (!r.ok) return gitFailure(r);
    const st = parseStatusV2(r.stdout);
    const entries = [];
    const repos = [];
    for (const f of st.files) {
      // 这个仓库里的另一个仓库（克隆来的模板）是 'dir/'：不是这个项目的文件
      if (f.path.endsWith('/')) {
        const nested = repo.fromGit(f.path.slice(0, -1));
        if (nested) repos.push(nested);
        continue;
      }
      const path = repo.fromGit(f.path);
      if (!path) continue;
      const entry = { path, x: f.x, y: f.y };
      if (f.from && f.x === 'R') {
        const from = repo.fromGit(f.from);
        if (from) entry.from = from;
      }
      if (isUnmerged(f.x, f.y)) {
        // 整文件选择也还是一个待做的选择：做了之前都算标记
        const choose = await wholeFileChoice(f.x, f.y, path);
        if (choose) entry.choose = choose;
        entry.markers = !!choose || (await stillMarked(folder, f.path, path));
      }
      entries.push(entry);
    }
    const { rows, truncated } = capRows(await withFolderRows(folder, repo, entries, repos), (e) => isUnmerged(e.x, e.y));
    // 配置的上游已经没了（被 prune）：没有 ahead/behind 行，没有可 sync 的对象
    const tracking = st.upstream && st.ab ? st.upstream : null;
    return {
      ok: true,
      branch: st.detached ? 'HEAD' : st.branch,
      entries: rows,
      ...(truncated ? { truncated } : {}),
      tracking,
      ahead: tracking ? st.ab[0] : 0,
      behind: tracking ? st.ab[1] : 0,
      hasCommits: st.head !== '',
      detached: st.detached,
      head: st.head,
      operation: operationIn(repo.gitDir),
      // 文件夹就是仓库顶层时，按窗口打开它时的写法，渲染端不会把 realpath 差异（junction、映射盘）
      // 误认为一个起点更高的仓库
      repoRoot: samePath(repo.top, folder) ? String(root) : repo.top
    };
  }

  /** 文件已提交（HEAD）的内容，用来与工作副本做 diff */
  function gitShow(filePath) {
    return showFile(filePath, 'HEAD');
  }

  /** 文件在某个提交时的内容，通过文件自己的文件夹找 */
  function gitShowAt(filePath, ref) {
    return showFile(filePath, ref);
  }

  /** `ref` 时的文件，通过项目文件夹找：文件夹自那以后被删掉的文件，已经没有目录能找它的仓库 */
  async function gitFileAt(root, path, ref) {
    const folder = await confineDir(root);
    if (!folder) return { ...NOT_FOLDER, hasHead: false };
    if (typeof path !== 'string' || !path.trim()) return { ok: false, hasHead: false, error: 'Missing path' };
    const abs = await confine(isAbsolute(path) ? path : resolve(folder, path));
    if (!isShowableRef(ref)) return { ok: false, hasHead: false, error: 'Invalid revision' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr, { hasHead: false });
    const rel = rr.repo.toGit(abs);
    if (!rel) return { ok: false, hasHead: false, error: 'Not a file in this folder' };
    return showBlob(rr.repo, ref, rel);
  }

  /** 最新在前，范围限于文件夹；多读一条，hasMore 就是这么知道的 */
  async function gitLog(root, limit) {
    const { folder, repo, done } = await folderRepo(root);
    if (done) return done;
    const want = clampInt(limit, 1, MAX_LOG, 100);
    // 顶层目录下的 pathspec 只会简化历史（丢掉合并）
    const args = ['log', `--max-count=${want + 1}`, `--format=${LOG_FORMAT}`, ...(repo.prefix ? ['--', '.'] : [])];
    const r = await git(args, { cwd: folder });
    if (!r.ok) {
      if (r.missing) return noGit();
      // 未出生的 HEAD 没有日志，这是合法的空历史而不是失败
      if (/does not have any commits yet|unknown revision|bad revision|bad default revision/i.test(textOf(r))) {
        return { ok: true, entries: [], hasMore: false };
      }
      return gitFailure(r);
    }
    const all = parseGitLog(r.stdout);
    return { ok: true, entries: all.slice(0, want), hasMore: all.length > want };
  }

  /** 每个版本里文件的名字，与 `rel` 不同时才给出（绝对路径）。git 没列出名字的版本（合并）沿用前一个的名字，
   *  所以名字按从旧到新传递 */
  const withNamesThen = (entries, nameAt, rel, repo) => {
    let then = rel;
    const named = [...entries].reverse().map((e) => {
      then = nameAt.get(e.hash) ?? then;
      return then === rel ? e : { ...e, path: repo.fromGit(then) };
    });
    return named.reverse();
  };

  /**
   * 一个文件的版本，最新在前，跟着它跨过重命名：时间线的 git 那一半
   * （VS Code 的 Git History 时间线源，`git log --follow -- <file>`）。
   */
  async function gitFileLog(root, path, limit) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (typeof path !== 'string' || !path.trim()) return { ok: false, error: 'Missing path' };
    const abs = await confine(isAbsolute(path) ? path : resolve(folder, path));
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    const rel = repo.toGit(abs);
    // 文件夹之外的文件没有版本，不是失败
    if (!rel || isOutside(rel)) return { ok: true, entries: [] };
    const spec = topSpec(rel);
    // 时间线一页一页地问，「加载更多」再用更大的 limit 问一遍
    const want = clampInt(limit, 1, MAX_LOG, 50);
    const max = `--max-count=${want}`;
    const args = ['log', '--follow', max, `--format=${LOG_FORMAT}`, '--', spec];
    const r = await git(args, { cwd: folder });
    if (!r.ok) {
      if (r.missing) return noGit();
      // 未出生的 HEAD，或 git 从没见过的文件：没有版本，不是失败
      if (/does not have any commits yet|unknown revision|bad revision/i.test(textOf(r))) return { ok: true, entries: [] };
      return gitFailure(r);
    }
    // --follow 回到重命名之前，文件那时是另一个名字：每个版本带着它当时的名字，
    // 否则比较时会去找那个版本从未有过的路径
    const names = await git(['log', '--follow', '-z', max, '--format=%x01%H', '--name-only', '--', spec], { cwd: folder });
    const nameAt = names.ok ? parseFileNames(names.stdout) : new Map();
    return { ok: true, entries: withNamesThen(parseGitLog(r.stdout), nameAt, rel, repo) };
  }

  /** 现在与一个版本的差别（提交 → 工作树）：恢复它会改变什么 */
  async function gitChangesSince(root, hash) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const r = await git(['diff', '--name-status', '-z', hash, '--', '.'], { cwd: folder });
    if (!r.ok) return gitFailure(r);
    return { ok: true, entries: insideFolder(rr.repo, parseNameStatus(r.stdout)) };
  }

  /** 一个版本自己改了什么，相对它的第一个父级（项目的第一个：相对空） */
  async function gitChangesIn(root, hash) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isCommitHash(hash)) return { ok: false, error: 'Invalid revision' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const parentRun = await git(['rev-parse', '--verify', '-q', `${hash}^1`], { cwd: folder });
    if (parentRun.missing) return noGit();
    const parent = parentRun.ok ? parentRun.stdout.trim() || null : null;
    const r = parent
      ? await git(['diff', '--name-status', '-z', '-M', parent, hash, '--', '.'], { cwd: folder })
      : await git(['diff-tree', '--root', '-r', '-M', '-z', '--no-commit-id', '--name-status', hash, '--', '.'], { cwd: folder });
    if (!r.ok) return gitFailure(r);
    return { ok: true, parent, entries: insideFolder(rr.repo, parseNameStatus(r.stdout)) };
  }

  // ---- 制作版本 ----

  /** git init 这个文件夹，分支叫 main，除非作者自己选了默认值 */
  async function gitInit(dir) {
    const folder = await confineDir(dir);
    if (!folder) return NOT_FOLDER;
    if (gitMissing) return noGit();
    const chosen = await git(['config', '--get', 'init.defaultBranch'], { cwd: folder });
    if (chosen.missing) return noGit();
    let r;
    if (chosen.ok && chosen.stdout.trim()) r = await git(['init', '-q'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
    else {
      r = await git(['init', '-q', '-b', 'main'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
      // 2.28 之前的 git 没有 -b
      if (!r.ok && !r.missing && /unknown switch|unknown option/i.test(textOf(r))) {
        r = await git(['init', '-q'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
      }
    }
    repoCache.clear();
    return r.ok ? { ok: true } : gitFailure(r);
  }

  /** 暂存文件（git add，删除也会被记录）；不给路径就暂存整个文件夹 */
  async function gitStage(root, paths) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const abs = await confineAll(paths);
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const { specs, error } = abs.length ? specsFor(rr.repo, abs) : { specs: ['.'] };
    if (error) return { ok: false, error };
    const r = await runInChunks(specs, (chunk) =>
      retryLocked(() => git(['add', '--', ...chunk], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
    );
    return r.ok ? { ok: true } : gitFailure(r);
  }

  /** 取消暂存（reset HEAD）；第一次提交之前用 `rm --cached`。不给路径：整个文件夹 */
  async function gitUnstage(root, paths) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const abs = await confineAll(paths);
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const { specs, error } = abs.length ? specsFor(rr.repo, abs) : { specs: ['.'] };
    if (error) return { ok: false, error };
    const r = await runInChunks(specs, (chunk) =>
      retryLocked(() => git(['reset', '-q', 'HEAD', '--', ...chunk], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
    );
    if (r.ok) return { ok: true };
    if (r.missing) return noGit();
    // 只在还没有提交时，reset 没有 HEAD 可回：对有历史的仓库用 `rm --cached`，
    // 会让下一个版本删掉每个没被勾选的文件
    const { head, known } = await headOf(folder);
    if (head || !known) return gitFailure(r);
    const rm2 = await runInChunks(specs, (chunk) =>
      retryLocked(() => git(['rm', '-q', '--cached', '-r', '--ignore-unmatch', '--', ...chunk], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
    );
    return rm2.ok ? { ok: true } : gitFailure(rm2);
  }

  /** 把已跟踪的文件放回最后一个版本的样子（暂存与否都一样）；新文件由调用方移到回收站 */
  async function gitDiscard(root, paths) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const abs = await confineAll(paths);
    if (!abs.length) return { ok: false, error: 'No files to discard' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const { specs, error } = specsFor(rr.repo, abs);
    if (error) return { ok: false, error };
    const { head } = await headOf(folder);
    const r = await runInChunks(specs, (chunk) =>
      retryLocked(() => git(['checkout', '-q', ...(head ? ['HEAD'] : []), '--', ...chunk], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
    );
    return r.ok ? { ok: true } : gitFailure(r);
  }

  /** 提交文件夹里暂存的东西 */
  async function gitCommit(root, message) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const bad = badMessage(message);
    if (bad) return { ok: false, error: bad };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    return commitFolder(folder, rr.repo, ['-m', message]);
  }

  /** `hash` 与 HEAD 之间所有不同的路径，范围限于文件夹（仓库相对） */
  const rewrittenBy = async (folder, hash) => {
    const r = await git(['diff', '--name-status', '--no-renames', '-z', hash, 'HEAD', '--', '.'], { cwd: folder });
    return r.ok ? { changes: parseNameStatus(r.stdout) } : { run: r };
  };

  /** 恢复会覆盖的未提交工作，以及文件夹里任何暂存的东西（仓库相对） */
  const restoreBlockers = async (folder, repo, changed) => {
    const st = await statusOf(folder, ['--untracked-files=no', '--', '.']);
    if (!st.ok) return { run: st.run };
    const rewritten = new Set(changed.map((c) => c.path));
    return { files: st.files.filter((f) => rewritten.has(f.path) || (f.x !== ' ' && f.x !== '?' && repo.holds(f.path))).map((f) => f.path) };
  };

  /** 恢复到 `hash` 之前，窗口必须先存成版本的东西（绝对路径） */
  async function gitRestoreInTheWay(root, hash) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const changed = await rewrittenBy(folder, hash);
    if (changed.run) return gitFailure(changed.run);
    const blocked = await restoreBlockers(folder, rr.repo, changed.changes);
    if (blocked.run) return gitFailure(blocked.run);
    return { ok: true, files: blocked.files.map((rel) => rr.repo.anywhere(rel)) };
  }

  /**
   * 把文件夹退回 `hash`，做法是把那个版本向前写成一个新提交：恢复本身就是一个普通的版本，
   * 再恢复它上面那个就能撤销。会覆盖未提交的工作、或替换新文件时拒绝。
   */
  async function gitRestore(root, hash, message) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
    const bad = badMessage(message);
    if (bad) return { ok: false, error: bad === 'A commit message is required' ? 'A message is required' : bad };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    const changed = await rewrittenBy(folder, hash);
    if (changed.run) return gitFailure(changed.run);
    if (!changed.changes.length) return { ok: false, failure: 'same', error: 'That version matches the current one.' };
    const blocked = await restoreBlockers(folder, repo, changed.changes);
    if (blocked.run) return gitFailure(blocked.run);
    if (blocked.files.length) return { ok: false, error: 'Save a version first: there are unsaved changes.' };

    // 现在不被 git 跟踪、但那个版本里有同名的文件：checkout 会一声不响地替换它。
    // 新文件与被忽略的文件都是作者的，git 把它们分开列。
    const listed = await Promise.all(
      [[], ['--ignored']].map((opt) => git(['ls-files', '--others', ...opt, '--exclude-standard', '--full-name', '-z', '--', '.'], { cwd: folder }))
    );
    const untracked = new Set(listed.flatMap((r) => (r.ok ? r.stdout.split('\0') : [])).filter(Boolean));
    const inTheWay = changed.changes.map((c) => c.path).filter((rel) => untracked.has(rel));
    if (inTheWay.length) {
      return {
        ok: false,
        untracked: inTheWay.map((rel) => repo.anywhere(rel)),
        error: `Restoring would replace new files that are in no version: ${inTheWay.join(', ')}`
      };
    }

    const done = [];
    for (const c of changed.changes) {
      done.push(c);
      const spec = topSpec(c.path);
      // A（目标 → 现在）：之后加的，恢复就是删掉它；从两个版本读，绝不从 checkout 失败的原因读
      const r =
        c.status === 'A'
          ? await retryLocked(() => git(['rm', '-q', '-f', '--ignore-unmatch', '--', spec], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
          : await retryLocked(() => git(['checkout', hash, '--', spec], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
      if (!r.ok) {
        await undoRestore(folder, done);
        return gitFailure(r);
      }
    }
    return commitFolder(folder, repo, ['-m', message]);
  }

  /** 半路失败的恢复，尽力放回最后一个版本的样子 */
  const undoRestore = async (folder, done) => {
    for (const c of done) {
      const spec = topSpec(c.path);
      const undo = c.status === 'D' ? ['rm', '-q', '-f', '--ignore-unmatch', '--', spec] : ['checkout', 'HEAD', '--', spec];
      await git(undo, { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
    }
  };

  /** git 会写在提交上的名字与邮箱（本地、全局或系统配置）；未设置为 null */
  async function gitIdentity(root) {
    const folder = await confineDir(root);
    const none = { ok: true, name: null, email: null };
    if (!folder || gitMissing) return none;
    const read = async (key) => {
      const r = await git(['config', '--get', key], { cwd: folder });
      return r.ok ? r.stdout.trim() || null : null;
    };
    const [name, email] = await Promise.all([read('user.name'), read('user.email')]);
    return { ok: true, name, email };
  }

  /** 把提交身份写进「这个仓库」的配置（永远不写全局的）；空字段让那个设置保持原样 */
  async function gitSetIdentity(root, name, email) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const n = typeof name === 'string' ? name.trim() : '';
    const e = typeof email === 'string' ? email.trim() : '';
    if (n.length > 200 || IDENT_BAD.test(n)) return { ok: false, error: 'That name cannot be used for commits' };
    if (e.length > 254 || IDENT_BAD.test(e) || /\s/.test(e)) return { ok: false, error: 'That email cannot be used for commits' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    for (const [key, value] of [
      ['user.name', n],
      ['user.email', e]
    ]) {
      if (!value) continue;
      const r = await git(['config', '--local', '--', key, value], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
      if (!r.ok) return gitFailure(r);
    }
    return { ok: true };
  }

  // ---- 分支 ----

  async function gitBranches(root) {
    const { folder, done } = await folderRepo(root);
    if (done) return done;
    const refs = (second, prefix) =>
      git(['for-each-ref', '--sort=-committerdate', `--format=%(refname:lstrip=2)%1f%(${second})%1f%(committerdate:iso-strict)`, prefix], {
        cwd: folder
      });
    const [localRun, remoteRun] = await Promise.all([refs('upstream:lstrip=2', 'refs/heads'), refs('symref', 'refs/remotes')]);
    if (!localRun.ok) return gitFailure(localRun);
    const local = parseRefs(localRun.stdout);
    // 只在远端上的分支：去掉远端的 HEAD（它指向别的分支），去掉本地分支已经跟踪的
    const followed = new Set(local.map((b) => b.upstream));
    const remote = (remoteRun.ok ? parseRefs(remoteRun.stdout) : [])
      .filter((b) => !b.upstream && !followed.has(b.name))
      .map((b) => ({ ...b, upstream: null }));
    const { branch } = await currentBranch(folder);
    return { ok: true, current: branch, local, remote };
  }

  /**
   * 签出一个分支；git 能带过去的未保存工作跟着走，切换会覆盖的工作让它停下（'dirty'，带文件）。
   * 远端分支（'origin/x'）去跟随它的本地分支，没有就用 --track 建一个。
   */
  async function gitSwitch(root, name) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isBranchName(name)) return { ok: false, error: `Invalid branch name: ${String(name).slice(0, 80)}` };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    if (!(await isInsideRoots(repo.top))) return outsideRepo(repo);
    if (operationIn(repo.gitDir)) return { ok: false, failure: 'busy' };
    const localRun = await git(['for-each-ref', '--format=%(refname:lstrip=2)%1f%(upstream:lstrip=2)', 'refs/heads'], { cwd: folder });
    if (!localRun.ok) return gitFailure(localRun);
    const local = parseRefs(localRun.stdout);
    let argv;
    if (local.some((b) => b.name === name)) argv = ['switch', '-q', '--', name];
    else {
      const remoteRun = await git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/remotes'], { cwd: folder });
      const remotes = remoteRun.ok ? remoteRun.stdout.split('\n').map((s) => s.trim()) : [];
      if (!remotes.includes(name)) return { ok: false, failure: 'missing' };
      const follower = local.find((b) => b.upstream === name)?.name;
      argv = follower ? ['switch', '-q', '--', follower] : ['switch', '-q', '--track', '--', name];
    }
    const r = await retryLocked(() => git(argv, { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    if (!r.ok) {
      if (r.missing) return noGit();
      const msg = messageOf(r);
      if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg).map((p) => repo.anywhere(p)), error: msg };
      return gitFailure(r);
    }
    const { branch } = await currentBranch(folder);
    repoCache.delete(fold(folder));
    return { ok: true, branch: branch ?? '' };
  }

  // ---- 远端 ----

  async function gitRemotes(root) {
    const { folder, repo, done } = await folderRepo(root);
    if (done) return done;
    const r = await git(['remote', '-v'], { cwd: folder });
    if (!r.ok) return gitFailure(r);
    return { ok: true, remotes: parseRemotes(r.stdout), atTopLevel: repo.prefix === '' };
  }

  /** 记录一个远端；在分支发布到它之前什么都不发送 */
  async function gitAddRemote(root, name, url) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isRemoteName(name)) return { ok: false, error: `"${String(name).slice(0, 80)}" cannot be the name of a remote` };
    if (!isRemoteUrl(url)) return { ok: false, error: 'That is not the address of a repository' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const r = await git(['remote', 'add', '--', name, url.trim()], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS });
    return r.ok ? { ok: true } : gitFailure(r);
  }

  const netFailure = (r, remote) => {
    if (r.missing) return noGit();
    const msg = messageOf(r);
    return { ok: false, failure: classifyPushError(msg), error: msg, ...(remote ? { remote } : {}) };
  };

  /** 把 `branch` 作为 `target` 发到 `remote`，两个 ref 都写全名，同名标签干扰不了 */
  const pushBranch = (folder, remote, branch, target, opts = []) =>
    git(['push', ...opts, '--', remote, `refs/heads/${branch}:refs/heads/${target}`], { cwd: folder, timeoutMs: NET_TIMEOUT_MS, net: true });

  /** 把这个分支第一次发到 `remote` 并把它设为上游（push -u） */
  async function gitPublish(root, remote) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (!isRemoteName(remote)) return { ok: false, failure: 'other', error: `"${String(remote).slice(0, 80)}" is not a remote` };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    // git 不认为是远端的名字会被当成路径或地址
    if (!(await remoteNames(folder)).includes(remote)) return { ok: false, failure: 'other', error: `"${remote}" is not a remote of this repository`, remote };
    const { branch } = await currentBranch(folder);
    if (!branch) return { ok: false, failure: 'other', error: 'There is no branch to publish.', remote };
    const r = await pushBranch(folder, remote, branch, branch, ['--set-upstream']);
    return r.ok ? { ok: true, remote } : netFailure(r, remote);
  }

  /**
   * 把这个分支的版本发到它已经跟踪的上游。只 push：不 fetch、不 merge、不 rebase，所以改不了任何人的文件。
   * 远端已经往前走了就如实报告并放着不动；把它的版本拿进来是 gitSync 的事。
   */
  async function gitPush(root) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const { branch } = await currentBranch(folder);
    // 什么都不跟踪的分支无处可去；给它一个地方是 gitPublish
    if (!branch) return { ok: false, failure: 'no-upstream' };
    const up = await upstreamOf(folder, branch);
    if (!up) return { ok: false, failure: 'no-upstream' };
    // 显式 refspec：上游分支名字不同时，单独的 `git push` 会拒绝
    const r = await pushBranch(folder, up.remote, branch, up.ref);
    return r.ok ? { ok: true, remote: up.remote } : netFailure(r, up.remote);
  }

  /** 检查新版本：fetch 这个分支同步的远端，说明落后多少 */
  const fetchUpstream = async (root, timeoutMs) => {
    const { folder, done } = await folderRepo(root);
    if (done) return done;
    const { branch } = await currentBranch(folder);
    if (!branch) return { ok: false, failure: 'no-upstream' };
    const up = await upstreamOf(folder, branch);
    if (!up) return { ok: false, failure: 'no-upstream' };
    // --prune：那边删掉的分支这边也删，否则它永远看起来活着
    const r = await git(['fetch', '--prune', '--', up.remote], { cwd: folder, timeoutMs, net: true });
    if (!r.ok) return netFailure(r, up.remote);
    if (!(await upstreamExists(folder))) return { ok: false, failure: 'no-upstream', remote: up.remote };
    const [ahead, behind] = await aheadBehind(folder);
    return { ok: true, remote: up.remote, ahead, behind };
  };

  function gitFetch(root) {
    return fetchUpstream(root, NET_TIMEOUT_MS);
  }

  function gitFetchQuiet(root) {
    return fetchUpstream(root, QUIET_FETCH_TIMEOUT_MS);
  }

  /** 把上游的提交拿进来，或者让一切保持原样 */
  const takeIn = async (folder, diverged, message) => {
    if (!diverged) {
      // 这里没有远端缺的东西：向前移动；git 会拒绝，对未保存的工作分毫不动
      const r = await retryLocked(() => git(['merge', '--ff-only', '@{u}'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
      const msg = textOf(r);
      if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg), error: messageOf(r) };
      const [, behind] = await aheadBehind(folder);
      return behind === 0 ? { ok: true } : { ok: false, failure: 'other', error: messageOf(r) || 'git did not move to the new versions' };
    }
    const blockers = await mergeBlockers(folder, '@{u}');
    if (blockers.run) return { ok: false, failure: 'other', error: messageOf(blockers.run) };
    if (blockers.files.length) return { ok: false, failure: 'dirty', files: blockers.files };
    // 冲突以 1 退出、报告在 stdout；它留下的状态就是答案
    const r = await retryLocked(() => git(['merge', '--no-edit', ...mergeMessage(message), '@{u}'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    if (await mergeInProgress(folder)) {
      const st = await statusOf(folder);
      const conflicted = st.ok ? st.files.filter((f) => isUnmerged(f.x, f.y)).map((f) => f.path) : [];
      await retryLocked(() => git(['merge', '--abort'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
      return conflicted.length
        ? { ok: false, failure: 'conflict', files: conflicted, error: messageOf(r) }
        : { ok: false, failure: 'other', error: messageOf(r) };
    }
    const msg = textOf(r);
    if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg), error: messageOf(r) };
    const [, behind] = await aheadBehind(folder);
    return behind === 0 ? { ok: true } : { ok: false, failure: 'other', error: messageOf(r) || 'git did not join the two histories' };
  };

  /**
   * 让这个分支与上游齐平：fetch、拿进远端有的、再发出去它没有的。绝不把项目留在半合并的状态：
   * 冲突的合并被撤销并点名文件（'conflict'）；挡路的未保存工作让它在尝试之前就停下（'dirty'）。
   */
  async function gitSync(root, message) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const bad = badMessage(message, { required: false });
    if (bad) return { ok: false, failure: 'other', error: bad };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    if (!(await isInsideRoots(repo.top))) return outsideRepo(repo);
    const { branch } = await currentBranch(folder);
    if (!branch) return { ok: false, failure: 'no-upstream' };
    const up = await upstreamOf(folder, branch);
    if (!up) return { ok: false, failure: 'no-upstream' };
    const fetched = await git(['fetch', '--prune', '--', up.remote], { cwd: folder, timeoutMs: NET_TIMEOUT_MS, net: true });
    if (!fetched.ok) return netFailure(fetched, up.remote);
    // 分支在远端被删、fetch 把它 prune 掉了：没有可 sync 的对象
    if (!(await upstreamExists(folder))) return { ok: false, failure: 'no-upstream', remote: up.remote };
    const [ahead, behind] = await aheadBehind(folder);
    if (behind > 0) {
      const took = await takeIn(folder, ahead > 0, message);
      if (!took.ok) {
        // 挡路的文件是绝对路径，与 switch 和 Combine 给的一致
        return { ...took, ...(took.failure === 'dirty' ? { files: (took.files ?? []).map((f) => repo.anywhere(f)) } : {}), remote: up.remote };
      }
    }
    const [toSend] = await aheadBehind(folder);
    if (toSend > 0) {
      const pushed = await pushBranch(folder, up.remote, branch, up.ref);
      if (!pushed.ok) return netFailure(pushed, up.remote);
    }
    return { ok: true, remote: up.remote, pulled: behind, pushed: toSend };
  }

  // ---- 合并两条线的工作 ----

  /**
   * 把上游合并进这个分支，git 合不拢的地方留在文件里标记：Sync 报告冲突后的那一步。
   * 绝不压在合并会碰到的未保存工作之上。
   */
  async function gitCombine(root, message) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const bad = badMessage(message, { required: false });
    if (bad) return { ok: false, error: bad };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    if (!(await isInsideRoots(repo.top))) return outsideRepo(repo);
    if (operationIn(repo.gitDir)) return { ok: false, failure: 'busy' };
    const st = await statusOf(folder, ['--branch', '--untracked-files=no']);
    if (!st.ok) return gitFailure(st.run);
    const tracking = st.upstream && st.ab ? st.upstream : null;
    if (!st.branch || st.detached || !tracking || !isBranchName(tracking)) return { ok: false, failure: 'no-upstream' };
    const blockers = await mergeBlockers(folder, tracking);
    if (blockers.run) return gitFailure(blockers.run);
    if (blockers.files.length) return { ok: false, failure: 'dirty', files: blockers.files.map((p) => repo.anywhere(p)) };
    // 用上游自己的名字而不是 @{u}：git 会把它写进每一处标记的地方
    const r = await retryLocked(() => git(['merge', '--no-edit', ...mergeMessage(message), tracking], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    if (await mergeInProgress(folder)) {
      const after = await statusOf(folder);
      const conflicts = after.ok ? after.files.filter((f) => isUnmerged(f.x, f.y)).map((f) => repo.anywhere(f.path)) : [];
      return { ok: true, with: tracking, conflicts };
    }
    const msg = textOf(r);
    if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg).map((p) => repo.anywhere(p)) };
    const [, behind] = await aheadBehind(folder);
    return behind === 0 ? { ok: true, with: tracking, conflicts: [] } : { ok: false, error: messageOf(r) || 'git did not join the two histories' };
  }

  /** 把合并存成一个版本；任何文件还留有标记的地方时拒绝 */
  async function gitFinishCombine(root) {
    const { folder, repo, done } = await folderRepo(root);
    if (done) return done;
    if (!(await isInsideRoots(repo.top))) return outsideRepo(repo);
    if (!(await mergeInProgress(folder))) return { ok: false, failure: 'not-combining' };
    const st = await statusOf(folder);
    if (!st.ok) return gitFailure(st.run);
    const conflicted = st.files.filter((f) => isUnmerged(f.x, f.y));
    const marked = [];
    for (const f of conflicted) {
      const abs = repo.anywhere(f.path);
      if ((await wholeFileChoice(f.x, f.y, abs)) || (await stillMarked(folder, f.path, abs))) marked.push(abs);
    }
    if (marked.length) return { ok: false, failure: 'markers', files: marked };
    // -A：一侧删掉的文件，以它的不存在与以它的存在一样算是定下来了
    const added = await runInChunks(conflicted.map((f) => topSpec(f.path)), (chunk) =>
      retryLocked(() => git(['add', '-A', '--', ...chunk], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }))
    );
    if (!added.ok) return gitFailure(added);
    // strip：git 的 "# Conflicts:" 清单对编辑器来说是注释
    return commitOrFail(folder, ['--no-edit', '--cleanup=strip']);
  }

  /** 把一切放回合并开始之前的样子；没有可取消的不算失败 */
  async function gitCancelCombine(root) {
    const { folder, repo, done } = await folderRepo(root);
    if (done) return done;
    if (!(await isInsideRoots(repo.top))) return outsideRepo(repo);
    if (!(await mergeInProgress(folder))) return { ok: true };
    const r = await retryLocked(() => git(['merge', '--abort'], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    return r.ok ? { ok: true } : gitFailure(r);
  }

  /** 两侧都改了的文件，取某一侧的整个文件（一张图、一个 PDF，或一侧删掉的那个） */
  async function gitKeepSide(root, path, side) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    const abs = await confine(path);
    if (side !== 'mine' && side !== 'theirs') return { ok: false, error: 'Not a side of the merge' };
    const rr = await openRepo(folder);
    if (!rr.repo) return reasonOf(rr);
    const repo = rr.repo;
    const rel = repo.toGit(abs);
    if (!rel) return { ok: false, error: 'Not a file in this repository' };
    const spec = topSpec(rel);
    if (!(await mergeInProgress(folder))) return { ok: false, error: 'Nothing is being combined' };
    const st = await statusOf(folder, ['--', spec]);
    if (!st.ok) return gitFailure(st.run);
    const f = st.files.find((e) => fold(e.path) === fold(rel) && isUnmerged(e.x, e.y));
    if (!f) return { ok: false, error: 'This file is not being combined' };
    const whole = await wholeFileChoice(f.x, f.y, abs);
    const r = await retryLocked(() => git(['checkout', side === 'mine' ? '--ours' : '--theirs', '--', spec], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    if (r.ok) {
      // 图里没有任何东西能表明选择已经做了：记录下来才算
      if (!whole) return { ok: true };
      const added = await retryLocked(() => git(['add', '--', spec], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
      return added.ok ? { ok: true } : gitFailure(added);
    }
    // 保留删掉文件的那一侧，文件就保持删除
    if (!/does not have (our|their) version/i.test(textOf(r))) return gitFailure(r);
    const removed = await retryLocked(() => git(['rm', '-q', '--', spec], { cwd: folder, timeoutMs: WRITE_TIMEOUT_MS }));
    return removed.ok ? { ok: true } : gitFailure(removed);
  }

  // ---- 信任 ----

  /**
   * 把 git 拒绝的仓库（「dubious ownership」：U 盘、从别的账号拷来的文件夹）列进全局 safe.directory。
   * 路径重新问 git 而不是信窗口的，而且只有允许根之内的仓库才会被信任。
   */
  async function gitTrustRepo(root) {
    const folder = await confineDir(root);
    if (!folder) return NOT_FOLDER;
    if (gitMissing) return noGit();
    const probe = await git(['rev-parse', '--show-toplevel'], { cwd: folder });
    // 没有被拒绝：已经信任了，也许是终端里加的
    if (probe.ok) return { ok: true };
    if (probe.missing) return noGit();
    const suggested = unsafeRepoFrom(textOf(probe));
    if (!suggested) return { ok: false, error: messageOf(probe) };
    const onDisk = suggested.replace(/^%\(prefix\)\//, '');
    if (!(await isInsideRoots(onDisk))) {
      return { ok: false, error: `Only a repository inside the open folder can be trusted here (git refuses ${suggested}).` };
    }
    // 从 home 跑：全局配置不是被拒绝的仓库说了算的
    const home = homedir();
    const listed = await git(['config', '--global', '--get-all', 'safe.directory'], { cwd: home });
    const already = listed.ok && listed.stdout.split(/\r?\n/).some((line) => line.trim() === suggested);
    if (!already) {
      const added = await git(['config', '--global', '--add', 'safe.directory', suggested], { cwd: home, timeoutMs: WRITE_TIMEOUT_MS });
      if (!added.ok) return gitFailure(added);
    }
    // 这个拒绝之前被记成了「这里没有仓库」
    gitRecheck();
    return { ok: true, path: suggested };
  }

  // ---- 克隆 ----

  /** 文件夹已存在且里面有东西 */
  async function occupied(dir) {
    try {
      return (await readdir(dir)).length > 0;
    } catch {
      return false; // 还不在，克隆正要这样
    }
  }

  const CHECKOUT_FAILED_RE = /clone succeeded, but checkout failed/i;

  /** 一个克隆自己的文件已经到位：子模块取不到时 git 以非零退出，但项目已经签出 */
  async function checkedOut(dir) {
    try {
      const r = await runGit(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: dir, env });
      return r.ok && r.stdout.trim() !== '' && (await occupied(join(dir, '.git')));
    } catch {
      return false;
    }
  }

  /**
   * `git clone` 地址到 `<parent>/<name>`。文件夹必须尚不存在或为空：git 拒绝其它情况，
   * 先说清楚就不用为了被拒绝而先下载一遍。失败时 git 会删掉它建的文件夹，所以失败不留痕迹——
   * 除了项目本身到了、子模块没到的情况：那时项目被打开，并告知作者。
   * `parent` 与其它根参数一样被围栏在允许根之内：克隆会在磁盘上写一整棵目录树。
   * 进度以 { stage, percent } 回调；`signal` 中止时 git 删掉已下载的东西。
   */
  async function gitClone(url, parent, name, opts = {}, onProgress = null, signal = null) {
    if (!isRemoteUrl(url) || !isFolderName(name) || typeof parent !== 'string' || !isAbsolute(parent)) return { ok: false, failure: 'invalid' };
    const safeParent = await confine(parent);
    const st = await stat(safeParent).catch(() => null);
    if (!st?.isDirectory()) return { ok: false, failure: 'invalid' };
    const target = join(safeParent, name);
    if (await occupied(target)) return { ok: false, failure: 'exists', path: target };

    const shallow = opts && opts.shallow === true;
    const args = ['clone', '--progress', ...(shallow ? ['--depth', '1', '--shallow-submodules'] : []), '--recurse-submodules', '--', url.trim(), target];
    let last = null;
    const onLine = (line) => {
      if (!onProgress) return;
      const p = parseCloneProgress(line);
      // 同一阶段同一百分比只报一次：大仓库的进度行非常多
      if (!p || (last && last.stage === p.stage && last.percent === p.percent)) return;
      last = p;
      try {
        onProgress(p);
      } catch {
        /* 进度回调出错不影响克隆 */
      }
    };
    const stop = new AbortController();
    runningClones.add(stop);
    if (signal) {
      if (signal.aborted) stop.abort();
      else signal.addEventListener('abort', () => stop.abort(), { once: true });
    }
    try {
      const r = await runGit(args, { cwd: safeParent, timeoutMs: NET_TIMEOUT_MS, net: true, onStderrLine: onLine, signal: stop.signal });
      if (r.missing) {
        gitMissing = true;
        return { ok: false, reason: 'no-git' };
      }
      if (r.ok) return { ok: true, path: target };
      if (r.cancelled) return { ok: false, failure: 'cancelled' };
      const msg = messageOf(r);
      // 历史到了但文件写不出来（Git LFS 下载失败、这个名字系统不收）：打开的话每个文件都读作已删除，
      // 存版本会记下这一点。文件夹删掉，重试从干净的开始
      if (CHECKOUT_FAILED_RE.test(msg)) {
        await rm(target, { recursive: true, force: true }).catch(() => {});
        return { ok: false, failure: 'checkout', error: msg };
      }
      if (await checkedOut(target)) return { ok: true, path: target, submodules: msg };
      return { ok: false, failure: classifyCloneError(msg), error: msg };
    } finally {
      runningClones.delete(stop);
    }
  }

  /** 停掉正在跑的克隆；git 会删掉它已下载的东西。没有在跑的克隆时也是 true */
  function gitCancelClone() {
    for (const stop of runningClones) stop.abort();
    return true;
  }

  return {
    gitStatus,
    gitShow,
    gitShowAt,
    gitFileAt,
    gitLog,
    gitFileLog,
    gitChangesIn,
    gitChangesSince,
    gitInit,
    gitStage,
    gitUnstage,
    gitDiscard,
    gitCommit,
    gitRestore,
    gitRestoreInTheWay,
    gitIdentity,
    gitSetIdentity,
    gitBranches,
    gitSwitch,
    gitRemotes,
    gitAddRemote,
    gitFetch,
    gitFetchQuiet,
    gitSync,
    gitPush,
    gitPublish,
    gitTrustRepo,
    gitCombine,
    gitFinishCombine,
    gitCancelCombine,
    gitKeepSide,
    gitClone,
    gitCancelClone,
    gitRecheck: async () => gitRecheck()
  };
}
