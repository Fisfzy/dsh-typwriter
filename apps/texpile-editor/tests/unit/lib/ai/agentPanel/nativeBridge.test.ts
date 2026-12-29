// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import { nativeSessionBridge } from '$lib/ai/agentPanel/nativeBridge';
import { fileService } from '$lib/files/service/fileService';

type Handlers = { onFrame(frame: unknown): void; onError(error: Error): void; onDone(): void };
let handlers: Handlers;
let seq: number;
const gateway = {
	list: vi.fn(async () => []),
	create: vi.fn(async () => ({ sessionId: 'paper' })),
	follow: vi.fn(async (_id: string, next: Handlers) => {
		handlers = next;
		return () => {};
	}),
	prompt: vi.fn(async (_id: string, _text: string, _requestId: string) => ({ accepted: true })),
	cancel: vi.fn(async (_id: string) => ({ accepted: true }))
};

function record(type: string, data: unknown = {}) {
	return { type: 'event', event: { type, data, seq: ++seq, time: 1 } };
}

function event(type: string, data?: unknown) {
	handlers.onFrame(record(type, data));
}

function source() {
	return { kind: 'user', rpcId: gateway.prompt.mock.lastCall?.[2] };
}

function startTurn(turn: number) {
	event('turn/start', { turn });
	event('user/message', { content: [{ type: 'text', text: 'Edit the intro' }], source: source() });
}

beforeEach(async () => {
	vi.stubGlobal('texpileSession', gateway);
	seq = 0;
	await nativeSessionBridge()!.start({ cwd: '/paper', fresh: true });
});

afterEach(() => {
	nativeSessionBridge()!.close();
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('collects file edits after the matching terminal event, not after assistant text', async () => {
	let text = 'before';
	const read = vi.spyOn(fileService, 'readText').mockImplementation(async () => text);
	const panel = new AgentSession(nativeSessionBridge);
	await panel.start('/paper');

	const sent = panel.send('Edit the intro', [{ path: '/paper/main.typ', lines: null }]);
	await vi.waitFor(() => expect(gateway.prompt).toHaveBeenCalledOnce());
	event('turn/start', { turn: 1 });
	event('turn/end', { turn: 1, reason: { kind: 'completed' } });
	startTurn(2);
	event('user/message', { content: [{ type: 'text', text: 'Internal context' }], source: { kind: 'agent' } });
	event('assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'I will edit it.' }] } });
	await Promise.resolve();
	expect(panel.state).toBe('working');
	expect(read).toHaveBeenCalledTimes(1);

	event('tool/call', { turn: 2, callId: 'write', name: 'write' });
	text = 'after';
	event('tool/result', { turn: 2, callId: 'write' });
	event('turn/end', { turn: 2, reason: { kind: 'completed' } });
	await sent;
	expect(panel.state).toBe('ready');
	expect(read).toHaveBeenCalledTimes(2);
	expect(panel.items.filter((item) => item.kind === 'user')).toHaveLength(1);
	expect(panel.items).toContainEqual(
		expect.objectContaining({ kind: 'changes', files: [expect.objectContaining({ path: '/paper/main.typ' })] })
	);
});

it('uses wrapped snapshot events for a fast turn but ignores unrelated history', async () => {
	const result = nativeSessionBridge()!.prompt([{ type: 'text', text: 'Edit' }]);
	handlers.onFrame({
		type: 'snapshot',
		records: [
			record('turn/end', { turn: 1, reason: { kind: 'error' } }),
			record('turn/start', { turn: 2 }),
			record('user/message', { source: source() }),
			record('turn/end', { turn: 2, reason: { kind: 'completed' } })
		]
	});
	await expect(result).resolves.toMatchObject({ ok: true, stopReason: 'end_turn' });
});

it('matches an error before user/message by following the queued input claim', async () => {
	const result = nativeSessionBridge()!.prompt([{ type: 'text', text: 'Edit' }]);
	event('agent/inbox/spliced', { target: 'next-turn', start: 1, inserted: [{ source: source() }] });
	event('turn/start', { turn: 1 });
	event('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
	event('turn/end', { turn: 1, reason: { kind: 'completed' } });
	event('turn/start', { turn: 2 });
	event('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
	event('turn/end', { turn: 2, reason: { kind: 'error', error: { message: 'provider failed' } } });
	await expect(result).resolves.toMatchObject({ ok: false, error: 'provider failed' });
});

it.each([
	['turn/error', { error: 'legacy error' }, { ok: false, error: 'legacy error' }],
	['turn/aborted', {}, { ok: true, stopReason: 'cancelled' }],
	['turn/end', { reason: { kind: 'aborted' } }, { ok: true, stopReason: 'cancelled' }]
] as const)('preserves the outcome of %s %j', async (type, data, expected) => {
	const result = nativeSessionBridge()!.prompt([{ type: 'text', text: 'Edit' }]);
	event(type, data);
	await expect(result).resolves.toMatchObject(expected);
});

it('waits for terminal cancellation rather than the cancel RPC acknowledgement', async () => {
	const bridge = nativeSessionBridge()!;
	const result = bridge.prompt([{ type: 'text', text: 'Edit' }]);
	let settled = false;
	void result.then(() => (settled = true));
	startTurn(1);
	bridge.cancel();
	await vi.waitFor(() => expect(gateway.cancel).toHaveBeenCalledWith('paper'));
	expect(settled).toBe(false);
	event('turn/end', { turn: 1, reason: { kind: 'aborted' } });
	await expect(result).resolves.toMatchObject({ stopReason: 'cancelled' });
});

it('returns a failure when the stream disconnects or the gateway refuses the prompt', async () => {
	const bridge = nativeSessionBridge()!;
	gateway.prompt.mockResolvedValueOnce({ accepted: false });
	await expect(bridge.prompt([{ type: 'text', text: 'Edit' }])).resolves.toMatchObject({ ok: false });
	const result = bridge.prompt([{ type: 'text', text: 'Edit again' }]);
	handlers.onError(new Error('disconnected'));
	await expect(result).resolves.toMatchObject({ ok: false, error: expect.stringContaining('disconnected') });
});

it('reports a missing terminal event as a timeout, not a successful edit', async () => {
	vi.useFakeTimers();
	const result = nativeSessionBridge()!.prompt([{ type: 'text', text: 'Edit' }]);
	event('assistant/message', { message: { content: [{ type: 'text', text: 'Still working' }] } });
	// Orca's agents get five minutes: three minutes in, the turn is still theirs to finish
	await vi.advanceTimersByTimeAsync(180000);
	let settled = false;
	void result.then(() => (settled = true));
	await Promise.resolve();
	expect(settled).toBe(false);
	await vi.advanceTimersByTimeAsync(120000);
	await expect(result).resolves.toMatchObject({
		ok: false,
		stopReason: 'error',
		error: 'No agent turn-end event received (5-minute timeout)'
	});
});

it('does not get stuck if Stop is pressed before the prompt RPC replies', async () => {
	vi.useFakeTimers();
	gateway.prompt.mockImplementationOnce(() => new Promise(() => {}));
	const bridge = nativeSessionBridge()!;
	const result = bridge.prompt([{ type: 'text', text: 'Edit' }]);
	bridge.cancel();
	await vi.advanceTimersByTimeAsync(15000);
	await expect(result).resolves.toMatchObject({ ok: false, stopReason: 'error' });
});
