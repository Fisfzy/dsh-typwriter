import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { branchState, git, initRepo, PaperGitError, requireRepo, repoRoot } from './paper-git.js';

const exec = promisify(execFile);
const REMOTE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TARGET_REF = 'refs/heads/';
const BINDING = 'typwriter.binding';
const fail = (code) => { throw new PaperGitError(code); };

export function remoteAddress(input) {
  if (typeof input !== 'string') fail('bad-url');
  const value = input.trim();
  if (!value || value.length > 500 || /[\s\\?#\x00-\x1f\x7f]/u.test(value)) fail('bad-url');
  if (/^[\w.-]+@[\w.-]+:[\w./~-]+$/u.test(value)) return value;
  let u;
  try {
    u = new URL(value);
  } catch {
    fail('bad-url');
  }
  if (!/^(?:https|ssh):\/\//i.test(value) || !u.hostname || u.pathname.length < 2 || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)
    || u.password || (u.protocol === 'https:' && u.username) || (u.protocol === 'ssh:' && !/^[\w.-]*$/.test(u.username))) {
    fail('bad-url');
  }
  return u.href;
}

function netFailure(error, authCode = 'remote-auth', fallback = 'remote-unreadable') {
  if (error instanceof PaperGitError) throw error;
  const message = error.stderr || '';
  if (/could not read (?:username|password)|permission denied|authentication|access denied|returned error: 40[13]|repository not found|host key verification failed/i.test(message)) {
    fail(authCode);
  }
  fail(fallback);
}

function pushFailure(error) {
  const status = (error.stdout || '').split(/\r?\n/).find((line) => line.startsWith('!\t'))?.split('\t')[2];
  if (status?.startsWith('[rejected]')) fail('remote-changed');
  if (status?.startsWith('[remote rejected]')) fail('remote-rejected');
  netFailure(error, 'upload-auth', 'upload-failed');
}

async function runGh(root, args) {
  return (await exec('gh', args, {
    cwd: root, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    timeout: 30_000, windowsHide: true, maxBuffer: 256 * 1024
  })).stdout;
}

function githubSlug(url) {
  const result = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  return result?.[1] ?? null;
}

function cloneName(name) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,79}$/u.test(name)
    || /[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) fail('bad-folder');
  return name;
}

export class PaperRemotes {
  #plans = new Map();
  #bindings = new Map();

  constructor({ run = git, github = runGh, pickDirectory } = {}) {
    this.run = run;
    this.github = github;
    this.pickDirectory = pickDirectory;
  }

  async #config(root, key) {
    try {
      return (await this.run(root, ['config', '--local', '--get', key])).trim();
    } catch (error) {
      if (error.code === 1) return null;
      throw error;
    }
  }

  async #remoteNames(root) {
    return (await this.run(root, ['remote'])).trim().split(/\r?\n/).filter(Boolean);
  }

  async #assertBranch(root, branch) {
    if (typeof branch !== 'string' || !branch || branch.length > 200) fail('bad-branch');
    try {
      await this.run(root, ['check-ref-format', TARGET_REF + branch]);
    } catch {
      fail('bad-branch');
    }
    return branch;
  }

  async #verifyUrl(root, input) {
    const url = remoteAddress(input);
    const resolved = (await this.run(root, ['ls-remote', '--get-url', '--', url])).trim();
    if (resolved !== url) fail('url-alias');
    try {
      const pushAliases = await this.run(root, ['config', '--null', '--get-regexp', '^url\\..*\\.pushinsteadof$']);
      if (pushAliases.split('\0').some((entry) => entry.includes('\n') && url.startsWith(entry.slice(entry.indexOf('\n') + 1)))) {
        fail('url-alias');
      }
    } catch (error) {
      if (error.code !== 1) throw error;
    }
    return url;
  }

  async #probe(root, url, branch) {
    try {
      const refs = (await this.run(root, ['ls-remote', '--symref', '--', url], { timeout: 20_000 })).trim();
      const rows = refs.split(/\r?\n/).map((line) => line.split('\t'));
      return {
        empty: !rows.some(([oid, ref]) => COMMIT.test(oid) && ref),
        commit: rows.find(([oid, ref]) => ref === TARGET_REF + branch && COMMIT.test(oid))?.[0] ?? null
      };
    } catch (error) {
      netFailure(error);
    }
  }

  async #target(root) {
    if (!await repoRoot(root)) return null;
    const local = await branchState(root);
    const configured = await this.#config(root, BINDING);
    const names = await this.#remoteNames(root);
    let selection;
    if (configured) {
      try {
        selection = JSON.parse(configured);
      } catch {
        fail('bad-binding');
      }
      if (!selection || !names.includes(selection.remote)) fail('bad-binding');
    } else {
      const tracked = local.branch ? await this.#config(root, `branch.${local.branch}.remote`) : null;
      const upstream = tracked && names.includes(tracked);
      const remote = upstream ? tracked : names.length === 1 ? names[0] : null;
      if (!remote) return null;
      const merge = upstream ? await this.#config(root, `branch.${local.branch}.merge`) : null;
      selection = { remote, branch: merge?.startsWith(TARGET_REF) ? merge.slice(TARGET_REF.length) : local.branch || 'main' };
    }
    if (!REMOTE_NAME.test(selection.remote)) fail('bad-binding');
    const branch = await this.#assertBranch(root, selection.branch);
    // Read the stored address, not the rewritten address nor a different pushurl. No URL credentials leave the host.
    const url = await this.#verifyUrl(root, await this.#config(root, `remote.${selection.remote}.url`));
    return { ...local, remote: selection.remote, url, targetBranch: branch };
  }

  async inspect(root) {
    const target = await this.#target(root);
    if (!target) return { state: 'unbound' };
    return this.#connected(target, await this.#probe(root, target.url, target.targetBranch));
  }

  #connected(target, { empty, commit }) {
    return {
      ...target,
      remoteHead: commit,
      state: commit && commit === target.head ? 'synced' : empty ? 'empty' : 'connected'
    };
  }

  async bind(root, input, desiredBranch) {
    const plan = await this.prepareBinding(root, input, desiredBranch);
    return this.bindReviewed(root, plan.token);
  }

  async prepareBinding(root, input, desiredBranch) {
    const hasRepo = await repoRoot(root);
    const url = await this.#verifyUrl(root, input);
    const branch = await this.#assertBranch(root, desiredBranch || (hasRepo && (await branchState(root)).branch) || 'main');
    const { empty, commit } = await this.#probe(root, url, branch);
    const token = randomUUID();
    const now = Date.now();
    for (const [key, plan] of this.#bindings) {
      if (plan.expires < now || this.#bindings.size > 20) this.#bindings.delete(key);
    }
    this.#bindings.set(token, { root, url, branch, empty, commit, expires: now + 5 * 60_000 });
    return { token, url, branch, empty, remoteHead: commit };
  }

  async bindReviewed(root, token) {
    const plan = this.#bindings.get(token);
    if (!plan || plan.root !== root) fail('binding-expired');
    this.#bindings.delete(token);
    if (plan.expires < Date.now()) fail('binding-expired');
    const { url, branch } = plan;
    await this.#verifyUrl(root, url);
    const { empty, commit } = await this.#probe(root, url, branch);
    if (empty !== plan.empty || commit !== plan.commit) fail('binding-changed');
    await initRepo(root);
    const names = await this.#remoteNames(root);
    let name;
    for (const candidate of names.filter((n) => REMOTE_NAME.test(n))) {
      if (await this.#config(root, `remote.${candidate}.url`) === url) {
        name = candidate;
        break;
      }
    }
    if (!name) {
      name = names.includes('origin') ? 'paper' : 'origin';
      for (let suffix = 2; names.includes(name); suffix++) name = `paper-${suffix}`;
      await this.run(root, ['remote', 'add', '--', name, url]);
    }
    await this.run(root, ['config', '--local', BINDING, JSON.stringify({ remote: name, branch })]);
    const target = await this.#target(root);
    if (target?.url !== url || target.targetBranch !== branch) fail('bad-binding');
    return this.#connected(target, { empty, commit });
  }

  async #githubInfo(root, slug) {
    const result = JSON.parse(await this.github(root, ['repo', 'view', slug, '--json', 'url,visibility']));
    if (!result || !['PRIVATE', 'INTERNAL', 'PUBLIC'].includes(result.visibility)) fail('visibility-unknown');
    const url = remoteAddress(result.url);
    if (githubSlug(url)?.toLowerCase() !== slug.toLowerCase()) fail('wrong-remote');
    return { url, visibility: result.visibility };
  }

  async createPrivate(root, slug, desiredBranch) {
    if (typeof slug !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(slug) || slug.length > 130) fail('bad-repo-name');
    const hasRepo = await repoRoot(root);
    if (hasRepo && (await this.#remoteNames(root)).length) fail('already-bound');
    await this.#assertBranch(root, desiredBranch || (hasRepo && (await branchState(root)).branch) || 'main');
    try {
      // No source, no remote addition, no upload. Upload always has its own review step.
      await this.github(root, ['repo', 'create', slug, '--private']);
    } catch (error) {
      if (error.code === 'ENOENT') fail('no-gh');
      fail('github-create-failed');
    }
    let result;
    try {
      result = await this.#githubInfo(root, slug);
    } catch {
      fail('private-created-unverified');
    }
    if (result.visibility !== 'PRIVATE') fail('private-created-unverified');
    try {
      return await this.bind(root, result.url, desiredBranch);
    } catch {
      fail('private-created-unbound');
    }
  }

  async clone(root, input, name) {
    const url = await this.#verifyUrl(root, input);
    const folder = cloneName(name);
    const parent = await this.pickDirectory?.();
    if (parent === undefined) fail('no-folder-picker');
    if (!parent) fail('cancelled');
    const canonical = await realpath(parent);
    if (!(await stat(canonical)).isDirectory()) fail('bad-folder');
    const destination = join(canonical, folder);
    const existing = await lstat(destination).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) fail('folder-exists');
    await this.#probe(root, url, 'main');
    await this.#verifyUrl(canonical, url);
    try {
      await this.run(canonical, ['clone', '--no-recurse-submodules', '--', url, destination], { timeout: 90_000 });
    } catch (error) {
      netFailure(error);
    }
    const cloned = await realpath(destination);
    return { root: cloned, remote: await this.inspect(cloned).catch(() => null) };
  }

  async #uploadState(root) {
    const target = await this.inspect(root);
    if (target.state === 'unbound') fail('not-bound');
    if (!target.branch || !target.head) fail('no-local-version');
    if (target.state === 'synced') fail('already-synced');
    if (target.state !== 'empty') {
      if (!target.remoteHead) fail('remote-has-history');
      try {
        await this.run(root, ['merge-base', '--is-ancestor', target.remoteHead, target.head]);
      } catch {
        fail('remote-has-history');
      }
    }
    return target;
  }

  async #visibility(root, target) {
    const slug = githubSlug(target.url);
    if (!slug) return 'UNKNOWN';
    try {
      return (await this.#githubInfo(root, slug)).visibility;
    } catch {
      return 'UNKNOWN';
    }
  }

  async prepareUpload(root) {
    const target = await this.#uploadState(root);
    const visibility = await this.#visibility(root, target);
    // Display filenames from the full commit range being sent, including older or deleted files.
    const range = target.remoteHead ? [target.head, `^${target.remoteHead}`] : [target.head];
    const options = ['log', '--no-show-signature', '--format=', '--name-only', '--full-history', '--diff-merges=separate', '--no-renames', '-z'];
    const output = await this.run(root, [...options, ...range, '--']);
    const files = [...new Set(output.split('\0').filter(Boolean))].sort();
    if (files.length > 3000) fail('too-many-files');
    const token = randomUUID();
    const now = Date.now();
    for (const [key, plan] of this.#plans) {
      if (plan.expires < now || plan.root === root || this.#plans.size > 20) this.#plans.delete(key);
    }
    this.#plans.set(token, { root, target, visibility, expires: now + 5 * 60_000 });
    return { token, url: target.url, branch: target.targetBranch, commit: target.head, visibility, files };
  }

  async upload(root, token, visibility) {
    const plan = this.#plans.get(token);
    this.#plans.delete(token);
    if (!plan || plan.root !== root || plan.expires < Date.now()) fail('upload-expired');
    if (!['PRIVATE', 'INTERNAL', 'PUBLIC'].includes(visibility) ||
      (plan.visibility !== 'UNKNOWN' && visibility !== plan.visibility)) fail('upload-changed');
    const target = await this.#uploadState(root);
    if (['url', 'targetBranch', 'branch', 'head', 'remoteHead'].some((key) => target[key] !== plan.target[key])
      || await this.#visibility(root, target) !== plan.visibility) fail('upload-changed');
    try {
      // The reviewed remote must still be at the exact expected commit when receive-pack updates it.
      // Ancestry was checked above, so the lease cannot authorize a non-fast-forward update.
      await this.run(root, ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
        `--force-with-lease=${TARGET_REF}${target.targetBranch}:${target.remoteHead ?? ''}`, '--', target.url,
        `${target.head}:${TARGET_REF}${target.targetBranch}`], { timeout: 90_000 });
    } catch (error) {
      pushFailure(error);
    }
    const checked = await this.inspect(root).catch(() => null);
    if (checked?.state !== 'synced' || checked.url !== target.url || checked.targetBranch !== target.targetBranch
      || checked.remoteHead !== target.head) fail('upload-unverified');
    return checked;
  }
}
