import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createLibraryChannels } from '../src/host/git/library.js';
import { coreChannels } from '../src/host/git/core-channels.js';

function tempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), 'tw-git-'));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
	return dir;
}

function git(cwd, args) {
	return execFileSync('git', ['-C', cwd, ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
	});
}

function configIdentity(repo) {
	git(repo, ['config', 'user.name', 'Test']);
	git(repo, ['config', 'user.email', 'test@example.com']);
	git(repo, ['config', 'commit.gpgsign', 'false']);
	git(repo, ['config', 'core.autocrlf', 'false']);
}

function makeBare(root, name = 'remote.git') {
	const bare = join(root, name);
	git(root, ['init', '--bare', '-b', 'main', bare]);
	git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
	return bare;
}

function commitAll(repo, message) {
	git(repo, ['add', '-A']);
	git(repo, ['commit', '-m', message]);
}

test('gitlib:bind：github/gitee 平台识别与新建自定义分支', async (t) => {
	const base = tempDir(t);
	const home = join(base, 'home');
	const ghDir = join(base, 'gh-repo');
	const gtDir = join(base, 'gt-repo');
	mkdirSync(ghDir, { recursive: true });
	mkdirSync(gtDir, { recursive: true });
	const { channels } = makeChannels(home);

	const gh = await channels['gitlib:bind']({ root: ghDir, url: 'https://github.com/user/paper.git', branch: 'draft-v1' });
	assert.equal(gh.ok, true, gh.error);
	assert.equal(gh.binding.platform, 'github');
	assert.equal(gh.binding.host, 'github.com');
	assert.equal(gh.binding.branch, 'draft-v1');
	assert.equal(git(ghDir, ['branch', '--show-current']).trim(), 'draft-v1');

	const gt = await channels['gitlib:bind']({ root: gtDir, url: 'git@gitee.com:user/paper.git' });
	assert.equal(gt.ok, true, gt.error);
	assert.equal(gt.binding.platform, 'gitee');
	assert.equal(gt.binding.host, 'gitee.com');
	assert.equal(gt.binding.branch, git(gtDir, ['branch', '--show-current']).trim());
});

function makeChannels(home, overrides = {}) {
	const events = [];
	const channels = createLibraryChannels({
		home,
		getSettings: async () => ({ githubClientId: 'test-oauth-client-id' }),
		getActiveRoot: async () => null,
		emit: (channel, payload) => events.push({ channel, payload }),
		...overrides
	});
	return { channels, events };
}

test('gitlib:bind：初始化非 git 目录、origin 设置、.gitignore 只建一次、参数校验', async (t) => {
	const base = tempDir(t);
	const home = join(base, 'host-home');
	const bare = makeBare(base);
	const a = join(base, 'paper-a');
	mkdirSync(a, { recursive: true });
	writeFileSync(join(a, 'main.typ'), '= 标题\n');
	writeFileSync(join(a, 'paper.pdf'), 'fake pdf bytes');
	writeFileSync(join(a, 'main.synctex.gz'), 'sync');

	const { channels, events } = makeChannels(home, { getActiveRoot: async () => a });
	const before = await channels['gitlib:overview'](null);
	assert.equal(before.ok, true);
	assert.equal(before.root, resolve(a));
	assert.equal(before.binding, null);
	assert.equal(before.repo.isRepo, false);
	assert.equal(before.oauth.clientIdConfigured, true);
	assert.ok('github' in before.account && 'gitee' in before.account);

	const bound = await channels['gitlib:bind']({ url: bare, branch: 'main' });
	assert.equal(bound.ok, true, bound.error);
	assert.equal(bound.binding.url, bare);
	assert.equal(bound.binding.branch, 'main');
	assert.equal(bound.binding.platform, 'other');
	assert.equal(bound.binding.root, resolve(a));
	assert.equal(bound.binding.lastSyncAt, null);
	assert.ok(existsSync(join(a, '.git')));
	const ignore = readFileSync(join(a, '.gitignore'), 'utf8');
	for (const pat of ['*.pdf', '*.aux', '*.log', '*.out', '*.toc', '*.synctex.gz', '.DS_Store']) {
		assert.ok(ignore.includes(pat), `.gitignore missing ${pat}`);
	}

	configIdentity(a);
	const st = await coreChannels['git:status'](a);
	const dirtyPaths = st.entries.map((e) => e.path);
	assert.ok(!dirtyPaths.includes(join(a, 'paper.pdf')), 'paper.pdf should be ignored');
	assert.ok(!dirtyPaths.includes(join(a, 'main.synctex.gz')), 'synctex.gz should be ignored');

	const ov = await channels['gitlib:overview'](null);
	assert.equal(ov.repo.isRepo, true);
	assert.equal(ov.repo.branch, 'main');
	assert.ok(ov.repo.remotes.some((r) => r.name === 'origin' && r.url === bare));
	assert.equal(ov.binding.branch, 'main');
	assert.ok(events.some((e) => e.channel === 'git:repoChanged'));

	// 已有 .gitignore 不覆盖；已有 origin 用 set-url 更新
	writeFileSync(join(a, '.gitignore'), 'custom-only\n');
	const bare2 = makeBare(base, 'remote2.git');
	const rebound = await channels['gitlib:bind']({ root: a, url: bare2 });
	assert.equal(rebound.ok, true, rebound.error);
	assert.equal(readFileSync(join(a, '.gitignore'), 'utf8'), 'custom-only\n');
	assert.equal(git(a, ['remote', 'get-url', 'origin']).trim(), bare2);

	// 校验失败都不 throw，也不误 init
	const nonGit = join(base, 'no-init');
	mkdirSync(nonGit, { recursive: true });
	assert.equal((await channels['gitlib:bind']({ url: '-oProxyCommand=evil' })).ok, false);
	assert.equal((await channels['gitlib:bind']({ url: '' })).ok, false);
	assert.equal((await channels['gitlib:bind']({ url: 'https://github.com/a/b.git\n', root: join(base, 'missing-dir') })).ok, false);
	assert.equal((await channels['gitlib:bind']({ root: nonGit, url: bare, init: false })).ok, false);
	assert.ok(!existsSync(join(nonGit, '.git')));
});

test('gitlib:unbind：绑定跨实例持久化、解绑保留 .git/文件/origin、getActiveRoot 回退', async (t) => {
	const base = tempDir(t);
	const home = join(base, 'home');
	const bare = makeBare(base);
	const repoDir = join(base, 'lib');
	mkdirSync(repoDir, { recursive: true });
	const { channels } = makeChannels(home, { getActiveRoot: async () => repoDir });

	const b = await channels['gitlib:bind']({ url: bare });
	assert.equal(b.ok, true, b.error);
	assert.ok(b.binding.branch);
	configIdentity(repoDir);
	writeFileSync(join(repoDir, 'paper.typ'), '= Paper\n');
	commitAll(repoDir, 'first');

	// 新实例重读 libraries.json 仍能读到绑定
	const second = makeChannels(home, { getActiveRoot: async () => repoDir }).channels;
	const ov2 = await second['gitlib:overview'](null);
	assert.equal(ov2.binding?.url, bare);
	assert.equal(ov2.binding?.branch, b.binding.branch);

	// 显式传 root 优先于 getActiveRoot
	const other = join(base, 'other-paper');
	mkdirSync(other, { recursive: true });
	const ovOther = await second['gitlib:overview'](other);
	assert.equal(ovOther.root, resolve(other));
	assert.equal(ovOther.binding, null);

	// 不存在的绑定路径解绑也返回 ok:true
	assert.deepEqual(await second['gitlib:unbind'](join(base, 'never-bound')), { ok: true });

	const un = await second['gitlib:unbind'](null);
	assert.deepEqual(un, { ok: true });

	const third = makeChannels(home, { getActiveRoot: async () => repoDir }).channels;
	const ov3 = await third['gitlib:overview'](null);
	assert.equal(ov3.binding, null);
	assert.equal(ov3.repo.isRepo, true);
	assert.ok(ov3.repo.remotes.some((r) => r.name === 'origin' && r.url === bare));
	assert.ok(existsSync(join(repoDir, '.git')));
	assert.ok(existsSync(join(repoDir, 'paper.typ')));
	assert.ok(existsSync(bare));

	const noRoot = makeChannels(home, { getActiveRoot: async () => null }).channels;
	const ovNone = await noRoot['gitlib:overview'](null);
	assert.equal(ovNone.ok, true);
	assert.equal(ovNone.root, null);
	assert.equal(ovNone.binding, null);
	assert.equal(ovNone.repo.isRepo, false);
});

test('gitlib:sync：bare 远端 + A/B 两机 push/pull/sync/commitAndSync、ahead/behind 与冲突处理', async (t) => {
	const base = tempDir(t);
	const bare = makeBare(base);
	const homeA = join(base, 'home-a');
	const homeB = join(base, 'home-b');

	const a = join(base, 'machine-a');
	mkdirSync(a, { recursive: true });
	const { channels: chA } = makeChannels(homeA, { getActiveRoot: async () => a });

	await t.test('A 绑定 + 推送建立 upstream', async () => {
		const b = await chA['gitlib:bind']({ root: a, url: bare, branch: 'main' });
		assert.equal(b.ok, true, b.error);
		configIdentity(a);
		writeFileSync(join(a, 'main.typ'), '= 标题\nline1\nline2\nline3\n');
		commitAll(a, 'A initial');
		const p = await chA['gitlib:sync']({ mode: 'push' });
		assert.equal(p.ok, true, p.error);
		assert.equal(p.ahead, 0);
		const ov = await chA['gitlib:overview'](a);
		assert.ok(ov.binding.lastSyncAt, 'lastSyncAt updated after push');
		assert.equal(ov.repo.upstream, 'origin/main');
		assert.equal(ov.repo.ahead, 0);
		assert.equal(ov.repo.behind, 0);
	});

	const bDir = join(base, 'machine-b');
	git(base, ['clone', bare, bDir]);
	configIdentity(bDir);
	const { channels: chB } = makeChannels(homeB, { getActiveRoot: async () => bDir });
	const bBind = await chB['gitlib:bind']({ url: bare, branch: 'main', init: false });
	assert.equal(bBind.ok, true, bBind.error);

	await t.test('本地 fetch 后 overview 的 ahead/behind 立即反映本地 refs，pull 后对齐', async () => {
		writeFileSync(join(bDir, 'from-b.typ'), 'from B\n');
		commitAll(bDir, 'B adds from-b');
		git(bDir, ['push', 'origin', 'main']);

		// A 只 fetch 不合并：overview 不应发起 fetch，但应立即读到 behind=1
		git(a, ['fetch', 'origin']);
		const ovA = await chA['gitlib:overview'](a);
		assert.equal(ovA.repo.behind, 1);
		assert.equal(ovA.repo.ahead, 0);
		assert.ok(!existsSync(join(a, 'from-b.typ')), 'overview 不应改动工作区文件');

		const pull = await chA['gitlib:sync']({ mode: 'pull' });
		assert.equal(pull.ok, true, pull.error);
		assert.equal(pull.behind, 0);
		assert.equal(readFileSync(join(a, 'from-b.typ'), 'utf8'), 'from B\n');

		// A 本地提交未推 → ahead=1；sync 推送后与远端齐平
		writeFileSync(join(a, 'from-a.typ'), 'from A\n');
		commitAll(a, 'A adds from-a');
		const ovAhead = await chA['gitlib:overview'](a);
		assert.equal(ovAhead.repo.ahead, 1);
		const syncA = await chA['gitlib:sync']({ mode: 'sync' });
		assert.equal(syncA.ok, true, syncA.error);
		const pullB = await chB['gitlib:sync']({ mode: 'pull' });
		assert.equal(pullB.ok, true, pullB.error);
		assert.equal(readFileSync(join(bDir, 'from-a.typ'), 'utf8'), 'from A\n');
	});

	await t.test('push 被拒绝时返回 failure/error，sync 合并后可推上去', async () => {
		writeFileSync(join(bDir, 'b2.typ'), 'b2\n');
		commitAll(bDir, 'B commit b2');
		git(bDir, ['push', 'origin', 'main']);

		writeFileSync(join(a, 'a2.typ'), 'a2\n');
		commitAll(a, 'A commit a2');
		git(a, ['fetch', 'origin']);
		const pushFail = await chA['gitlib:sync']({ mode: 'push' });
		assert.equal(pushFail.ok, false);
		assert.ok(typeof pushFail.error === 'string' && pushFail.error.length > 0);

		const syncOk = await chA['gitlib:sync']({ mode: 'sync' });
		assert.equal(syncOk.ok, true, syncOk.error);
		assert.equal(syncOk.ahead, 0);
		assert.equal(syncOk.behind, 0);
	});

	await t.test('commitAndSync 提交未暂存改动并推送；干净仓库空提交也照常同步', async () => {
		writeFileSync(join(a, 'main.typ'), readFileSync(join(a, 'main.typ'), 'utf8') + 'auto-saved line\n');
		const cs = await chA['gitlib:sync']({ mode: 'commitAndSync', message: 'Typwriter 提交并同步测试' });
		assert.equal(cs.ok, true, cs.error);
		assert.equal(git(a, ['log', '-1', '--format=%s']).trim(), 'Typwriter 提交并同步测试');

		const cleanCs = await chA['gitlib:sync']({ mode: 'commitAndSync' });
		assert.equal(cleanCs.ok, true, cleanCs.error);

		const pb = await chB['gitlib:sync']({ mode: 'pull' });
		assert.equal(pb.ok, true, pb.error);
		assert.ok(readFileSync(join(bDir, 'main.typ'), 'utf8').includes('auto-saved line'));
	});

	await t.test('pull 遇到本地未提交冲突改动时保护现场，merge 冲突返回 hasConflicts 且不崩溃', async () => {
		// 1) 未提交的本地改动挡路：pull 拒绝且文件内容原样保留
		writeFileSync(join(bDir, 'main.typ'), readFileSync(join(bDir, 'main.typ'), 'utf8').replace('line2', 'line2 from B'));
		commitAll(bDir, 'B edits line2');
		git(bDir, ['push', 'origin', 'main']);

		const dirtyLocal = readFileSync(join(a, 'main.typ'), 'utf8') + 'A uncommitted local work\n';
		writeFileSync(join(a, 'main.typ'), dirtyLocal);
		const dirtyPull = await chA['gitlib:sync']({ mode: 'pull' });
		assert.equal(dirtyPull.ok, false);
		assert.equal(dirtyPull.failure, 'dirty');
		assert.ok(dirtyPull.error.includes('提交'));
		assert.equal(readFileSync(join(a, 'main.typ'), 'utf8'), dirtyLocal, '未提交改动未被覆盖或丢弃');
		assert.equal(existsSync(join(a, '.git', 'MERGE_HEAD')), false);

		git(a, ['checkout', '--', 'main.typ']);
		const cleanPull = await chA['gitlib:sync']({ mode: 'pull' });
		assert.equal(cleanPull.ok, true, cleanPull.error);
		assert.ok(readFileSync(join(a, 'main.typ'), 'utf8').includes('line2 from B'));

		// 2) 同文件分叉冲突：pull 返回 hasConflicts，overview 也报告冲突
		writeFileSync(join(bDir, 'main.typ'), '= 标题\nB conflict side\nline3\nauto-saved line\n');
		commitAll(bDir, 'B conflict edit');
		git(bDir, ['push', 'origin', 'main']);

		writeFileSync(join(a, 'main.typ'), '= 标题\nA conflict side\nline3\nauto-saved line\n');
		commitAll(a, 'A conflict edit');
		const conflictPull = await chA['gitlib:sync']({ mode: 'pull' });
		assert.equal(conflictPull.ok, false);
		assert.equal(conflictPull.hasConflicts, true);
		assert.ok(typeof conflictPull.error === 'string' && conflictPull.error.length > 0);
		const ovConflict = await chA['gitlib:overview'](a);
		assert.equal(ovConflict.repo.hasConflicts, true);

		// 3) 解决冲突后 sync 推送合并结果，B pull 后两台机器完全对齐
		const resolved = '= 标题\nA+B resolved side\nline3\nauto-saved line\n';
		writeFileSync(join(a, 'main.typ'), resolved);
		assert.equal((await coreChannels['git:stage'](a, [])).ok, true);
		assert.equal((await coreChannels['git:commit'](a, 'Merge and resolve conflict')).ok, true);
		const ovResolved = await chA['gitlib:overview'](a);
		assert.equal(ovResolved.repo.hasConflicts, false);

		const syncResolved = await chA['gitlib:sync']({ mode: 'sync' });
		assert.equal(syncResolved.ok, true, syncResolved.error);
		const pullFinalB = await chB['gitlib:sync']({ mode: 'pull' });
		assert.equal(pullFinalB.ok, true, pullFinalB.error);
		assert.equal(readFileSync(join(bDir, 'main.typ'), 'utf8'), resolved);
		const ovAEnd = await chA['gitlib:overview'](a);
		const ovBEnd = await chB['gitlib:overview'](bDir);
		assert.equal(ovAEnd.repo.ahead, 0);
		assert.equal(ovAEnd.repo.behind, 0);
		assert.equal(ovBEnd.repo.ahead, 0);
		assert.equal(ovBEnd.repo.behind, 0);
	});

	await t.test('sync 模式冲突时透传 ok:false 与原因，且不抛异常', async () => {
		const fileA = join(a, 'main.typ');
		const fileB = join(bDir, 'main.typ');
		writeFileSync(fileA, 'final A side\n');
		commitAll(a, 'A final divergence');
		writeFileSync(fileB, 'final B side\n');
		commitAll(bDir, 'B final divergence');
		git(bDir, ['push', 'origin', 'main']);

		const r = await chA['gitlib:sync']({ mode: 'sync' });
		assert.equal(r.ok, false);
		assert.equal(r.failure, 'conflict');
		assert.ok(typeof r.error === 'string' && r.error.length > 0);
	});

	await t.test('非法 mode 与未绑定非 git 目录安全返回失败', async () => {
		assert.equal((await chA['gitlib:sync']({ root: a, mode: 'bogus' })).ok, false);
		const plain = join(base, 'plain-non-repo');
		mkdirSync(plain, { recursive: true });
		assert.equal((await chA['gitlib:sync']({ root: plain, mode: 'sync' })).ok, false);
		const noRootCh = makeChannels(homeA, { getActiveRoot: async () => null }).channels;
		assert.equal((await noRootCh['gitlib:sync']({})).ok, false);
	});
});
