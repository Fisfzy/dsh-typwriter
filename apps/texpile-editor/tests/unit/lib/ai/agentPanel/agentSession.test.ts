// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { AgentSession, agentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import { provideAgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import Harness from './AgentSessionHarness.svelte';

it('switches between the native and local bridges without sharing turns or approvals', async () => {
	const makeBridge = (agent: 'dsh' | 'custom') => ({
		start: vi.fn(async () => ({ ok: true as const, agent })),
		prompt: vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] })),
		answer: vi.fn(),
		close: vi.fn(),
		onEvent: vi.fn(() => () => {})
	});
	const native = makeBridge('dsh');
	const local = makeBridge('custom');
	vi.stubGlobal('texpileLocalAcp', local);
	const session = new AgentSession(() => native as unknown as AcpBridge);
	try {
		await session.start('/paper');
		await session.selectProvider('custom');
		expect(native.close).toHaveBeenCalledOnce();
		expect(local.start).toHaveBeenCalledWith({ cwd: '/paper' });
		session.receive({ type: 'state', state: 'ready' });
		await session.send('read the introduction', []);
		session.answer('local-ask', 'once');
		expect(native.prompt).not.toHaveBeenCalled();
		expect(native.answer).not.toHaveBeenCalled();
		expect(local.prompt).toHaveBeenCalledWith([{ type: 'text', text: 'read the introduction' }]);
		expect(local.answer).toHaveBeenCalledWith('local-ask', 'once');
		await session.selectProvider('dsh');
		expect(local.close).toHaveBeenCalledOnce();
		expect(native.start).toHaveBeenCalledTimes(2);
	} finally {
		session.close();
		vi.unstubAllGlobals();
	}
});

it('sends nothing when Stop comes while the save before the turn is still running', async () => {
	const prompts: unknown[] = [];
	const bridge = {
		start: async () => ({ ok: true, agent: 'claude' }),
		prompt: async (blocks: unknown[]) => {
			prompts.push(blocks);
			return { ok: true, stopReason: 'end_turn', changes: [] };
		},
		cancel: () => {},
		onEvent: () => () => {}
	} as unknown as AcpBridge;
	let saved = () => {};
	const release = provideAgentHost({
		openCompareTab: () => {},
		openFile: () => {},
		writeText: async () => {},
		flushPendingSave: () => new Promise<void>((resolve) => (saved = resolve)),
		selection: () => null
	});
	const session = new AgentSession(() => bridge);
	await session.start('/p');
	session.receive({ type: 'state', state: 'ready' });
	const sent = session.send('rewrite the intro', []);
	session.cancel();
	saved();
	await sent;
	release();
	expect(prompts).toEqual([]);
	expect(session.state).toBe('ready');
});

it('stops the agent when Close Folder takes the workspace view down with its folder', async () => {
	const closed: string[] = [];
	(globalThis as { texpileAcp?: unknown }).texpileAcp = {
		start: async () => ({ ok: true, agent: 'claude' }),
		close: () => closed.push('/p'),
		onEvent: () => () => {}
	};
	workspaceRoot.current = '/p';
	await agentSession.start('/p');
	const app = mount(Harness, { target: document.body });
	flushSync();
	// the folder goes and the view with it, before the view's effects run again
	workspaceRoot.current = null;
	unmount(app);
	expect(closed).toEqual(['/p']);
});

it("keeps the agent's last count of the context, and forgets it with the chat", async () => {
	const bridge = {
		start: async () => ({ ok: true, agent: 'claude' }),
		openChat: async () => ({ ok: true }),
		onEvent: () => () => {}
	} as unknown as AcpBridge;
	const session = new AgentSession(() => bridge);
	await session.start('/p');
	session.receive({ type: 'state', state: 'ready' });
	expect(session.usage).toBeNull();
	session.receive({ type: 'update', update: { sessionUpdate: 'usage_update', used: 30_000, size: 200_000 } });
	session.receive({ type: 'update', update: { sessionUpdate: 'usage_update', used: 31_000, size: 0 } });
	expect(session.usage).toEqual({ used: 30_000, size: 200_000 });
	expect(session.items).toEqual([]);
	await session.openChat('older');
	expect(session.usage).toBeNull();
});
