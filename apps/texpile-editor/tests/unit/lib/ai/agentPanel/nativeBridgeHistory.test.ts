// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeSessionBridge } from '$lib/ai/agentPanel/nativeBridge';

type Handlers = { onFrame(frame: unknown): void; onError(error: Error): void; onDone(): void };

let handlersBySession = new Map<string, Handlers[]>();

const gateway = {
	list: vi.fn(async () => [
		{ sessionId: 'paper', updatedAt: 200, cwd: '/paper' },
		{ sessionId: 'older', updatedAt: 100, cwd: '/paper' }
	]),
	create: vi.fn(async (opts: { sessionId?: string }) => ({ sessionId: opts.sessionId ?? 'paper' })),
	follow: vi.fn(async (id: string, next: Handlers) => {
		const list = handlersBySession.get(id) ?? [];
		list.push(next);
		handlersBySession.set(id, list);
		return () => {
			handlersBySession.set(
				id,
				(handlersBySession.get(id) ?? []).filter((h) => h !== next)
			);
		};
	}),
	prompt: vi.fn(async (_id: string, _text: string, _requestId: string) => ({ accepted: true })),
	cancel: vi.fn(async (_id: string) => ({ accepted: true }))
};

beforeEach(async () => {
	handlersBySession = new Map();
	vi.stubGlobal('texpileSession', gateway);
	gateway.list.mockResolvedValue([
		{ sessionId: 'paper', updatedAt: 200, cwd: '/paper' },
		{ sessionId: 'older', updatedAt: 100, cwd: '/paper' }
	]);
	await nativeSessionBridge()!.start({ cwd: '/paper', fresh: true });
});

afterEach(() => {
	nativeSessionBridge()!.close();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

describe('native bridge history and chat list contracts', () => {
	it('returns structured chat list success and failure without throwing', async () => {
		const bridge = nativeSessionBridge()!;
		const ok = await bridge.chats();
		expect(ok).toMatchObject({ ok: true });
		if (ok && !Array.isArray(ok) && ok.ok) expect(ok.chats.map((c) => c.id)).toContain('paper');

		gateway.list.mockRejectedValueOnce(new Error('gateway list offline'));
		const failed = await bridge.chats();
		expect(failed).toEqual({ ok: false, error: 'gateway list offline' });
	});

	it('restores the original session follow stream and sessionId when opening a chat fails', async () => {
		const bridge = nativeSessionBridge()!;
		const events: Array<{ type: string; state?: string; chat?: string }> = [];
		const off = bridge.onEvent((e) => {
			if (e.type === 'state') events.push(e);
		});

		const followMock = vi.mocked(gateway.follow);
		followMock.mockImplementationOnce(async (id: string, next: Handlers) => {
			if (id === 'older') throw new Error('gateway follow refused');
			const list = handlersBySession.get(id) ?? [];
			list.push(next);
			handlersBySession.set(id, list);
			return () => {};
		});

		const opened = await bridge.openChat('older');
		expect(opened.ok).toBe(false);
		if (!opened.ok) expect(opened.error).toContain('gateway follow refused');
		expect(events.at(-1)).toMatchObject({ type: 'state', state: 'ready', chat: 'paper' });

		const active = handlersBySession.get('paper') ?? [];
		expect(active.length).toBe(1);
		const result = bridge.prompt([{ type: 'text', text: 'still on original' }]);
		await vi.waitFor(() => expect(gateway.prompt).toHaveBeenCalledWith('paper', 'still on original', expect.any(String)));
		const lastCall = gateway.prompt.mock.lastCall!;
		const rpcId = gateway.prompt.mock.lastCall![2];
		let seq = 0;
		for (const type of ['turn/start', 'user/message', 'turn/end']) {
			const data =
				type === 'turn/start'
					? { turn: 1 }
					: type === 'user/message'
						? { content: [{ type: 'text', text: 'still on original' }], source: { kind: 'user', rpcId } }
						: { turn: 1, reason: { kind: 'completed' } };
			for (const h of handlersBySession.get('paper') ?? [])
				h.onFrame({ type: 'event', event: { type, data, seq: ++seq, time: Date.now() } });
		}
		await result;
		expect(lastCall[0]).toBe('paper');
		off();
	});
});
