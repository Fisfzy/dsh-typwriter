// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import type { AcpEvent, ChatInfo, ConfigOption } from '$lib/ai/agentPanel/agentPanel.types';

vi.mock('$lib/ai/agentPanel/turnScope', () => ({
	createTurnScope: vi.fn(),
	noteTurnScopeAfterWrite: vi.fn()
}));

function cfg(currentValue: string, id = 'model'): ConfigOption {
	return {
		id,
		name: id === 'model' ? 'Model' : 'Mode',
		category: id === 'model' ? 'model' : 'mode',
		currentValue,
		choices: [
			{ value: 'a', name: 'Choice A' },
			{ value: 'b', name: 'Choice B' },
			{ value: 'c', name: 'Choice C' },
			{ value: 'd', name: 'Choice D' },
			...(id === 'mode' ? [{ value: 'mode-a', name: 'Mode A' }] : [])
		]
	};
}

function rawCfg(currentValue: string, id = 'model'): unknown {
	const c = cfg(currentValue, id);
	return { type: 'select', id: c.id, name: c.name, category: c.category, currentValue: c.currentValue, options: c.choices };
}

function makeBridge(over: Partial<AcpBridge> = {}): AcpBridge {
	return {
		detect: vi.fn(async () => ({})),
		start: vi.fn(async () => ({ ok: true as const, agent: 'codex' as const })),
		prompt: vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] })),
		cancel: () => {},
		answer: () => {},
		setConfig: vi.fn(async () => {}),
		chats: vi.fn(async () => []),
		openChat: vi.fn(async () => ({ ok: true })),
		close: () => {},
		onEvent: () => () => {},
		...over
	};
}

beforeEach(() => {
	delete (globalThis as { texpileSession?: unknown }).texpileSession;
});

describe('AgentSession serial config writes', () => {
	it('submits the same option one at a time: B succeeds then C fails and rolls back to B, not A', async () => {
		const calls: Array<{ value: string; resolve: (r: unknown) => void }> = [];
		const setConfig = vi.fn((_id: string, value: string) => new Promise<unknown>((resolve) => calls.push({ value, resolve })));
		const s = new AgentSession(() => makeBridge({ setConfig: setConfig as AcpBridge['setConfig'] }));
		s.config = [cfg('a')];

		const pb = s.setConfig('model', 'b');
		const pc = s.setConfig('model', 'c');
		expect(calls.map((c) => c.value)).toEqual(['b']);
		expect(s.config[0].currentValue).toBe('a');
		expect(s.configSwitching.model).toBe('c');

		calls[0].resolve({ ok: true, configOptions: [rawCfg('b'), rawCfg('m1', 'mode')] });
		await pb;
		expect(s.config.find((o) => o.id === 'model')?.currentValue).toBe('b');
		expect(calls.map((c) => c.value)).toEqual(['b', 'c']);

		calls[1].resolve({ ok: false, error: 'model C refused', configOptions: [rawCfg('b')] });
		await pc;
		expect(s.config.find((o) => o.id === 'model')?.currentValue).toBe('b');
		expect(s.configSwitching).toEqual({});
		expect(s.configErrors.model).toBe('model C refused');
		expect(s.items.some((i) => i.kind === 'error' && i.text.includes('model C refused'))).toBe(true);
	});

	it('keeps only the last queued value when C and then D arrive before B finishes', async () => {
		const calls: Array<{ value: string; resolve: (r: unknown) => void }> = [];
		const setConfig = vi.fn((_id: string, value: string) => new Promise<unknown>((resolve) => calls.push({ value, resolve })));
		const s = new AgentSession(() => makeBridge({ setConfig: setConfig as AcpBridge['setConfig'] }));
		s.config = [cfg('a')];

		const pb = s.setConfig('model', 'b');
		const pc = s.setConfig('model', 'c');
		const pd = s.setConfig('model', 'd');
		calls[0].resolve({ ok: true, configOptions: [rawCfg('b')] });
		await Promise.all([pb, pc]);
		expect(calls.map((c) => c.value)).toEqual(['b', 'd']);
		calls[1].resolve({ ok: true, configOptions: [rawCfg('d')] });
		await pd;
		expect(s.config[0].currentValue).toBe('d');
	});

	it('uses full configOptions from main and syncs config_option_update into confirmed state', async () => {
		const setConfig = vi
			.fn()
			.mockResolvedValueOnce({ ok: true, configOptions: [rawCfg('b'), rawCfg('mode-a', 'mode')] })
			.mockRejectedValueOnce(new Error('IPC down'));
		const s = new AgentSession(() => makeBridge({ setConfig: setConfig as AcpBridge['setConfig'] }));
		s.config = [cfg('a'), cfg('mode-x', 'mode')];
		await s.setConfig('model', 'b');
		expect(s.config.find((o) => o.id === 'mode')?.currentValue).toBe('mode-a');

		s.receive({
			type: 'update',
			update: { sessionUpdate: 'config_option_update', configOptions: [rawCfg('c'), rawCfg('mode-a', 'mode')] }
		});
		expect(s.config[0].currentValue).toBe('c');
		await s.setConfig('model', 'b');
		expect(s.config[0].currentValue).toBe('c');
	});

	it('discards queued and in-flight config work when a new session or openChat begins', async () => {
		let release!: (r: unknown) => void;
		const setConfig = vi.fn(() => new Promise<unknown>((r) => (release = r)));
		const openChat = vi.fn(async () => ({ ok: true as const }));
		const s = new AgentSession(() => makeBridge({ setConfig: setConfig as AcpBridge['setConfig'], openChat }));
		s.receive({ type: 'state', state: 'ready', chat: 'cur' });
		s.config = [cfg('a')];
		const pending = s.setConfig('model', 'b');
		const opening = s.openChat('next');
		release({ ok: false, error: 'late rejection from old chat' });
		await Promise.all([pending, opening]);
		expect(s.items.some((i) => i.kind === 'error' && i.text.includes('late rejection'))).toBe(false);
		expect(s.configSwitching).toEqual({});
	});
});

describe('AgentSession history list and temporary replay', () => {
	const chat = (id: string): ChatInfo => ({ id, title: id, updatedAt: null });

	it('distinguishes an empty success from a failed load, keeps last good chats, and ignores stale requests', async () => {
		let call = 0;
		const deferreds: Array<{ resolve: (r: unknown) => void; reject: (e: unknown) => void }> = [];
		const chats = vi.fn(() => {
			const { promise, resolve, reject } = Promise.withResolvers<unknown>();
			deferreds[call++] = { resolve, reject };
			return promise;
		});
		const s = new AgentSession(() => makeBridge({ chats: chats as unknown as AcpBridge['chats'] }));

		const first = s.listChats();
		deferreds[0].resolve({ ok: true, chats: [] });
		await first;
		expect(s.chats).toEqual([]);
		expect(s.chatsError).toBe('');

		const failedFirst = s.listChats();
		deferreds[1].reject(new Error('permission denied'));
		await failedFirst;
		expect(s.chatsError).toContain('permission denied');
		expect(s.chats).toEqual([]);

		const okLoad = s.listChats();
		deferreds[2].resolve([chat('c1')]);
		await okLoad;
		expect(s.chats.map((c) => c.id)).toEqual(['c1']);
		expect(s.chatsError).toBe('');

		const older = s.listChats();
		const newer = s.listChats();
		deferreds[4].resolve({ ok: false, error: 'newer failure' });
		await newer;
		deferreds[3].resolve({ ok: true, chats: [chat('stale')] });
		await older;
		expect(s.chats.map((c) => c.id)).toEqual(['c1']);
		expect(s.chatsError).toBe('newer failure');
		expect(s.chatsLoading).toBe(false);
	});

	it('stages replay without clearing original conversation and commits atomically on success', async () => {
		let emit: ((e: AcpEvent) => void) | null = null;
		let finishOpen!: (r: { ok: boolean; error?: string }) => void;
		const openChat = vi.fn(
			() =>
				new Promise<{ ok: boolean; error?: string }>((resolve) => {
					finishOpen = resolve;
					emit?.({ type: 'state', state: 'starting' });
					emit?.({ type: 'update', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'LOADED_USER' } } });
					emit?.({ type: 'update', update: { sessionUpdate: 'config_option_update', configOptions: [rawCfg('d')] } });
				})
		);
		const prompt = vi.fn(async () => ({ ok: true, changes: [] }));
		const s = new AgentSession(() => makeBridge({ openChat, prompt, onEvent: (cb) => ((emit = cb), () => {}) }));
		await s.start('/p');
		s.receive({ type: 'state', state: 'ready', chat: 'current', configOptions: [rawCfg('a')] });
		s.receive({ type: 'update', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'ORIGINAL_TEXT' } } });
		s.receive({ type: 'update', update: { sessionUpdate: 'usage_update', used: 10, size: 100 } });
		s.asks = [{ id: 'ask-1', title: 'Allow', options: [] }];

		const opening = s.openChat('loaded');
		expect(s.chatLoading).toBe(true);
		expect(s.state).toBe('ready');
		expect(s.chat).toBe('current');
		expect(s.items.some((i) => i.kind === 'user' && i.text === 'ORIGINAL_TEXT')).toBe(true);
		expect(s.items.some((i) => 'text' in i && i.text.includes('LOADED_USER'))).toBe(false);
		expect(s.config[0].currentValue).toBe('a');
		expect(s.usage).toEqual({ used: 10, size: 100 });
		expect(s.asks).toHaveLength(1);

		await s.send('blocked during replay', []);
		await s.openChat('another');
		expect(prompt).not.toHaveBeenCalled();
		expect(openChat).toHaveBeenCalledTimes(1);

		finishOpen({ ok: true });
		await opening;
		expect(s.chatLoading).toBe(false);
		expect(s.chat).toBe('loaded');
		expect(s.items.some((i) => 'text' in i && i.text.includes('LOADED_USER'))).toBe(true);
		expect(s.items.some((i) => 'text' in i && i.text.includes('ORIGINAL_TEXT'))).toBe(false);
		expect(s.config[0].currentValue).toBe('d');
		expect(s.asks).toEqual([]);
	});

	it('drops partial replay and keeps original messages, config, usage, chat and permissions on failure', async () => {
		let emit: ((e: AcpEvent) => void) | null = null;
		const openChat = vi.fn(async () => {
			emit?.({ type: 'state', state: 'starting' });
			emit?.({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PARTIAL_ONLY' } } });
			throw new Error('session/load rejected');
		});
		const s = new AgentSession(() => makeBridge({ openChat, onEvent: (cb) => ((emit = cb), () => {}) }));
		await s.start('/p');
		s.receive({ type: 'state', state: 'ready', chat: 'keep-me', configOptions: [rawCfg('a')] });
		s.receive({ type: 'update', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'KEEP_ORIGINAL' } } });
		s.receive({ type: 'update', update: { sessionUpdate: 'usage_update', used: 20, size: 100 } });
		s.asks = [{ id: 'ask-keep', title: 'Keep', options: [] }];

		await s.openChat('broken');
		expect(s.chatLoading).toBe(false);
		expect(s.chat).toBe('keep-me');
		expect(s.state).toBe('ready');
		expect(s.config[0].currentValue).toBe('a');
		expect(s.usage).toEqual({ used: 20, size: 100 });
		expect(s.asks.map((a) => a.id)).toEqual(['ask-keep']);
		expect(s.items.some((i) => 'text' in i && i.text.includes('KEEP_ORIGINAL'))).toBe(true);
		expect(s.items.some((i) => 'text' in i && i.text.includes('PARTIAL_ONLY'))).toBe(false);
		expect(s.chatError).toBe('session/load rejected');
	});
});
