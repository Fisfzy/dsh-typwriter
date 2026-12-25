import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalHistoryStore, LOCAL_HISTORY_LIMITS } from '../src/host/localHistory.js';
import { createLocalHistoryChannels } from '../src/host/localHistory-channels.js';

async function tempDir(t) {
	const dir = await mkdtemp(join(tmpdir(), 'typwriter-local-history-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

test('store: add dedup, merge window, named copies, >1MB skip, list/read/remove/usage', async (t) => {
	const root = await tempDir(t);
	const store = createLocalHistoryStore(join(root, 'History'));
	const file = join(root, 'paper.typ');
	const t0 = 1_700_000_000_000;

	const e1 = await store.add(file, 'hello', undefined, undefined, t0);
	assert.ok(e1 && typeof e1.id === 'string' && e1.id.endsWith('.typ'));
	assert.equal(e1.id.length, 8);
	assert.equal(e1.timestamp, t0);
	assert.equal(e1.started, t0);
	assert.equal(e1.source, undefined);

	const dup = await store.add(file, 'hello', undefined, undefined, t0 + 1000);
	assert.equal(dup.id, e1.id);
	assert.equal((await store.list(file)).length, 1);

	const merged = await store.add(file, 'hello v2', undefined, undefined, t0 + 60_000);
	assert.equal(merged.id, e1.id);
	assert.equal(merged.timestamp, t0 + 60_000);
	assert.equal(await store.read(file, e1.id), 'hello v2');

	const afterWindow = await store.add(file, 'hello v3', undefined, undefined, t0 + 6 * 60_000);
	assert.notEqual(afterWindow.id, e1.id);

	const named = await store.add(file, 'named snapshot', 'chapter-1', undefined, t0 + 7 * 60_000);
	assert.equal(named.source, 'chapter-1');
	assert.equal(await store.list(file).then((l) => l.length), 3);

	const tooBig = await store.add(file, 'x'.repeat(LOCAL_HISTORY_LIMITS.maxFileSize + 1), undefined, undefined, t0 + 8 * 60_000);
	assert.equal(tooBig, null);
	assert.equal((await store.list(file)).length, 3);

	assert.equal(await store.read(file, 'zzzz.typ'), null);
	const usage = await store.usage();
	assert.ok(usage >= Buffer.byteLength('hello v2') + Buffer.byteLength('hello v3') + Buffer.byteLength('named snapshot'));

	assert.equal(await store.remove(file, afterWindow.id), true);
	assert.equal(await store.remove(file, afterWindow.id), false);
	assert.equal((await store.list(file)).length, 2);
});

test('store: prune thins old unnamed copies by 7d/30d rule and keeps named/newest', async (t) => {
	const root = await tempDir(t);
	const store = createLocalHistoryStore(join(root, 'History'));
	const file = join(root, 'old.typ');
	const now = 1_700_000_000_000;
	const day = 24 * 60 * 60_000;

	await store.add(file, 'named', 'keep-me', undefined, now - 40 * day);
	await store.add(file, 'day-20-a', 'before-restore', undefined, now - 20 * day + 1000);
	await store.add(file, 'day-20-b', 'before-restore', undefined, now - 20 * day + 2000);
	await store.add(file, 'day-40', 'before-restore', undefined, now - 40 * day + 500);
	await store.add(file, 'recent', undefined, undefined, now - 2 * day);

	await store.prune(now);
	const left = await store.list(file);
	const sources = left.map((e) => e.source);
	assert.ok(sources.includes('keep-me'));
	assert.ok(sources.includes(undefined));
	assert.ok(left.some((e) => e.timestamp === now - 20 * day + 2000));
	assert.ok(!left.some((e) => e.timestamp === now - 20 * day + 1000));
	assert.ok(!left.some((e) => e.timestamp === now - 40 * day + 500));
});

test('channels: all 9 history:* channels round-trip with upstream shapes and errors', async (t) => {
	const root = await tempDir(t);
	const dir = join(root, 'History');
	const channels = createLocalHistoryChannels({ dir });
	const expectedKeys = [
		'history:add',
		'history:list',
		'history:read',
		'history:remove',
		'history:rename',
		'history:removeAll',
		'history:move',
		'history:usage',
		'history:all'
	];
	assert.deepEqual(Object.keys(channels).sort(), expectedKeys.slice().sort());

	const projectDir = join(root, 'proj');
	await mkdir(projectDir, { recursive: true });
	const file = join(projectDir, 'main.typ');
	await writeFile(file, 'v1');

	const e1 = await channels['history:add'](file, 'v1');
	assert.ok(e1 && e1.id);
	const e2 = await channels['history:add'](file, 'v2', 'before-reload');
	assert.ok(e2 && e2.id && e2.id !== e1.id);
	assert.equal(e2.source, 'before-reload');

	const list = await channels['history:list'](file);
	assert.equal(list.length, 2);
	assert.equal(list[0].id, e1.id);

	assert.equal(await channels['history:read'](file, e1.id), 'v1');
	assert.equal(await channels['history:read'](file, e1.id, undefined).then((v) => v), 'v1');

	assert.equal(await channels['history:rename'](file, e1.id, '  first draft  '), true);
	const renamed = (await channels['history:list'](file)).find((e) => e.id === e1.id);
	assert.equal(renamed.source, 'first draft');
	assert.equal(await channels['history:rename'](file, e1.id, '   '), false);

	const usage = await channels['history:usage']();
	assert.equal(usage, Buffer.byteLength('v1') + Buffer.byteLength('v2'));

	const all = await channels['history:all'](projectDir);
	assert.equal(all.length, 1);
	assert.equal(all[0].resource, file);
	assert.equal(all[0].count, 2);
	assert.equal(typeof all[0].newest, 'number');
	assert.equal(all[0].exists, true);

	await rm(file);
	const allAfterDelete = await channels['history:all'](projectDir);
	assert.equal(allAfterDelete[0].exists, false);

	const nextDir = join(root, 'moved');
	const moved = await channels['history:move'](projectDir, nextDir);
	const targetFile = join(nextDir, 'main.typ');
	assert.deepEqual(moved, [targetFile]);
	assert.equal((await channels['history:list'](file)).length, 0);
	const targetList = await channels['history:list'](targetFile);
	assert.equal(targetList.length, 3);
	const lastMoved = targetList.at(-1);
	assert.equal(lastMoved.source, 'moved');
	assert.equal(lastMoved.sourceDescription, file);
	assert.equal(await channels['history:read'](targetFile, lastMoved.id), 'v2');

	assert.equal(await channels['history:remove'](targetFile, e2.id), true);
	assert.equal((await channels['history:list'](targetFile)).length, 2);

	const badPath = await channels['history:list']('relative/path.typ');
	assert.equal(badPath.ok, false);
	assert.match(badPath.error, /Not an absolute path/);
	const badContent = await channels['history:add'](file, 123);
	assert.equal(badContent.ok, false);
	assert.equal(typeof badContent.error, 'string');

	assert.equal(await channels['history:removeAll'](), undefined);
	assert.deepEqual(await channels['history:list'](targetFile), []);
	assert.equal(await channels['history:usage'](), 0);
});

test('channels: recording=false disables add and move record entry', async (t) => {
	const root = await tempDir(t);
	const channels = createLocalHistoryChannels({
		dir: join(root, 'History'),
		getSettings: async () => ({ localHistory: false })
	});
	const file = join(root, 'a.typ');
	assert.equal(await channels['history:add'](file, 'abc'), null);
	assert.deepEqual(await channels['history:list'](file), []);
});

test('store: prune enforces maxTotalBytes keeping named copies and newest', async (t) => {
	const root = await tempDir(t);
	const store = createLocalHistoryStore(join(root, 'History'), { maxTotalBytes: 100 });
	const f1 = join(root, 'f1.typ');
	await store.add(f1, 'n'.repeat(40), 'pinned', undefined, 1000);
	await store.add(f1, 'a'.repeat(80), 'before-restore', undefined, 2000);
	await store.prune(3000);
	const list = await store.list(f1);
	assert.ok(list.some((e) => e.source === 'pinned'));
});
