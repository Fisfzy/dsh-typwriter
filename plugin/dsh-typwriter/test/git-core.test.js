import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

function initRepo(dir) {
	mkdirSync(dir, { recursive: true });
	try {
		git(dir, ['init', '-b', 'main']);
	} catch {
		git(dir, ['init']);
		git(dir, ['branch', '-M', 'main']);
	}
	configIdentity(dir);
	return dir;
}

const REQUIRED_KEYS = [
	'git:status',
	'git:show',
	'git:init',
	'git:stage',
	'git:unstage',
	'git:discard',
	'git:commit',
	'git:identity',
	'git:setIdentity',
	'git:log',
	'git:fileLog',
	'git:changesSince',
	'git:showAt',
	'git:changesIn',
	'git:fileAt',
	'git:restore',
	'git:restoreInTheWay',
	'git:recheck',
	'git:trustRepo',
	'git:remotes',
	'git:addRemote',
	'git:removeRemote',
	'git:branches',
	'git:switch'
];

test('coreChannels 导出契约要求的全部 25 个通道', () => {
	for (const key of REQUIRED_KEYS) {
		assert.equal(typeof coreChannels[key], 'function', `missing ${key}`);
	}
});

test('非仓库目录与坏参数返回业务失败对象而不 throw', async (t) => {
	const plain = tempDir(t);
	const st = await coreChannels['git:status'](plain);
	assert.equal(st.ok, false);
	assert.equal(st.reason, 'not-a-repo');
	assert.equal((await coreChannels['git:branches'](plain)).ok, false);
	assert.equal((await coreChannels['git:log'](plain)).ok, false);
	assert.equal((await coreChannels['git:commit'](plain, 'msg')).ok, false);
	assert.equal((await coreChannels['git:switch'](plain, 'main')).ok, false);
	assert.equal((await coreChannels['git:status']()).ok, false);
	assert.equal((await coreChannels['git:status'](12345)).ok, false);
	assert.equal((await coreChannels['git:showAt']('', '--output=evil')).ok, false);
	assert.equal((await coreChannels['git:changesIn'](plain, '-rf')).ok, false);
	assert.equal((await coreChannels['git:restore'](plain, 'not-a-ref', 'm')).ok, false);
});

test('init → status → stage/unstage → commit → log/fileLog/showAt/changesIn/fileAt/changesSince → restore/discard', async (t) => {
	const dir = tempDir(t);
	assert.equal((await coreChannels['git:init'](dir)).ok, true);
	configIdentity(dir);
	const initial = await coreChannels['git:status'](dir);
	assert.equal(initial.ok, true);
	assert.equal(initial.hasCommits, false);

	const file = join(dir, 'main.typ');
	writeFileSync(file, 'v1\n');
	let st = await coreChannels['git:status'](dir);
	assert.equal(st.ok, true);
	assert.equal(st.entries.length, 1);
	assert.equal(st.entries[0].path, file);

	assert.equal((await coreChannels['git:stage'](dir, [file])).ok, true);
	assert.equal((await coreChannels['git:unstage'](dir, [file])).ok, true);
	st = await coreChannels['git:status'](dir);
	assert.equal(st.entries[0].x, '?');

	assert.equal((await coreChannels['git:stage'](dir, [file])).ok, true);
	assert.equal((await coreChannels['git:commit'](dir, '')).ok, false);
	assert.equal((await coreChannels['git:commit'](dir, 'v1 commit')).ok, true);

	const log1 = await coreChannels['git:log'](dir, 10);
	assert.equal(log1.ok, true);
	assert.equal(log1.entries.length, 1);
	assert.equal(log1.entries[0].subject, 'v1 commit');
	const h1 = log1.entries[0].hash;

	const identity = await coreChannels['git:identity'](dir);
	assert.deepEqual(identity, { ok: true, name: 'Test', email: 'test@example.com' });

	writeFileSync(file, 'v2\n');
	const since = await coreChannels['git:changesSince'](dir, h1);
	assert.equal(since.ok, true);
	assert.ok(since.entries.some((e) => e.path === file && e.status === 'M'));

	const fileAt1 = await coreChannels['git:fileAt'](dir, file, h1);
	assert.deepEqual(fileAt1, { ok: true, hasHead: true, content: 'v1\n' });
	const showAt1 = await coreChannels['git:showAt'](file, h1);
	assert.equal(showAt1.content, 'v1\n');
	const showHead = await coreChannels['git:show'](file);
	assert.equal(showHead.content, 'v1\n');

	assert.equal((await coreChannels['git:stage'](dir, [file])).ok, true);
	assert.equal((await coreChannels['git:commit'](dir, 'v2 commit')).ok, true);
	const log2 = await coreChannels['git:log'](dir, 10);
	assert.equal(log2.entries.length, 2);
	const h2 = log2.entries[0].hash;

	const flog = await coreChannels['git:fileLog'](dir, file, 10);
	assert.equal(flog.ok, true);
	assert.equal(flog.entries.length, 2);

	const in2 = await coreChannels['git:changesIn'](dir, h2);
	assert.equal(in2.ok, true);
	assert.equal(in2.parent, h1);
	assert.equal(in2.entries[0].path, file);

	const inWay = await coreChannels['git:restoreInTheWay'](dir, h1);
	assert.deepEqual(inWay, { ok: true, files: [] });
	assert.equal((await coreChannels['git:restore'](dir, h1, 'restore v1')).ok, true);
	assert.equal(readFileSync(file, 'utf8'), 'v1\n');

	writeFileSync(file, 'dirty edit\n');
	assert.equal((await coreChannels['git:discard'](dir, [file])).ok, true);
	assert.equal(readFileSync(file, 'utf8'), 'v1\n');
	assert.equal((await coreChannels['git:discard'](dir, [])).ok, false);

	assert.equal((await coreChannels['git:recheck']()).ok, true);
	assert.equal((await coreChannels['git:trustRepo'](dir)).ok, true);
});

test('remotes：add / list / remove 与参数校验', async (t) => {
	const dir = initRepo(tempDir(t));
	git(dir, ['commit', '--allow-empty', '-m', 'init']);
	const bare = join(tempDir(t), 'remote.git');
	git(dir, ['init', '--bare', '-b', 'main', bare]);

	assert.equal((await coreChannels['git:addRemote'](dir, '-bad', bare)).ok, false);
	assert.equal((await coreChannels['git:addRemote'](dir, 'origin', 'ext::sh -c evil')).ok, false);
	assert.equal((await coreChannels['git:addRemote'](dir, 'origin', bare)).ok, true);
	const list = await coreChannels['git:remotes'](dir);
	assert.equal(list.ok, true);
	assert.deepEqual(list.remotes, [{ name: 'origin', url: bare }]);
	assert.equal((await coreChannels['git:removeRemote'](dir, 'origin')).ok, true);
	assert.deepEqual((await coreChannels['git:remotes'](dir)).remotes, []);
});

test('branches / switch：本地两分支切换、远端分支建跟踪、missing 与 dirty 保护', async (t) => {
	const dir = initRepo(tempDir(t));
	const file = join(dir, 'chapter.typ');
	writeFileSync(file, 'on main\n');
	git(dir, ['add', '.']);
	git(dir, ['commit', '-m', 'base']);

	git(dir, ['switch', '-c', 'feature/a']);
	writeFileSync(file, 'on feature\n');
	git(dir, ['commit', '-am', 'feature work']);
	git(dir, ['switch', 'main']);

	const bare = join(tempDir(t), 'remote.git');
	git(dir, ['init', '--bare', '-b', 'main', bare]);
	git(dir, ['remote', 'add', 'origin', bare]);
	git(dir, ['push', '-u', 'origin', 'main']);
	git(dir, ['branch', 'remote-only']);
	git(dir, ['push', 'origin', 'remote-only']);
	git(dir, ['branch', '-D', 'remote-only']);
	git(dir, ['fetch', 'origin']);

	const br = await coreChannels['git:branches'](dir);
	assert.equal(br.ok, true);
	assert.equal(br.current, 'main');
	assert.ok(br.local.some((b) => b.name === 'feature/a'));
	assert.ok(br.remote.some((b) => b.name === 'origin/remote-only'));

	const sw1 = await coreChannels['git:switch'](dir, 'feature/a');
	assert.deepEqual(sw1, { ok: true, branch: 'feature/a' });
	assert.equal(readFileSync(file, 'utf8'), 'on feature\n');
	assert.equal((await coreChannels['git:branches'](dir)).current, 'feature/a');

	const sw2 = await coreChannels['git:switch'](dir, 'main');
	assert.equal(sw2.ok, true);
	assert.equal(readFileSync(file, 'utf8'), 'on main\n');

	const swRemote = await coreChannels['git:switch'](dir, 'origin/remote-only');
	assert.equal(swRemote.ok, true);
	assert.equal(swRemote.branch, 'remote-only');
	git(dir, ['switch', 'main']);

	assert.deepEqual(await coreChannels['git:switch'](dir, 'no-such-branch'), { ok: false, failure: 'missing' });
	assert.equal((await coreChannels['git:switch'](dir, '-evil')).ok, false);

	writeFileSync(file, 'unsaved local edit\n');
	const dirty = await coreChannels['git:switch'](dir, 'feature/a');
	assert.equal(dirty.ok, false);
	assert.equal(dirty.failure, 'dirty');
	assert.ok(Array.isArray(dirty.files) && dirty.files.includes(file));
	assert.equal(readFileSync(file, 'utf8'), 'unsaved local edit\n');
});
