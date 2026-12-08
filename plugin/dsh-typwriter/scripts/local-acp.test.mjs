import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AcpHost, localAcpLaunch } from '../src/host/acp.js';

// A real subprocess speaking simulated ACP, with no model credentials or network access.
const agent = `
  import { createInterface } from 'node:readline';
  import { writeFileSync } from 'node:fs';
  const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }));
  const update = (sessionId, data) => send({ method: 'session/update', params: { sessionId, update: data } });
  const cwd = process.cwd();
  const sessionId = String(process.pid);
  let promptId;
  let cancelled = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params, result, error } = JSON.parse(line);
    const reply = (result) => send({ id, result });
    switch (method) {
      case 'initialize':
        if (Object.keys(params.clientCapabilities).length) process.exit(15);
        reply({ protocolVersion: 1, agentInfo: { name: 'fixture' }, agentCapabilities: {
          promptCapabilities: { image: true, embeddedContext: true }, loadSession: true, sessionCapabilities: { list: {} }
        } });
        break;
      case 'session/new':
        if (params.cwd !== cwd || params.mcpServers.length || process.argv[1] !== 'literal $HOME; &') process.exit(16);
        update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [] });
        reply({ sessionId, configOptions: [{ id: 'mode' }] });
        break;
      case 'session/list':
        if (params.cwd !== cwd) process.exit(17);
        reply({ sessions: [{ sessionId: 'older', cwd }, { sessionId: 'other', cwd: cwd + '-elsewhere' }] });
        break;
      case 'session/load':
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'from history' } });
        reply({});
        break;
      case 'session/prompt': {
        const text = params.prompt[0].text;
        if (text === 'exit') process.exit(9);
        if (text === 'sign-in') {
          send({ id, error: { code: -32000, message: 'Authentication required' } });
          break;
        }
        update('wrong-session', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'wrong chat' } });
        send({ id: 41, method: 'fs/write_text_file', params: { sessionId: params.sessionId, path: '/should-not-write', content: 'no' } });
        promptId = id;
        cancelled = false;
        break;
      }
      case 'session/cancel':
        cancelled = true;
        break;
      default:
        if (id === 41 && error?.code === -32601) {
          send({ id: 42, method: 'session/request_permission', params: {
            sessionId, toolCall: { title: 'Write' }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }]
          } });
        } else if (id === 42 && (cancelled ? result?.outcome?.outcome === 'cancelled' : result?.outcome?.optionId === 'yes')) {
          if (!cancelled) writeFileSync('synthetic.typ', '= A synthetic paper\x5cn');
          send({ id: promptId, result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } });
        } else process.exit(18);
    }
  }
`;

async function setup(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'typwriter-local-acp-')));
  let root = cwd;
  const events = new EventEmitter();
  const launch = localAcpLaunch(JSON.stringify([process.execPath, '--input-type=module', '--eval', agent, '--', 'literal $HOME; &']));
  const host = new AcpHost((_, event) => events.emit(event.type, event), { ...launch, local: true, workspace: () => root });
  t.after(async () => {
    const closed = host.child && once(host.child, 'close');
    host.close();
    await closed;
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  return { host, events, cwd, setRoot: (value) => (root = value) };
}

test('only accepts a literal, absolute host command', () => {
  for (const bad of [undefined, '', 'opencode acp', '[]', '["opencode","acp"]', JSON.stringify([process.execPath, 1])]) {
    assert.equal(localAcpLaunch(bad), null);
  }
  assert.equal(localAcpLaunch(JSON.stringify([process.execPath])).command, process.execPath);
});

test('negotiates capabilities and config, then lists and replays only current-project chats', { timeout: 5000 }, async (t) => {
  const { host, events, setRoot, cwd } = await setup(t);
  const ready = [];
  const updates = [];
  events.on('state', (e) => e.state === 'ready' && ready.push(e));
  events.on('update', (e) => updates.push(e.update));
  assert.deepEqual(await host.start(), { ok: true, agent: 'custom' });
  assert.equal(ready[0].title, 'fixture');
  assert.equal(ready[0].takesImages, true);
  assert.equal(ready[0].takesSelection, true);
  assert.equal(ready[0].history, true);
  assert.deepEqual(ready[0].configOptions, [{ id: 'mode' }]);
  assert.equal(updates[0].sessionUpdate, 'available_commands_update');
  assert.deepEqual((await host.chats()).map((chat) => chat.id), ['older']);
  assert.equal((await host.openChat('other')).ok, false);
  assert.equal((await host.openChat('older')).ok, true);
  assert.equal(updates.at(-1).content.text, 'from history');
  setRoot(cwd + '-elsewhere');
  assert.deepEqual(await host.start({ expectedRoot: cwd }), { ok: false, reason: 'no-folder' });
  assert.deepEqual(await host.chats(), []);
  assert.equal((await host.prompt([])).ok, false);
});

test('requires an offered approval, rejects client file writes, and cancels pending approval', { timeout: 5000 }, async (t) => {
  const { host, events, cwd } = await setup(t);
  const updates = [];
  events.on('update', (e) => updates.push(e.update));
  assert.equal((await host.start()).ok, true);

  let permission = once(events, 'permission');
  const prompt = host.prompt([{ type: 'text', text: 'edit' }]);
  const [ask] = await permission;
  host.answer(ask.id, 'not-offered');
  assert.equal(host.pendingPermissions.size, 1);
  host.answer(ask.id, 'yes');
  const completed = await prompt;
  assert.equal(completed.stopReason, 'end_turn');
  assert.deepEqual(completed.changes, [{ path: join(cwd, 'synthetic.typ'), kind: 'added', before: null }]);
  assert.equal(updates.some((u) => u.content?.text === 'wrong chat'), false);

  permission = once(events, 'permission');
  const cancelled = host.prompt([{ type: 'text', text: 'edit' }]);
  const [next] = await permission;
  assert.notEqual(next.id, ask.id);
  host.cancel();
  assert.deepEqual(await cancelled, { ok: true, stopReason: 'cancelled', changes: [] });
  assert.equal(host.pendingPermissions.size, 0);
});

test('settles a crashed turn and can restart; surfaces provider sign-in separately', { timeout: 5000 }, async (t) => {
  const { host, events } = await setup(t);
  const states = [];
  events.on('state', (e) => states.push(e));
  assert.equal((await host.start()).ok, true);
  const first = host.sessionId;
  assert.equal((await host.prompt([{ type: 'text', text: 'exit' }])).ok, false);
  assert.equal(states.at(-1).state, 'failed');
  assert.equal((await host.start()).ok, true);
  assert.notEqual(host.sessionId, first);
  const second = host.sessionId;
  assert.equal((await host.start({ fresh: true })).ok, true);
  assert.notEqual(host.sessionId, second);
  assert.equal((await host.prompt([{ type: 'text', text: 'sign-in' }])).ok, false);
  assert.equal(states.at(-1).state, 'signed-out');
});
