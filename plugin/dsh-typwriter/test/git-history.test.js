// 真实临时仓库上的 Git 引擎与本地历史：走完 init/status/stage/unstage/discard/commit/log/fileLog/show/
// branches/switch 的生命周期，验证围栏拒绝越界路径，以及 push / clone / 取消克隆的返回形状。
// 所有 git 都在一个隔离的 HOME 与全局配置下运行，宿主自己的 ~/.gitconfig（gpgsign、defaultBranch）
// 影响不到结果。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';
import {
  GIT_CHANNELS,
  classifyCloneError,
  classifyPushError,
  createGitEngine,
  isBranchName,
  isFolderName,
  isRemoteUrl,
  parseBlockingFiles,
  parseCloneProgress,
  parseGitLog,
  parseStatusV2
} from '../src/host/git.js';
import { LocalHistory, LOCAL_HISTORY_LIMITS } from '../src/host/localHistory.js';
import { createDispatch } from '../src/host/rpc.js';

const exec = promisify(execFile);

async function tempDir(prefix) {
  // 引擎按 realpath 返回路径（围栏就是这么做的）：macOS 的 /tmp 其实是 /private/tmp，
  // 所以期望值必须从真实路径算起
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

/** 隔离的 git 环境：自己的 HOME 与全局配置、固定的作者，不读系统配置 */
async function sandbox(prefix) {
  const base = await tempDir(prefix);
  const home = join(base, 'home');
  const root = join(base, 'paper');
  await mkdir(home, { recursive: true });
  await mkdir(root, { recursive: true });
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_AUTHOR_NAME: 'Author',
    GIT_AUTHOR_EMAIL: 'author@example.com',
    GIT_COMMITTER_NAME: 'Author',
    GIT_COMMITTER_EMAIL: 'author@example.com',
    // commit 之后 git 自己会在后台拉起 maintenance run --auto：关掉它，测试只看到引擎启动的 git，
    // 后台 gc 也不会与临时目录的清理赛跑
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'maintenance.auto',
    GIT_CONFIG_VALUE_0: 'false'
  };
  const git = (args, cwd = root) => exec('git', args, { cwd, env: { ...process.env, ...env } });
  const engine = (roots = [root]) => createGitEngine({ allowedRoots: roots, env });
  const write = async (rel, text) => {
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), text, 'utf8');
  };
  const dispose = () => rm(base, { recursive: true, force: true });
  return { base, home, root, env, git, engine, write, dispose };
}

const entryFor = (status, file) => status.entries.find((e) => e.path.endsWith(file));
const eacces = { code: 'EACCES' };
const contentsOf = async (history, file) => {
  const out = [];
  for (const e of await history.list(file)) out.push(await history.read(file, e.id));
  return out;
};

describe('git engine on a real repository', () => {
  it('walks the lifecycle: init, status, stage, unstage, commit, discard, log, show', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();

    assert.equal((await g.gitStatus(s.root)).reason, 'not-a-repo');
    assert.deepEqual(await g.gitInit(s.root), { ok: true });
    // 仓库缓存：init 之后立刻问，必须已经是仓库
    const empty = await g.gitStatus(s.root);
    assert.equal(empty.ok, true);
    assert.equal(empty.branch, 'main');
    assert.equal(empty.hasCommits, false);
    assert.equal(empty.head, '');
    assert.equal(empty.repoRoot, s.root);
    assert.deepEqual(empty.entries, []);

    await s.write('main.typ', '= Title\n');
    let st = await g.gitStatus(s.root);
    assert.deepEqual(entryFor(st, 'main.typ'), { path: join(s.root, 'main.typ'), x: '?', y: '?' });

    assert.deepEqual(await g.gitStage(s.root, [join(s.root, 'main.typ')]), { ok: true });
    st = await g.gitStatus(s.root);
    assert.equal(entryFor(st, 'main.typ').x, 'A');

    assert.deepEqual(await g.gitUnstage(s.root, [join(s.root, 'main.typ')]), { ok: true });
    st = await g.gitStatus(s.root);
    assert.equal(entryFor(st, 'main.typ').x, '?');

    await g.gitStage(s.root, []);
    assert.deepEqual(await g.gitCommit(s.root, 'first version'), { ok: true });
    st = await g.gitStatus(s.root);
    assert.deepEqual(st.entries, []);
    assert.equal(st.hasCommits, true);
    assert.match(st.head, /^[0-9a-f]{40}$/);

    const log = await g.gitLog(s.root);
    assert.equal(log.ok, true);
    assert.equal(log.hasMore, false);
    assert.deepEqual(
      log.entries.map((e) => [e.subject, e.author, e.parentCount]),
      [['first version', 'Author', 0]]
    );

    await s.write('main.typ', '= Title\n= More\n');
    st = await g.gitStatus(s.root);
    assert.deepEqual(entryFor(st, 'main.typ'), { path: join(s.root, 'main.typ'), x: ' ', y: 'M' });
    assert.deepEqual(await g.gitDiscard(s.root, [join(s.root, 'main.typ')]), { ok: true });
    assert.equal(await readFile(join(s.root, 'main.typ'), 'utf8'), '= Title\n');
    assert.deepEqual((await g.gitStatus(s.root)).entries, []);

    // 提交信息必填；什么都没改时提交失败而不是假装成功
    assert.deepEqual(await g.gitCommit(s.root, '   '), { ok: false, error: 'A commit message is required' });
    assert.equal((await g.gitCommit(s.root, 'nothing to record')).ok, false);
    // 日志一页：多读一条才知道还有更多
    const page = await g.gitLog(s.root, 1);
    assert.equal(page.entries.length, 1);
    assert.equal(page.hasMore, false);
  });

  it('unstages before the first commit through rm --cached', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('a.typ', 'a');
    await g.gitStage(s.root, []);
    assert.equal(entryFor(await g.gitStatus(s.root), 'a.typ').x, 'A');
    assert.deepEqual(await g.gitUnstage(s.root, [join(s.root, 'a.typ')]), { ok: true });
    assert.equal(entryFor(await g.gitStatus(s.root), 'a.typ').x, '?');
    // 没有 HEAD 可回退时丢弃：从索引恢复
    await g.gitStage(s.root, []);
    await s.write('a.typ', 'changed after staging');
    assert.deepEqual(await g.gitDiscard(s.root, [join(s.root, 'a.typ')]), { ok: true });
    assert.equal(await readFile(join(s.root, 'a.typ'), 'utf8'), 'a');
    assert.deepEqual(await g.gitDiscard(s.root, []), { ok: false, error: 'No files to discard' });
  });

  it('shows HEAD content, versions of a file, and an empty baseline for new files', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('ch1.typ', 'v1');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'one');
    const file = join(s.root, 'ch1.typ');

    assert.deepEqual(await g.gitShow(file), { ok: true, hasHead: true, content: 'v1' });
    assert.deepEqual(await g.gitShowAt(file, 'HEAD'), { ok: true, hasHead: true, content: 'v1' });
    assert.deepEqual(await g.gitFileAt(s.root, 'ch1.typ', 'HEAD'), { ok: true, hasHead: true, content: 'v1' });
    await s.write('new.typ', 'never committed');
    assert.deepEqual(await g.gitShow(join(s.root, 'new.typ')), { ok: true, hasHead: false, content: '' });

    await s.write('ch1.typ', 'v2');
    // 只暂存这一个：下面 new.typ 仍是未跟踪的，不该出现在「与那个版本的差别」里
    await g.gitStage(s.root, [file]);
    await g.gitCommit(s.root, 'two');
    const [two, one] = (await g.gitLog(s.root)).entries;
    assert.deepEqual(await g.gitShowAt(file, two.hash), { ok: true, hasHead: true, content: 'v2' });
    assert.deepEqual(await g.gitShowAt(file, `${two.hash}^1`), { ok: true, hasHead: true, content: 'v1' });
    assert.deepEqual(await g.gitShowAt(file, 'HEAD~1'), { ok: true, hasHead: true, content: 'v1' });

    assert.deepEqual(await g.gitChangesSince(s.root, one.hash), { ok: true, entries: [{ path: file, status: 'M' }] });
    const within = await g.gitChangesIn(s.root, two.hash);
    assert.equal(within.parent, one.hash);
    assert.deepEqual(within.entries, [{ path: file, status: 'M' }]);
    // 项目的第一个版本相对空：parent 为 null，文件是新增的
    const first = await g.gitChangesIn(s.root, one.hash);
    assert.equal(first.parent, null);
    assert.deepEqual(first.entries, [{ path: file, status: 'A' }]);
  });

  it('follows a file across renames in fileLog and names the path it had then', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('old.typ', 'first');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'add old');
    await s.git(['mv', 'old.typ', 'new.typ']);
    await s.git(['commit', '-qm', 'rename']);
    await s.write('new.typ', 'second');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'edit new');

    const log = await g.gitFileLog(s.root, join(s.root, 'new.typ'));
    assert.equal(log.ok, true);
    assert.deepEqual(
      log.entries.map((e) => e.subject),
      ['edit new', 'rename', 'add old']
    );
    // 那时叫另一个名字的版本带着它当时的绝对路径；当前名字的不带
    const then = log.entries.find((e) => e.subject === 'add old');
    assert.equal(then.path, join(s.root, 'old.typ'));
    assert.equal('path' in log.entries[0], false);

    // 一个 git 从没见过的文件：没有版本，不是失败
    assert.deepEqual(await g.gitFileLog(s.root, join(s.root, 'unseen.typ')), { ok: true, entries: [] });
    // limit 是上限
    assert.equal((await g.gitFileLog(s.root, join(s.root, 'new.typ'), 1)).entries.length, 1);
    // 相对路径按文件夹解析
    assert.equal((await g.gitFileLog(s.root, 'new.typ')).entries.length, 3);
  });

  it('lists branches and switches between them', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('a.typ', 'a');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'base');
    await s.git(['switch', '-qc', 'draft']);

    const branches = await g.gitBranches(s.root);
    assert.equal(branches.ok, true);
    assert.equal(branches.current, 'draft');
    assert.deepEqual(
      branches.local.map((b) => b.name).sort(),
      ['draft', 'main']
    );
    assert.equal(branches.local[0].upstream, null);
    assert.deepEqual(branches.remote, []);

    assert.deepEqual(await g.gitSwitch(s.root, 'main'), { ok: true, branch: 'main' });
    assert.equal((await g.gitStatus(s.root)).branch, 'main');
    assert.deepEqual(await g.gitSwitch(s.root, 'nope'), { ok: false, failure: 'missing' });
  });

  it('keeps non-ASCII paths exactly as they are on disk', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('论文/第一章.typ', '= 中文\n');
    const file = join(s.root, '论文', '第一章.typ');
    assert.equal(entryFor(await g.gitStatus(s.root), '第一章.typ').path, file);
    await g.gitStage(s.root, [file]);
    await g.gitCommit(s.root, '中文提交');
    assert.deepEqual(await g.gitShow(file), { ok: true, hasHead: true, content: '= 中文\n' });
    assert.equal((await g.gitLog(s.root)).entries[0].subject, '中文提交');
    assert.equal((await g.gitFileLog(s.root, file)).entries.length, 1);
  });

  it('passes -c core.quotepath=false -c core.fsmonitor=false and drops repository-redirecting environment', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const trace = join(s.base, 'trace.json');
    const g = createGitEngine({ allowedRoots: [s.root], env: { ...s.env, GIT_TRACE2_EVENT: trace } });
    await g.gitInit(s.root);
    await s.write('论文.typ', 'x');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'one');
    // 仓库自己把 quotepath 打开也没用：命令行配置优先
    await s.git(['config', 'core.quotepath', 'true']);
    const clean = await g.gitStatus(s.root);
    assert.deepEqual(clean.entries, []);
    assert.equal(clean.repoRoot, s.root);
    assert.equal(clean.hasCommits, true);
    const argvOf = (await readFile(trace, 'utf8'))
      .split('\n')
      .filter((line) => line.includes('"event":"start"'))
      .map((line) => JSON.parse(line).argv);
    assert.ok(argvOf.length >= 3, 'trace2 recorded every git');
    for (const argv of argvOf) {
      assert.match(argv[0], /git$/);
      const at = argv.indexOf('-c');
      assert.ok(at >= 0, 'config precedes the command');
      assert.deepEqual(argv.slice(at, at + 4), ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false']);
    }

    // 继承的 GIT_DIR / GIT_WORK_TREE 被丢弃：git 仍作用于围栏内的文件夹
    const elsewhere = join(s.base, 'elsewhere');
    await s.git(['init', '-q', '-b', 'main', elsewhere], s.base);
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
    try {
      process.env.GIT_DIR = join(elsewhere, '.git');
      process.env.GIT_WORK_TREE = elsewhere;
      const inside = await g.gitStatus(s.root);
      assert.equal(inside.ok, true);
      assert.equal(inside.repoRoot, s.root);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('treats every path as a literal pathspec after --', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('figure[1].typ', 'bracketed\n');
    await s.write('figure1.typ', 'plain\n');
    await s.write('-n.typ', 'dash\n');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'base');
    await s.write('figure[1].typ', 'bracketed CHANGED\n');
    await s.write('figure1.typ', 'plain CHANGED\n');
    await s.write('-n.typ', 'dash CHANGED\n');

    // 只丢弃带括号的那个：不带括号的原样保留，'-n' 也不会被当成选项
    assert.deepEqual(await g.gitDiscard(s.root, [join(s.root, 'figure[1].typ'), join(s.root, '-n.typ')]), { ok: true });
    assert.equal(await readFile(join(s.root, 'figure[1].typ'), 'utf8'), 'bracketed\n');
    assert.equal(await readFile(join(s.root, '-n.typ'), 'utf8'), 'dash\n');
    assert.equal(await readFile(join(s.root, 'figure1.typ'), 'utf8'), 'plain CHANGED\n');
  });

  it('scopes a folder inside a larger repository to that folder', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const big = join(s.base, 'big');
    await mkdir(big);
    await s.git(['init', '-q', '-b', 'main', big], big);
    await mkdir(join(big, 'thesis'));
    await writeFile(join(big, 'thesis', 'ch.typ'), 'mine\n');
    await writeFile(join(big, 'code.js'), 'theirs\n');
    await s.git(['add', '-A'], big);
    await s.git(['commit', '-qm', 'both'], big);
    await writeFile(join(big, 'code.js'), 'theirs CHANGED\n');
    await writeFile(join(big, 'thesis', 'ch.typ'), 'mine CHANGED\n');
    const thesis = join(big, 'thesis');
    const g = s.engine([thesis]);

    const st = await g.gitStatus(thesis);
    assert.equal(st.ok, true);
    // 仓库的其余部分白扫：只有文件夹里的行
    assert.deepEqual(
      st.entries.map((e) => e.path),
      [join(thesis, 'ch.typ')]
    );
    assert.equal(st.repoRoot, await realpath(big));
    assert.equal((await g.gitLog(thesis)).entries.length, 1);
    // 文件夹之外的文件不是「这个文件夹的文件」
    assert.equal(entryFor(await g.gitChangesSince(thesis, 'HEAD'), 'code.js'), undefined);
    // 整个工作树的操作在一个更大仓库的文件夹里被拒绝
    const refuse = await g.gitSwitch(thesis, 'main');
    assert.equal(refuse.ok, false);
    assert.match(refuse.error, /larger repository/);
    assert.match((await g.gitSync(thesis, '')).error, /larger repository/);
    // 没有路径时暂存的是文件夹，不是整个仓库
    assert.deepEqual(await g.gitStage(thesis, []), { ok: true });
    assert.equal((await s.git(['diff', '--cached', '--name-only'], big)).stdout.trim(), 'thesis/ch.typ');
    assert.deepEqual(await g.gitCommit(thesis, 'only mine'), { ok: true });
    // 工作树里 code.js 仍是未暂存的修改（第一列是索引，空格 = 没暂存）
    assert.equal((await s.git(['status', '--porcelain'], big)).stdout.replace(/\n$/, ''), ' M code.js');
  });

  it('restores a version forward as a new commit and names what stands in the way', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('a.typ', 'v1');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'one');
    const first = (await g.gitLog(s.root)).entries[0].hash;
    await s.write('a.typ', 'v2');
    await s.write('b.typ', 'added later');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'two');

    assert.deepEqual(await g.gitRestoreInTheWay(s.root, first), { ok: true, files: [] });
    await s.write('a.typ', 'unsaved');
    assert.deepEqual(await g.gitRestoreInTheWay(s.root, first), { ok: true, files: [join(s.root, 'a.typ')] });
    assert.match((await g.gitRestore(s.root, first, 'back')).error, /Save a version first/);

    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'three');
    // 恢复会删掉之后加的文件，并把 a.typ 放回 v1；恢复本身是一个新版本
    assert.equal((await g.gitRestore(s.root, first, 'back to one')).ok, true);
    assert.equal(await readFile(join(s.root, 'a.typ'), 'utf8'), 'v1');
    assert.equal(existsSync(join(s.root, 'b.typ')), false);
    const log = await g.gitLog(s.root);
    assert.equal(log.entries[0].subject, 'back to one');
    assert.equal(log.entries.length, 4);
    // 再恢复一次同一个版本：没什么可恢复的
    assert.deepEqual(await g.gitRestore(s.root, first, 'again'), { ok: false, failure: 'same', error: 'That version matches the current one.' });
    assert.deepEqual(await g.gitRestore(s.root, '--output=/tmp/x', 'x'), { ok: false, error: 'Invalid revision' });
    assert.equal(existsSync('/tmp/x'), false);
  });

  it('reads and writes the identity of this repository only', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    assert.deepEqual(await g.gitIdentity(s.root), { ok: true, name: null, email: null });
    assert.deepEqual(await g.gitSetIdentity(s.root, 'Writer', 'writer@example.com'), { ok: true });
    assert.deepEqual(await g.gitIdentity(s.root), { ok: true, name: 'Writer', email: 'writer@example.com' });
    // 写进的是仓库自己的配置，不是全局的
    const global = await readFile(join(s.home, '.gitconfig'), 'utf8').catch(() => '');
    assert.equal(/user\.name/.test(global), false);
    assert.equal((await s.git(['config', '--local', '--get', 'user.name'])).stdout.trim(), 'Writer');
    assert.match((await g.gitSetIdentity(s.root, 'Bad <name>', 'x@y')).error, /cannot be used/);
    assert.match((await g.gitSetIdentity(s.root, 'Ok', 'has space@x')).error, /cannot be used/);
    // 空字段让设置保持原样
    assert.deepEqual(await g.gitSetIdentity(s.root, '', ''), { ok: true });
    assert.equal((await g.gitIdentity(s.root)).name, 'Writer');
    // 一个已经信任的仓库：无事可做，不碰全局配置
    assert.deepEqual(await g.gitTrustRepo(s.root), { ok: true });
  });
});

describe('git confinement', () => {
  it('refuses every root and file argument outside the allowed roots with EACCES', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('in.typ', 'in');
    const outside = join(s.base, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'secret.typ'), 'secret');
    const secret = join(outside, 'secret.typ');

    await assert.rejects(g.gitStatus(outside), eacces);
    await assert.rejects(g.gitStatus(secret), eacces);
    await assert.rejects(g.gitLog(outside), eacces);
    await assert.rejects(g.gitShow(secret), eacces);
    await assert.rejects(g.gitShowAt(secret, 'HEAD'), eacces);
    await assert.rejects(g.gitStage(s.root, [secret]), eacces);
    await assert.rejects(g.gitUnstage(s.root, [secret]), eacces);
    await assert.rejects(g.gitDiscard(s.root, [secret]), eacces);
    await assert.rejects(g.gitFileAt(s.root, '../outside/secret.typ', 'HEAD'), eacces);
    await assert.rejects(g.gitFileLog(s.root, secret), eacces);
    await assert.rejects(g.gitInit(outside), eacces);
    await assert.rejects(g.gitCommit(outside, 'x'), eacces);
    await assert.rejects(g.gitBranches(outside), eacces);
    await assert.rejects(g.gitSwitch(outside, 'main'), eacces);
    await assert.rejects(g.gitKeepSide(outside, secret, 'mine'), eacces);
    // 外面的文件没有被碰成仓库，也没有被暂存进来
    assert.equal(await readFile(secret, 'utf8'), 'secret');
    assert.equal(existsSync(join(outside, '.git')), false);
    assert.deepEqual(
      (await g.gitStatus(s.root)).entries.map((e) => e.x),
      ['?']
    );

    // 没有允许根：一切都越界
    const fenced = s.engine([]);
    await assert.rejects(fenced.gitStatus(s.root), eacces);
  });

  it('resolves symlinks, so a link inside the workspace cannot reach outside it', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    const outside = join(s.base, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'secret.typ'), 'secret');
    await symlink(outside, join(s.root, 'escape'));
    await assert.rejects(g.gitStage(s.root, [join(s.root, 'escape', 'secret.typ')]), eacces);
    await assert.rejects(g.gitShow(join(s.root, 'escape', 'secret.typ')), eacces);
    // 指向工作区内部的链接照常可用
    await symlink(join(s.root, 'in.typ'), join(s.root, 'alias.typ'));
    await s.write('in.typ', 'in');
    assert.deepEqual(await g.gitStage(s.root, [join(s.root, 'alias.typ')]), { ok: true });
  });

  it('refuses option-like revisions, branch names, remote names and urls before git sees them', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('a.typ', 'a');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'one');
    const file = join(s.root, 'a.typ');

    for (const ref of ['--output=/tmp/pwn', '-n', 'HEAD --output=/tmp/pwn', '$(touch /tmp/pwn)', 'HEAD;id', '', null]) {
      assert.deepEqual(await g.gitShowAt(file, ref), { ok: false, hasHead: false, error: 'Invalid revision' }, String(ref));
      assert.deepEqual(await g.gitChangesSince(s.root, ref), { ok: false, error: 'Invalid revision' }, String(ref));
    }
    assert.equal(existsSync('/tmp/pwn'), false);

    for (const name of ['-c.core.pager=evil', '--orphan', 'a b', 'a..b', '', null]) {
      const r = await g.gitSwitch(s.root, name);
      assert.equal(r.ok, false, String(name));
      assert.match(r.error, /Invalid branch name/);
    }
    // 分号在 git 的分支名里是合法的：名字校验放行，`--` 让它只能是个不存在的分支
    assert.deepEqual(await g.gitSwitch(s.root, 'a;id'), { ok: false, failure: 'missing' });
    assert.equal((await g.gitStatus(s.root)).branch, 'main');

    for (const name of ['--mirror', 'a b', 'a;id', 'x..y', '']) {
      assert.match((await g.gitAddRemote(s.root, name, '/tmp/x')).error, /cannot be the name of a remote/);
    }
    for (const url of ['--upload-pack=evil', 'ext::sh -c touch /tmp/pwn', 'fd::3', '-x', 'a b']) {
      assert.match((await g.gitAddRemote(s.root, 'origin', url)).error, /not the address/);
    }
    assert.equal(existsSync('/tmp/pwn'), false);
    assert.equal((await g.gitRemotes(s.root)).remotes.length, 0);
    assert.deepEqual(await g.gitPublish(s.root, 'origin'), { ok: false, failure: 'other', error: '"origin" is not a remote of this repository', remote: 'origin' });
  });

  it('validates its inputs up front', () => {
    for (const ok of ['main', 'draft/v2', 'release-1.0', 'a']) assert.equal(isBranchName(ok), true, ok);
    for (const bad of ['-x', '/x', 'x/', 'x.', 'x.lock', 'HEAD', '@', 'a b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a..b', 'a@{1}', 'a//b', '.x']) {
      assert.equal(isBranchName(bad), false, bad);
    }
    for (const ok of ['https://github.com/a/b.git', 'git@github.com:a/b.git', '/local/repo', 'file:///tmp/r.git']) assert.equal(isRemoteUrl(ok), true, ok);
    for (const bad of ['-x', 'ext::sh', 'fd::1', 'a b', '', 'x\ny', 'x'.repeat(2049)]) assert.equal(isRemoteUrl(bad), false, JSON.stringify(bad).slice(0, 20));
    for (const ok of ['thesis', 'my-repo_v2', '论文']) assert.equal(isFolderName(ok), true, ok);
    for (const bad of ['', '.', '..', ' x', 'x ', 'a/b', 'a\\b', 'a:b', 'a?b', 'a*b', 'a"b', 'a<b', 'a|b', 'x\u0001y']) assert.equal(isFolderName(bad), false, JSON.stringify(bad));
    for (const [line, want] of [
      ['remote: Counting objects:  40% (2/5)', { stage: 'counting', percent: 40 }],
      ['Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s', { stage: 'receiving', percent: 45 }],
      ['Resolving deltas: 100% (10/10), done.', { stage: 'resolving', percent: 100 }],
      ['Updating files:  10% (1/10)', { stage: 'updating', percent: 10 }]
    ]) {
      assert.deepEqual(parseCloneProgress(line), want, line);
    }
    for (const line of ["Cloning into 'x'...", 'remote: Enumerating objects: 5, done.', '', null]) assert.equal(parseCloneProgress(line), null, String(line));
    assert.equal(classifyCloneError('repository not found'), 'not-found');
    assert.equal(classifyCloneError('remote: HTTP Basic: Access denied'), 'auth');
    assert.equal(classifyCloneError("fatal: unable to access 'https://x/': Could not resolve host: x"), 'network');
    assert.equal(classifyCloneError('Permission to a/b.git denied to u.'), 'not-found');
    assert.equal(classifyCloneError('something odd'), 'other');
    for (const [msg, kind] of [
      ['remote: error: GH009: Secret detected', 'secret'],
      ['remote: error: GH006: Protected branch update failed', 'protected'],
      ['remote: Permission to org/repo.git denied to user.', 'forbidden'],
      ['fatal: Authentication failed for https://x/', 'auth'],
      ['! [rejected] main -> main (fetch first)', 'rejected'],
      ["fatal: unable to access 'https://x/': Could not resolve host: x", 'network'],
      ['whatever', 'other']
    ]) {
      assert.equal(classifyPushError(msg), kind, msg);
    }
    assert.deepEqual(parseBlockingFiles('error: Your local changes would be overwritten by merge:\n\tfig[1].typ\n\t论文.typ\nPlease commit your changes'), ['fig[1].typ', '论文.typ']);
    assert.deepEqual(parseGitLog('\0a1\u001fa1\u001fAn\u001f2020\u001f\u001fsubject\u001ebody').map((e) => [e.hash, e.subject, e.body, e.parentCount]), [['a1', 'subject', 'body', 0]]);
    // porcelain v2 -z：记录之间是 NUL（写成 \x00，免得 \0 后面紧跟数字被当成八进制）
    assert.deepEqual(
      parseStatusV2('# branch.oid abc\x00# branch.head main\x00# branch.upstream origin/main\x00# branch.ab +1 -2\x001 .M N... 100644 100644 100644 h h main.typ\x00? new.typ\x00'),
      {
        branch: 'main',
        detached: false,
        head: 'abc',
        upstream: 'origin/main',
        ab: [1, 2],
        files: [
          { path: 'main.typ', x: ' ', y: 'M' },
          { path: 'new.typ', x: '?', y: '?' }
        ]
      }
    );
  });
});

describe('git remotes, push and clone', () => {
  async function withRemote(prefix) {
    const s = await sandbox(prefix);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.write('a.typ', 'v1');
    await g.gitStage(s.root, []);
    await g.gitCommit(s.root, 'one');
    const bare = join(s.base, 'origin.git');
    await s.git(['init', '-q', '--bare', '-b', 'main', bare], s.base);
    // 远端上已经有这一个版本：克隆得到的是有内容的仓库，publish / push 也以它为起点
    await s.git(['push', '-q', bare, 'HEAD:refs/heads/main']);
    return { ...s, g, bare };
  }

  it('pushes to the tracked upstream with an explicit refspec and classifies a rejection', async (t) => {
    const { g, root, bare, git, dispose, base, write } = await withRemote('typwriter-push-');
    t.after(dispose);
    assert.deepEqual(await g.gitPush(root), { ok: false, failure: 'no-upstream' });
    assert.deepEqual(await g.gitAddRemote(root, 'origin', bare), { ok: true });
    assert.deepEqual(await g.gitRemotes(root), { ok: true, remotes: [{ name: 'origin', url: bare }], atTopLevel: true });
    assert.deepEqual(await g.gitPublish(root, 'origin'), { ok: true, remote: 'origin' });
    assert.deepEqual(await g.gitPush(root), { ok: true, remote: 'origin' });
    const tracked = await g.gitStatus(root);
    assert.equal(tracked.tracking, 'origin/main');
    assert.equal(tracked.ahead, 0);

    // 远端往前走了：这里的 push 被拒绝，什么都不改
    const other = join(base, 'other');
    await git(['clone', '-q', bare, other], base);
    await writeFile(join(other, 'b.typ'), 'theirs');
    await git(['add', '-A'], other);
    await git(['commit', '-qm', 'theirs'], other);
    await git(['push', '-q', 'origin', 'HEAD'], other);
    await write('a.typ', 'v2');
    await g.gitStage(root, []);
    await g.gitCommit(root, 'two');
    const rejected = await g.gitPush(root);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.failure, 'rejected');
    assert.equal(rejected.remote, 'origin');
    assert.match(rejected.error, /fetch first|rejected|non-fast-forward/);
    // sync 拉进远端的提交（两边改的是不同的文件，没有冲突），再把它送出去：
    // 送出去的是本地的那个版本加上合并产生的那一个
    const fetched = await g.gitFetch(root);
    assert.deepEqual([fetched.ok, fetched.remote, fetched.ahead, fetched.behind], [true, 'origin', 1, 1]);
    const synced = await g.gitSync(root, '');
    assert.deepEqual(synced, { ok: true, remote: 'origin', pulled: 1, pushed: 2 });
    assert.equal(existsSync(join(root, 'b.typ')), true);
    assert.equal((await g.gitStatus(root)).behind, 0);
  });

  it('pushes nowhere when there is no branch to publish', async (t) => {
    const s = await sandbox('typwriter-git-');
    t.after(s.dispose);
    const g = s.engine();
    await g.gitInit(s.root);
    await s.git(['commit', '-q', '--allow-empty', '-m', 'x']);
    await s.git(['switch', '--detach'], s.root);
    assert.deepEqual(await g.gitPush(s.root), { ok: false, failure: 'no-upstream' });
  });

  it('clones into an allowed parent, reports progress, and refuses what it should', async (t) => {
    const { base, bare, dispose, env } = await withRemote('typwriter-clone-');
    t.after(dispose);
    const parent = join(base, 'parent');
    await mkdir(parent);
    const g = createGitEngine({ allowedRoots: [parent], env });
    // file:// 走真正的传输：本地路径的克隆用硬链接，不报进度
    const url = pathToFileURL(bare).href;
    const progress = [];
    const result = await g.gitClone(url, parent, 'thesis', {}, (p) => progress.push(p));
    assert.deepEqual(result, { ok: true, path: join(parent, 'thesis') });
    assert.equal(await readFile(join(parent, 'thesis', 'a.typ'), 'utf8'), 'v1');
    assert.ok(progress.length >= 2, 'progress was reported');
    for (const p of progress) {
      assert.ok(['counting', 'compressing', 'receiving', 'resolving', 'updating'].includes(p.stage), JSON.stringify(p));
      assert.ok(Number.isInteger(p.percent) && p.percent >= 0 && p.percent <= 100, JSON.stringify(p));
    }
    assert.ok(progress.some((p) => p.stage === 'receiving'));
    // 同一阶段同一百分比只报一次
    assert.equal(new Set(progress.map((p) => `${p.stage}:${p.percent}`)).size, progress.length);

    assert.deepEqual(await g.gitClone(url, parent, 'thesis', {}), { ok: false, failure: 'exists', path: join(parent, 'thesis') });
    for (const name of ['../x', '.', 'a/b', 'a:b']) assert.deepEqual(await g.gitClone(url, parent, name, {}), { ok: false, failure: 'invalid' }, name);
    assert.deepEqual(await g.gitClone('ext::sh -c touch /tmp/pwn', parent, 'y', {}), { ok: false, failure: 'invalid' });
    assert.deepEqual(await g.gitClone(url, join(parent, 'not-there'), 'y', {}), { ok: false, failure: 'invalid' });
    const outside = join(base, 'outside');
    await mkdir(outside);
    await assert.rejects(g.gitClone(url, outside, 'y', {}), eacces);
    assert.equal(existsSync(join(outside, 'y')), false);
    assert.equal(existsSync('/tmp/pwn'), false);
    // 什么都没有的地址：不是 auth 也不是 network
    const missing = await g.gitClone(pathToFileURL(join(base, 'nope.git')).href, parent, 'missing', {});
    assert.equal(missing.ok, false);
    assert.equal(missing.failure, 'not-found');
    assert.equal(g.gitCancelClone(), true);
    // 浅克隆只要最新版本
    const shallow = await g.gitClone(url, parent, 'shallow', { shallow: true });
    assert.equal(shallow.ok, true);
    assert.equal((await exec('git', ['rev-list', '--count', 'HEAD'], { cwd: shallow.path, env: { ...process.env, ...env } })).stdout.trim(), '1');
  });

  it('cancels a running clone and git removes what it had downloaded', async (t) => {
    const s = await sandbox('typwriter-cancel-');
    t.after(s.dispose);
    const g = s.engine();
    const { root, git } = s;
    await g.gitInit(root);
    // 足够大，克隆要跑一会儿
    await mkdir(join(root, 'd'));
    const body = 'x'.repeat(20_000);
    for (let i = 0; i < 600; i++) await writeFile(join(root, 'd', `f${i}.typ`), `${body}${i}`);
    await git(['add', '-A']);
    await git(['commit', '-qm', 'big']);
    const bare = join(s.base, 'big.git');
    await git(['init', '-q', '--bare', '-b', 'main', bare], s.base);
    await git(['push', '-q', bare, 'HEAD:refs/heads/main']);
    const parent = join(s.base, 'parent');
    await mkdir(parent);
    const cloner = createGitEngine({ allowedRoots: [parent], env: s.env });
    let seen = 0;
    const result = await cloner.gitClone(pathToFileURL(bare).href, parent, 'cloned', {}, () => {
      // 第一个进度事件就停：此刻还在接收，远没到签出
      if (++seen === 1) cloner.gitCancelClone();
    });
    assert.ok(seen >= 1, 'progress was reported before the stop');
    assert.deepEqual(result, { ok: false, failure: 'cancelled' });
    assert.deepEqual(await readdir(parent), []);
    // 已经中止的信号：同样算取消，什么都不写
    assert.deepEqual(await cloner.gitClone(pathToFileURL(bare).href, parent, 'z', {}, null, AbortSignal.abort()), { ok: false, failure: 'cancelled' });
    assert.deepEqual(await readdir(parent), []);
  });
});

describe('RPC wiring', () => {
  it('routes every git:* and history:* channel to the engine and the history store', async (t) => {
    const s = await sandbox('typwriter-rpc-');
    t.after(s.dispose);
    const historyDir = join(s.base, 'data', 'history');
    const emitted = [];
    const dispatch = createDispatch({ historyDir, emit: (channel, payload) => emitted.push([channel, payload]), getAllowedRoots: () => [s.root] });
    t.after(() => dispatch.dispose());
    for (const channel of Object.keys(GIT_CHANNELS)) assert.equal(typeof dispatch.handlers[channel], 'function', channel);
    for (const channel of ['add', 'list', 'read', 'remove', 'rename', 'removeAll', 'move', 'usage', 'all']) {
      assert.equal(typeof dispatch.handlers[`history:${channel}`], 'function', channel);
    }
    const call = (fn, ...args) => dispatch.call(fn, args);

    assert.deepEqual(await call('git:init', s.root), { ok: true });
    await s.write('a.typ', 'hello');
    assert.deepEqual(await call('git:stage', s.root, [join(s.root, 'a.typ')]), { ok: true });
    assert.deepEqual(await call('git:commit', s.root, 'via rpc'), { ok: true });
    assert.equal((await call('git:log', s.root)).entries[0].subject, 'via rpc');
    assert.equal((await call('git:show', join(s.root, 'a.typ'))).content, 'hello');
    assert.equal((await call('git:fileLog', s.root, join(s.root, 'a.typ'), 10)).entries.length, 1);
    assert.equal((await call('git:branches', s.root)).current, 'main');
    assert.equal((await call('git:switch', s.root, 'main')).branch, 'main');
    assert.equal((await call('git:push', s.root)).failure, 'no-upstream');
    assert.equal((await call('git:identity', s.root)).ok, true);
    assert.equal((await call('git:recheck')).ok, true);
    // 越界：call() 以 EACCES 拒绝（宿主把它变成 { ok: false, error }）
    await assert.rejects(call('git:status', '/'), eacces);
    await assert.rejects(call('git:show', '/etc/hosts'), eacces);

    const file = join(s.root, 'a.typ');
    const added = await call('history:add', file, 'saved text');
    assert.equal(typeof added.id, 'string');
    assert.equal((await call('history:list', file)).length, 1);
    assert.equal(await call('history:read', file, added.id), 'saved text');
    assert.deepEqual(await call('history:rename', file, added.id, 'named copy'), true);
    assert.equal((await call('history:list', file))[0].source, 'named copy');
    assert.deepEqual(await call('history:all', s.root), [{ resource: file, count: 1, newest: added.timestamp, exists: true }]);
    assert.ok((await call('history:usage')) > 0);
    assert.deepEqual(await call('history:move', file, join(s.root, 'b.typ')), [join(s.root, 'b.typ')]);
    assert.deepEqual(await call('history:list', file), []);
    assert.equal((await call('history:list', join(s.root, 'b.typ'))).length, 2);
    await assert.rejects(call('history:remove', file, 'x'.repeat(65)), /Not a string/);
    await assert.rejects(call('history:add', 'relative.typ', 'x'), /Not an absolute path/);
    await assert.rejects(call('history:read', file, 42), /Not a string/);
    assert.equal(await call('history:removeAll'), undefined);
    assert.equal(await call('history:usage'), 0);

    // 克隆的进度走同一条 SSE 总线；目标必须在允许根之内
    const bare = join(s.base, 'rpc.git');
    await s.git(['init', '-q', '--bare', '-b', 'main', bare], s.base);
    await s.git(['push', '-q', bare, 'HEAD:refs/heads/main']);
    const parent = join(s.root, 'clones');
    await mkdir(parent);
    const cloned = await call('git:clone', pathToFileURL(bare).href, parent, 'copy', {});
    assert.deepEqual(cloned, { ok: true, path: join(parent, 'copy') });
    const events = emitted.filter(([c]) => c === 'git:cloneProgress').map(([, p]) => p);
    assert.ok(events.length >= 1);
    for (const p of events) assert.ok(typeof p.stage === 'string' && Number.isInteger(p.percent), JSON.stringify(p));
    assert.equal(await call('git:cancelClone'), true);
    assert.deepEqual(await call('git:clone', pathToFileURL(bare).href, s.base, '..', {}), { ok: false, failure: 'invalid' });
  });

  it('uses the active workspace as the only allowed root when no others are given', async (t) => {
    const s = await sandbox('typwriter-rpc-');
    t.after(s.dispose);
    let active = s.root;
    const store = {
      state: null,
      async getActiveRoot() {
        return active;
      },
      async getSettings() {
        return {};
      }
    };
    const dispatch = createDispatch({ store, historyDir: join(s.base, 'history') });
    t.after(() => dispatch.dispose());
    await dispatch.call('git:init', [s.root]);
    assert.equal((await dispatch.call('git:status', [s.root])).ok, true);
    await assert.rejects(dispatch.call('git:status', [s.base]), eacces);
    const opened = join(s.base, 'opened');
    await mkdir(opened);
    active = opened;
    await dispatch.call('git:init', [opened]);
    assert.equal((await dispatch.call('git:status', [opened])).ok, true);
    await assert.rejects(dispatch.call('git:status', [s.root]), eacces);
  });

  it('keeps local history off when the setting says so, but still lets entries move', async (t) => {
    const s = await sandbox('typwriter-rpc-');
    t.after(s.dispose);
    let localHistory = false;
    const store = {
      state: null,
      async getActiveRoot() {
        return s.root;
      },
      async getSettings() {
        return { localHistory };
      }
    };
    const historyDir = join(s.base, 'history');
    const dispatch = createDispatch({ store, historyDir });
    t.after(() => dispatch.dispose());
    const file = join(s.root, 'a.typ');
    const other = join(s.root, 'b.typ');
    assert.equal(await dispatch.call('history:add', [file, 'x']), null);
    assert.deepEqual(await dispatch.call('history:list', [file]), []);
    localHistory = true;
    const entry = await dispatch.call('history:add', [file, 'kept']);
    assert.equal(typeof entry.id, 'string');
    localHistory = false;
    // 条目跟着走，只是不添加重命名的那一条
    assert.deepEqual(await dispatch.call('history:move', [file, other]), [other]);
    assert.equal(await dispatch.call('history:read', [other, entry.id]), 'kept');
    assert.deepEqual(
      (await dispatch.call('history:list', [other])).map((e) => e.source),
      [undefined]
    );
  });
});

describe('Local History', () => {
  // 本地正午起算：「每天最后一份」按本地日历日算，正午起 +0.2 天不会跨过午夜
  const T0 = new Date(2023, 10, 14, 12, 0, 0).getTime();
  const DAY = LOCAL_HISTORY_LIMITS.keepDailyMs / 30;
  const MINUTE = LOCAL_HISTORY_LIMITS.mergeWindowMs / 5;
  const at = (minutes) => T0 + minutes * MINUTE;

  async function store(prefix, limits = {}) {
    const base = await tempDir(prefix);
    const home = join(base, 'history');
    const paper = join(base, 'paper');
    await mkdir(paper, { recursive: true });
    return { base, home, paper, history: new LocalHistory(home, limits), dispose: () => rm(base, { recursive: true, force: true }) };
  }

  it('round-trips a save, deletes one entry, and restores an older copy', async (t) => {
    const { paper, home, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const file = join(paper, 'main.typ');
    assert.deepEqual(await history.list(file), []);
    assert.equal(await history.read(file, 'zzzz'), null);

    const first = await history.add(file, 'draft one', undefined, undefined, at(0));
    assert.match(first.id, /^[A-Za-z0-9]{4}\.typ$/);
    assert.equal(first.started, at(0));
    assert.equal('source' in first, false);
    assert.deepEqual(await history.list(file), [first]);
    assert.equal(await history.read(file, first.id), 'draft one');

    const second = await history.add(file, 'draft two', undefined, undefined, at(10));
    assert.notEqual(second.id, first.id);
    assert.deepEqual(
      (await history.list(file)).map((e) => e.id),
      [first.id, second.id]
    );
    // 恢复：把旧副本的内容写回去，由窗口交过来
    assert.equal(await history.read(file, first.id), 'draft one');
    const restored = await history.add(file, 'draft one', 'restored', undefined, at(11));
    assert.equal(restored.source, 'restored');
    assert.deepEqual(await contentsOf(history, file), ['draft one', 'draft two', 'draft one']);

    // 删除一条
    assert.equal(await history.remove(file, first.id), true);
    assert.equal(await history.remove(file, first.id), false);
    assert.equal(await history.read(file, first.id), null);
    assert.deepEqual(
      (await history.list(file)).map((e) => e.id),
      [second.id, restored.id]
    );
    assert.equal(await history.remove(join(paper, 'other.typ'), second.id), false);
    assert.equal(await history.usage(), 'draft two'.length + 'draft one'.length);
    await history.removeAll();
    assert.equal(await history.usage(), 0);
    assert.deepEqual(await history.list(file), []);
    assert.equal(existsSync(home), false);
  });

  it('gathers saves from the same source into one copy for five minutes, then starts a new one', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const file = join(paper, 'main.typ');
    const a = await history.add(file, '1', undefined, undefined, at(0));
    const b = await history.add(file, '2', undefined, undefined, at(4));
    assert.equal(b.id, a.id);
    // 窗口从第一次保存算起，正好 5 分钟时已经关上
    const d = await history.add(file, '4', undefined, undefined, at(5));
    assert.notEqual(d.id, a.id);
    assert.equal(d.started, at(5));
    assert.equal(await history.read(file, a.id), '2');
    assert.equal(await history.read(file, d.id), '4');
    // 时间戳是最后一次保存，started 是第一次
    const [x, y] = await history.list(file);
    assert.equal(x.timestamp, at(4));
    assert.equal(x.started, at(0));
    assert.equal(y.timestamp, at(5));

    // 内容没变：不再加，也不改上一条的时间
    const same = await history.add(file, '4', undefined, undefined, at(7));
    assert.equal(same.id, d.id);
    assert.equal((await history.list(file)).length, 2);
    assert.equal((await history.list(file))[1].timestamp, at(5));
    // 一份 Reload 前的副本不被随后的保存覆盖，也不参与聚集
    const kept = await history.add(file, '5', 'before-reload', undefined, at(13));
    const after = await history.add(file, '6', undefined, undefined, at(14));
    assert.notEqual(kept.id, after.id);
    assert.equal(await history.read(file, kept.id), '5');
    // 一分钟后的第二次 Reload 不会把第一次的文本写掉
    const again = await history.add(file, '7', 'before-reload', undefined, at(15));
    assert.notEqual(again.id, kept.id);
    assert.equal(await history.read(file, kept.id), '5');
    // 超过大小上限的文件什么都不存
    const big = join(paper, 'big.bib');
    assert.equal(await history.add(big, 'x'.repeat(LOCAL_HISTORY_LIMITS.maxFileSize + 1)), null);
    assert.deepEqual(await history.list(big), []);
  });

  it('renames an entry, which is its label', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const file = join(paper, 'main.typ');
    const a = await history.add(file, 'a', undefined, undefined, at(0));
    await history.add(file, 'b', undefined, undefined, at(10));
    assert.equal(await history.rename(file, a.id, '  final draft  '), true);
    assert.equal((await history.list(file))[0].source, 'final draft');
    assert.equal(await history.rename(file, a.id, '   '), false);
    assert.equal(await history.rename(file, 'zzzz', 'x'), false);
    assert.equal((await history.list(file))[0].source, 'final draft');
  });

  it('lists every file under a folder, newest first, whether or not it is still there', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const a = join(paper, 'a.typ');
    const b = join(paper, 'sub', 'b.tex');
    const outside = join(paper, '..', 'elsewhere.typ');
    await history.add(b, 'b', undefined, undefined, at(0));
    await history.add(a, 'a', undefined, undefined, at(10));
    await history.add(outside, 'no', undefined, undefined, at(20));
    assert.deepEqual(
      (await history.all(paper)).map((f) => [f.resource, f.count, f.newest]),
      [
        [a, 1, at(10)],
        [b, 1, at(0)]
      ]
    );
    assert.deepEqual(await history.all(join(paper, 'sub')), [{ resource: b, count: 1, newest: at(0) }]);
    assert.deepEqual(await history.all(join(paper, 'nothing')), []);
    // 还没有历史的目录
    assert.deepEqual(await new LocalHistory(join(paper, '..', 'none')).all(paper), []);
  });

  it('carries entries along on a rename or move and says where they came from', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const file = join(paper, 'old.typ');
    const a = await history.add(file, 'v1', undefined, undefined, at(0));
    const b = await history.add(file, 'v2', undefined, undefined, at(10));
    // 同一文件夹里改名：renamed，多一条说明从哪来
    const renamed = join(paper, 'new.typ');
    assert.deepEqual(await history.move(file, renamed), [renamed]);
    assert.deepEqual(await history.list(file), []);
    const moved = await history.list(renamed);
    assert.deepEqual(
      moved.map((e) => e.id).slice(0, 2),
      [a.id, b.id]
    );
    assert.equal(moved.length, 3);
    assert.equal(moved.at(-1).source, 'renamed');
    assert.equal(moved.at(-1).sourceDescription, file);
    // 新加的那条是文件最新副本的内容，窗口随后用磁盘上的内容替换它
    assert.equal(await history.read(renamed, moved.at(-1).id), 'v2');
    // 旧名字下已经没有条目；按文件夹列，列得出新名字
    assert.deepEqual(await history.all(paper), [{ resource: renamed, count: 3, newest: moved.at(-1).timestamp }]);

    // 文件夹整体移动：moved，里面的条目跟着走
    const folder = join(paper, 'chapter');
    const deep = join(folder, 'c.typ');
    await history.add(deep, 'deep', undefined, undefined, at(20));
    const to = join(paper, 'part');
    assert.deepEqual(await history.move(folder, to), [join(to, 'c.typ')]);
    assert.deepEqual(await history.list(deep), []);
    const carried = await history.list(join(to, 'c.typ'));
    assert.equal(carried.length, 2);
    assert.equal(carried.at(-1).source, 'moved');
    assert.equal(carried.at(-1).sourceDescription, deep);
    // 没有历史的东西：没有什么可搬
    assert.deepEqual(await history.move(join(paper, 'missing'), join(paper, 'still-missing')), []);
    // 关掉保留时只带走条目，不添加
    const off = new LocalHistory(history.home);
    const again = join(paper, 'again.typ');
    await off.add(again, 'x', undefined, undefined, at(30));
    const movedOff = join(paper, 'moved-off.typ');
    assert.deepEqual(await off.move(again, movedOff, false), [movedOff]);
    assert.equal((await off.list(movedOff)).length, 1);
  });

  it('rebuilds the listing from the copies when entries.json is lost', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const file = join(paper, 'main.typ');
    const a = await history.add(file, 'a', undefined, undefined, at(0));
    await history.add(file, 'b', undefined, undefined, at(10));
    const folder = join(history.home, (await readdir(history.home))[0]);
    await writeFile(join(folder, 'entries.json'), '{"version":1,"resource":"broken');
    const rebuilt = await history.list(file);
    assert.equal(rebuilt.length, 2);
    assert.equal(rebuilt[0].started, undefined, 'times come from the copies alone');
    assert.equal(await history.read(file, a.id), 'a');
    // 没有清单的副本不属于任何 all() 叫得出名字的文件
    assert.deepEqual(await history.all(paper), []);
    // 下一次保存把重建的清单写回去，文件又找得到了（重建的条目按副本的 mtime 计时，
    // 所以这次保存要给一个比现在更晚的时间，才不会被并进最后一份）
    await history.add(file, 'c', undefined, undefined, Date.now() + 10 * MINUTE);
    assert.deepEqual(
      (await history.all(paper)).map((f) => [f.resource, f.count]),
      [[file, 3]]
    );
    // 一个 load() 认不出的文件名被忽略（否则这里会是 4）
    await writeFile(join(folder, 'not a copy.txt'), 'junk');
    assert.equal((await history.list(file)).length, 3);
  });

  it('thins by age: everything for 7 days, the last of each day until 30, and always the newest', async (t) => {
    const { history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const model = { entries: [] };
    let n = 0;
    const push = (days, extra = {}) => model.entries.push({ id: String(n++).padStart(4, '0'), timestamp: T0 + days * DAY, ...extra });
    push(0);
    push(0.1);
    push(0.2); // 46 天前：太旧
    push(10);
    push(10.3); // 36 天前：太旧
    push(20.1);
    push(20.2); // 第 20 天：只留最后一份
    push(31); // 15 天前：那天的最后一份
    push(40, { source: 'named by author' }); // 作者命名的留下
    push(44);
    push(44.2); // 最近 7 天：全留
    push(45, { source: 'before-restore' }); // 最新的一份
    const dropped = history.thin(model, T0 + 46 * DAY);
    assert.deepEqual(dropped, ['0000', '0001', '0002', '0003', '0004', '0005']);
    assert.deepEqual(
      model.entries.map((e) => e.id),
      ['0006', '0007', '0008', '0009', '0010', '0011']
    );
    // 最新的一份永远留着，哪怕它比 30 天还旧
    const old = { entries: [{ id: 'aaaa', timestamp: T0 }] };
    assert.deepEqual(history.thin(old, T0 + 400 * DAY), []);
    assert.equal(old.entries.length, 1);
    // 条目数上限：最新的与命名的留下，其余从最旧的丢
    const many = { entries: Array.from({ length: 8 }, (_, i) => ({ id: String(i).padStart(4, '0'), timestamp: T0 + i, ...(i === 2 ? { source: 'keep me' } : {}) })) };
    const small = new LocalHistory(history.home, { maxEntries: 3 });
    assert.deepEqual(small.thin(many, T0), ['0000', '0001', '0003', '0004', '0005']);
    assert.deepEqual(
      many.entries.map((e) => e.id),
      ['0002', '0006', '0007']
    );
  });

  it('prunes by age and keeps the whole history under the size cap', async (t) => {
    const { paper, history, dispose } = await store('typwriter-history-');
    t.after(dispose);
    const a = join(paper, 'a.typ');
    const b = join(paper, 'b.typ');
    const now = T0 + 40 * DAY;
    // a：两份旧的、一份作者命名的、一份最新的；b：两份最近的
    await history.add(a, 'a-very-old', undefined, undefined, T0);
    await history.add(a, 'a-old', undefined, undefined, T0 + DAY);
    await history.add(a, 'a-named', 'keeper', undefined, T0 + 2 * DAY);
    await history.add(a, 'a-fresh', undefined, undefined, T0 + 3 * DAY);
    await history.add(b, 'b-old', undefined, undefined, T0 + 35 * DAY);
    await history.add(b, 'b-new', undefined, undefined, T0 + 36 * DAY);
    assert.deepEqual(await contentsOf(history, a), ['a-very-old', 'a-old', 'a-named', 'a-fresh']);

    await history.prune(now);
    // 太旧的丢了；作者命名的留下；最新的一份永远留着，哪怕它也超过 30 天
    assert.deepEqual(await contentsOf(history, a), ['a-named', 'a-fresh']);
    assert.deepEqual(await contentsOf(history, b), ['b-old', 'b-new']);
    assert.equal(await history.usage(), 7 + 7 + 5 + 5);

    // 总量上限：跨文件删最旧的，每个文件的最新一份最后才删，命名的根本不删
    const capped = new LocalHistory(history.home, { maxTotalBytes: 13 });
    await capped.prune(now);
    assert.deepEqual(await contentsOf(capped, a), ['a-named']);
    assert.deepEqual(await contentsOf(capped, b), ['b-new']);
    assert.equal(await capped.usage(), 12);
  });
});
