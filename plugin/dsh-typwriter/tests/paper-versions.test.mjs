import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as paper from '../src/host/paper-git.js';
import { PaperRemotes, remoteAddress } from '../src/host/paper-remotes.js';
import { createPaperVersions } from '../src/host/paper-versions.js';

async function setup(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'typwriter-versions-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'paper');
  const bare = join(home, 'remote');
  await mkdir(root);
  await mkdir(bare);
  await paper.git(bare, ['init', '--bare', '--initial-branch=main']);
  return { home, root, bare };
}

async function identity(root) {
  await paper.initRepo(root);
  await paper.git(root, ['config', 'user.name', 'Typwriter Test']);
  await paper.git(root, ['config', 'user.email', 'typwriter@example.test']);
}

const address = 'https://example.test/lab/paper.git';

function testRemote(bare, url = address) {
  return async (root, args, options) => {
    if (args[0] === 'ls-remote' && args.includes('--get-url')) return url;
    if (args[0] === 'clone') {
      const result = await paper.git(root, ['-c', 'protocol.file.allow=always', ...args.map((arg) => arg === url ? bare : arg)], options);
      await paper.git(args.at(-1), ['remote', 'set-url', 'origin', url]);
      return result;
    }
    if ((args[0] === 'ls-remote' && args.includes('--symref')) || args[0] === 'push') {
      args = ['-c', 'protocol.file.allow=always', ...args.map((arg) => arg === url ? bare : arg)];
    }
    return paper.git(root, args, options);
  };
}

test('named versions include only selected files and retain staged changes elsewhere', async (t) => {
  const { root } = await setup(t);
  await writeFile(join(root, '摘要.typ'), '初稿');
  await writeFile(join(root, 'chapter.typ'), '正文');
  await writeFile(join(root, '.env'), 'key');
  await writeFile(join(root, 'main.pdf'), 'build artifact');
  const show = await paper.paperStatus(root);
  assert.equal(show.hasRepo, false);
  assert.deepEqual(show.changes.map(({ path }) => path).sort(), ['chapter.typ', '摘要.typ'].sort());
  await identity(root);
  await paper.git(root, ['add', '--', 'chapter.typ']);
  const first = await paper.savePaper(root, '论文初稿', ['摘要.typ']);
  assert.match(await paper.git(root, ['show', `${first.head}:摘要.typ`]), /初稿/);
  assert.equal((await paper.git(root, ['diff', '--cached', '--name-only'])).trim(), 'chapter.typ');
  await writeFile(join(root, '摘要.typ'), '修改');
  await paper.savePaper(root, '完善摘要', ['摘要.typ']);
  assert.deepEqual((await paper.paperStatus(root)).history.map((row) => row.name), ['完善摘要', '论文初稿']);
});

test('compare, restore and undo only the requested file', async (t) => {
  const { root } = await setup(t);
  await identity(root);
  await writeFile(join(root, 'abstract.typ'), 'Old abstract');
  await writeFile(join(root, 'method.typ'), 'Method');
  const first = await paper.savePaper(root, 'Initial', ['abstract.typ', 'method.typ']);
  await writeFile(join(root, 'abstract.typ'), 'New abstract');
  await writeFile(join(root, 'method.typ'), 'New method');
  assert.deepEqual(await paper.versionFiles(root, first.head), ['abstract.typ', 'method.typ']);
  assert.match(await paper.comparePaper(root, first.head, 'abstract.typ'), /-Old abstract.*\n.*\n\+New abstract/);
  const id = await paper.restorePaper(root, first.head, 'abstract.typ');
  assert.equal(await readFile(join(root, 'abstract.typ'), 'utf8'), 'Old abstract');
  assert.equal(await readFile(join(root, 'method.typ'), 'utf8'), 'New method');
  assert.equal((await paper.paperStatus(root)).recoveries[0].id, id);
  await paper.undoRestore(root, id);
  assert.equal(await readFile(join(root, 'abstract.typ'), 'utf8'), 'New abstract');
  const next = await paper.restorePaper(root, first.head, 'abstract.typ');
  await writeFile(join(root, 'abstract.typ'), 'Edited after restore');
  await assert.rejects(paper.undoRestore(root, next), { code: 'restore-changed' });
});

test('restore just the old abstract inside one Typst file without touching a manually edited body', async (t) => {
  const { root } = await setup(t);
  await identity(root);
  const path = 'main.typ';
  const disk = join(root, path);
  const oldAbstract = '旧摘要 🌱\n第二行';
  const currentAbstract = '现摘要 🌿\n补了一行';
  const updatedBody = '== 正文\n作者后来手改，必须保留。';
  const make = (abstract, body) => `#abstract[\n${abstract}\n]\n${body}\n`;
  await writeFile(disk, make(oldAbstract, '旧正文'));
  const first = await paper.savePaper(root, 'Initial', [path]);
  const currentRaw = '\uFEFF' + make(currentAbstract, updatedBody).replaceAll('\n', '\r\n');
  await writeFile(disk, currentRaw);
  const dispatch = createPaperVersions({ getActiveRoot: () => root });
  const preview = await dispatch('readExcerpts', root, { hash: first.head, path });
  assert.equal(preview.ok, true);
  const { historical, current, revision } = preview.value;
  assert.equal(current, make(currentAbstract, updatedBody));
  const range = (source, text) => [source.indexOf(text), source.indexOf(text) + text.length];
  const args = { hash: first.head, path, revision, oldRange: range(historical, oldAbstract), currentRange: range(current, currentAbstract) };
  const restored = await dispatch('restoreExcerpt', root, args);
  assert.equal(restored.ok, true);
  assert.equal(await readFile(disk, 'utf8'), currentRaw.replace(currentAbstract.replaceAll('\n', '\r\n'), oldAbstract.replaceAll('\n', '\r\n')));
  assert.deepEqual(await dispatch('undo', root, { id: restored.value }), { ok: true, value: undefined });
  assert.equal(await readFile(disk, 'utf8'), currentRaw);
  const newer = currentRaw + '\r\n新的手改正文';
  await writeFile(disk, newer);
  assert.deepEqual(await dispatch('restoreExcerpt', root, args), { ok: false, code: 'excerpt-changed' });
  assert.equal(await readFile(disk, 'utf8'), newer);
});

test('binding preview reads Git but writes nothing until the author confirms the exact destination', async (t) => {
  const { root, bare } = await setup(t);
  const run = testRemote(bare);
  const remotes = new PaperRemotes({ run });
  const dispatch = createPaperVersions({ getActiveRoot: () => root });
  assert.deepEqual(await dispatch('bind', root, { url: address, branch: 'main' }), { ok: false, code: 'binding-expired' });
  const stale = await remotes.prepareBinding(root, address, 'main');
  assert.equal(stale.empty, true);
  assert.equal(await paper.repoRoot(root), false);
  await identity(root);
  await writeFile(join(root, 'main.typ'), 'Paper');
  const { head } = await paper.savePaper(root, 'Local', ['main.typ']);
  await run(root, ['push', address, `${head}:refs/heads/main`]);
  await assert.rejects(remotes.bindReviewed(root, stale.token), { code: 'binding-changed' });
  assert.equal((await paper.git(root, ['remote'])).trim(), '');
  const review = await remotes.prepareBinding(root, address, '');
  assert.deepEqual({ ...review, token: null }, { token: null, url: address, branch: 'main', empty: false, remoteHead: head });
  assert.equal((await paper.git(root, ['remote'])).trim(), '');
  const bound = await remotes.bindReviewed(root, review.token);
  assert.equal(bound.state, 'synced');
  assert.equal(bound.remoteHead, head);
  assert.equal((await paper.git(root, ['remote', 'get-url', 'origin'])).trim(), address);
  await assert.rejects(remotes.bindReviewed(root, review.token), { code: 'binding-expired' });
});

test('bound empty remote is readable, but a reviewed commit is only synced after a matching push', async (t) => {
  const { home, root, bare } = await setup(t);
  const remote = new PaperRemotes({ run: testRemote(bare), pickDirectory: () => home });
  assert.equal((await remote.bind(root, address, 'main')).state, 'empty');
  await identity(root);
  await writeFile(join(root, 'main.typ'), 'one');
  const first = await paper.savePaper(root, 'Initial', ['main.typ']);
  const plan = await remote.prepareUpload(root);
  assert.deepEqual(plan.files, ['main.typ']);
  assert.equal(plan.visibility, 'UNKNOWN');
  assert.equal((await remote.inspect(root)).state, 'empty');
  await assert.rejects(remote.upload(root, 'not-approved'), { code: 'upload-expired' });
  await assert.rejects(remote.upload(root, plan.token), { code: 'upload-changed' });
  assert.equal((await remote.upload(root, (await remote.prepareUpload(root)).token, 'PRIVATE')).remoteHead, first.head);
  assert.equal((await remote.inspect(root)).state, 'synced');
  await assert.rejects(remote.upload(root, plan.token), { code: 'upload-expired' });
  await assert.rejects(remote.clone(root, address, 'paper'), { code: 'folder-exists' });
  const cloned = await remote.clone(root, address, 'new paper');
  assert.equal(await readFile(join(cloned.root, 'main.typ'), 'utf8'), 'one');
  assert.equal(cloned.remote.state, 'synced');
});

test('a changed head invalidates confirmation and divergent remote history is never pushed over', async (t) => {
  const { root, bare, home } = await setup(t);
  const transport = testRemote(bare);
  const remote = new PaperRemotes({ run: transport, pickDirectory: () => home });
  await remote.bind(root, address, 'main');
  await identity(root);
  await writeFile(join(root, 'main.typ'), 'shared');
  await paper.savePaper(root, 'Initial', ['main.typ']);
  await remote.upload(root, (await remote.prepareUpload(root)).token, 'PRIVATE');
  const peer = (await remote.clone(root, address, 'peer')).root;
  await identity(peer);
  await writeFile(join(root, 'main.typ'), 'local side');
  await paper.savePaper(root, 'Local', ['main.typ']);
  const review = await remote.prepareUpload(root);
  await writeFile(join(root, 'main.typ'), 'new local');
  await paper.savePaper(root, 'New Local', ['main.typ']);
  await assert.rejects(remote.upload(root, review.token, 'PRIVATE'), { code: 'upload-changed' });
  await writeFile(join(peer, 'main.typ'), 'remote side');
  const remoteVersion = await paper.savePaper(peer, 'Remote', ['main.typ']);
  await remote.upload(peer, (await remote.prepareUpload(peer)).token, 'PRIVATE');
  await assert.rejects(remote.prepareUpload(root), { code: 'remote-has-history' });
  assert.equal((await remote.inspect(root)).remoteHead, remoteVersion.head);
  assert.equal(await readFile(join(root, 'main.typ'), 'utf8'), 'new local');
});

test('private creation passes no sources to GitHub and still requires a separate upload approval', async (t) => {
  const { root, bare } = await setup(t);
  const url = 'https://github.com/lab/paper';
  const calls = [];
  const remote = new PaperRemotes({
    run: testRemote(bare, url),
    github: async (_root, args) => {
      calls.push(args);
      return args[1] === 'view' ? JSON.stringify({ url, visibility: 'PRIVATE' }) : '';
    }
  });
  assert.equal((await remote.createPrivate(root, 'lab/paper', 'main')).state, 'empty');
  assert.deepEqual(calls[0], ['repo', 'create', 'lab/paper', '--private']);
  assert.equal((await paper.git(bare, ['for-each-ref'])).trim(), '');
});

test('upload refuses a remote change after the last read, even if the push would fast-forward', async (t) => {
  const { root, bare } = await setup(t);
  const transport = testRemote(bare);
  let race = false;
  let first;
  const remote = new PaperRemotes({
    run: async (dir, args, options) => {
      if (race && args[0] === 'push') {
        await paper.git(root, ['-c', 'protocol.file.allow=always', 'push', bare, `${first}:refs/heads/main`]);
      }
      return transport(dir, args, options);
    }
  });
  await remote.bind(root, address, 'main');
  await identity(root);
  await writeFile(join(root, 'old.typ'), 'old file');
  first = (await paper.savePaper(root, 'Initial', ['old.typ'])).head;
  await rm(join(root, 'old.typ'));
  await writeFile(join(root, 'main.typ'), 'second version');
  await paper.savePaper(root, 'Second', ['old.typ', 'main.typ']);
  const plan = await remote.prepareUpload(root);
  assert.deepEqual(plan.files, ['main.typ', 'old.typ']);
  race = true;
  await assert.rejects(remote.upload(root, plan.token, 'PRIVATE'), { code: 'remote-changed' });
  assert.equal((await remote.inspect(root)).remoteHead, first);
});

test('a server rejection does not invalidate read access or permit a retry with the same approval', async (t) => {
  const { root, bare } = await setup(t);
  const transport = testRemote(bare);
  let pushAttempts = 0;
  let readable = true;
  const remote = new PaperRemotes({
    run: async (dir, args, options) => {
      if (args[0] === 'push') pushAttempts++;
      if (!readable && args[0] === 'ls-remote' && args.includes('--symref')) throw new Error('fixture offline');
      return transport(dir, args, options);
    }
  });
  await remote.bind(root, address, 'main');
  await identity(root);
  await writeFile(join(root, 'main.typ'), 'shared');
  const { head } = await paper.savePaper(root, 'First', ['main.typ']);
  await transport(root, ['push', address, `${head}:refs/heads/main`]);
  assert.equal((await remote.inspect(root)).state, 'synced');

  await writeFile(join(root, 'main.typ'), 'new local version');
  await paper.savePaper(root, 'Second', ['main.typ']);
  await writeFile(join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const plan = await remote.prepareUpload(root);
  await assert.rejects(remote.upload(root, plan.token, 'PRIVATE'), { code: 'remote-rejected' });
  await assert.rejects(remote.upload(root, plan.token, 'PRIVATE'), { code: 'upload-expired' });
  const status = await remote.inspect(root);
  assert.equal(status.state, 'connected');
  assert.equal(status.url, address);
  assert.equal(status.targetBranch, 'main');
  assert.equal(status.remoteHead, head);

  readable = false;
  await assert.rejects(remote.inspect(root), { code: 'remote-unreadable' });
  assert.equal(pushAttempts, 1);
});

test('rejects credential-bearing and unsupported URLs, arbitrary roots, and parent repositories', async (t) => {
  const { home, root } = await setup(t);
  for (const value of ['https://token@example.test/repo', 'https://example.test/repo?key=abc', 'file:///etc', 'ext::cmd',
    'ssh://git:password@host/path', './repo']) assert.throws(() => remoteAddress(value), { code: 'bad-url' });
  const handle = createPaperVersions({ getActiveRoot: () => root });
  assert.deepEqual(await handle('status', home), { ok: false, code: 'wrong-project' });
  assert.deepEqual(await handle('constructor', root), { ok: false, code: 'unsupported' });
  await identity(home);
  assert.deepEqual(await handle('status', root), { ok: false, code: 'parent-repo' });
  assert.throws(() => paper.paperPath('a/../secret.typ'), { code: 'bad-path' });
});
