// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { AgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import type { ConfigOption } from '$lib/ai/agentPanel/agentPanel.types';

const turnScopeMock = vi.hoisted(() => ({
	create: vi.fn()
}));

vi.mock('$lib/ai/agentPanel/turnScope', () => ({
	createTurnScope: turnScopeMock.create,
	noteTurnScopeAfterWrite: vi.fn()
}));

const cfg = (currentValue: string): ConfigOption => ({
	id: 'model',
	name: 'Model',
	category: 'model',
	currentValue,
	choices: [
		{ value: 'a', name: 'Model A' },
		{ value: 'b', name: 'Model B' }
	]
});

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
	turnScopeMock.create.mockReset();
	delete (globalThis as { texpileSession?: unknown }).texpileSession;
});

afterEach(() => {
	setLocale('en', { reload: false });
});

describe('AgentSession config and start contracts', () => {
	it('waits for setConfig response before adopting the value, and rolls back with a visible error on ok:false', async () => {
		let resolveSet!: (r: { ok: boolean; error?: string }) => void;
		const setConfig = vi.fn(() => new Promise<{ ok: boolean; error?: string }>((r) => (resolveSet = r)));
		const s = new AgentSession(() => makeBridge({ setConfig }));
		s.config = [cfg('a')];
		const p = s.setConfig('model', 'b');
		expect(s.config[0].currentValue).toBe('a');
		resolveSet({ ok: false, error: 'agent refused model' });
		await p;
		expect(s.config[0].currentValue).toBe('a');
		expect(s.items.some((i) => i.kind === 'error' && i.text.includes('agent refused model'))).toBe(true);
	});

	it('keeps config unchanged on setConfig rejection and updates on void success after it resolves', async () => {
		const bad = new AgentSession(() =>
			makeBridge({
				setConfig: vi.fn(async () => {
					throw new Error('IPC gone');
				})
			})
		);
		bad.config = [cfg('a')];
		await bad.setConfig('model', 'b');
		expect(bad.config[0].currentValue).toBe('a');
		expect(bad.items.at(-1)).toMatchObject({ kind: 'error' });

		let done!: () => void;
		const slow = new AgentSession(() => makeBridge({ setConfig: () => new Promise<void>((r) => (done = r)) }));
		slow.config = [cfg('a')];
		const pending = slow.setConfig('model', 'b');
		expect(slow.config[0].currentValue).toBe('a');
		done();
		await pending;
		expect(slow.config[0].currentValue).toBe('b');
	});

	it('adopts configOptions returned by the bridge and ignores a late response after a new conversation starts', async () => {
		let release!: (r: { ok: boolean }) => void;
		const setConfig = vi.fn(() => new Promise<{ ok: boolean }>((r) => (release = r)));
		const bridge = makeBridge({ setConfig });
		const s = new AgentSession(() => bridge);
		s.config = [cfg('a')];
		const p = s.setConfig('model', 'b');
		await s.start('/p', { fresh: true });
		release({ ok: false });
		await p;
		expect(s.items.some((i) => i.kind === 'error')).toBe(false);
		expect(s.config).toEqual([]);
	});

	it('handles closed start reason without corrupting AgentState, and surfaces failed/throw reasons in detail', async () => {
		const closed = new AgentSession(() => makeBridge({ start: vi.fn(async () => ({ ok: false as const, reason: 'closed' as const })) }));
		await closed.start('/p');
		expect(closed.state).toBe('idle');

		const failed = new AgentSession(() =>
			makeBridge({ start: vi.fn(async () => ({ ok: false as const, reason: 'failed' as const, error: 'review policy missing' })) })
		);
		await failed.start('/p');
		expect(failed.state).toBe('failed');
		expect(failed.detail).toBe('review policy missing');

		const thrown = new AgentSession(() =>
			makeBridge({
				start: vi.fn(async () => {
					throw new Error('socket hang up');
				})
			})
		);
		await thrown.start('/p');
		expect(thrown.state).toBe('failed');
		expect(thrown.detail).toBe('socket hang up');
	});

	it('uses main-reported cwd / fallback reason and MCP status events', async () => {
		const s = new AgentSession(() =>
			makeBridge({
				start: vi.fn(async () => ({
					ok: true as const,
					agent: 'dsh' as const,
					cwd: '/actual/paper',
					workspaceFallbackReason: 'custom dir missing'
				}))
			})
		);
		await s.start('/paper');
		expect(s.agentWorkspace).toBe('/actual/paper');
		expect(s.agentWorkspaceNote).toBe('custom dir missing');
		s.receive({ type: 'state', state: 'ready', mcp: { supported: false, configured: 2, active: 0, reason: 'no http mcp' } });
		expect(s.mcp).toEqual({ supported: false, configured: 2, active: 0, reason: 'no http mcp' });
	});

	it('catches listChats and openChat rejections and shows them instead of rejecting unhandled', async () => {
		let chatsCalls = 0;
		const s = new AgentSession(() =>
			makeBridge({
				chats: vi.fn(async () => {
					if (chatsCalls++ === 0) throw new Error('session/list unsupported');
					return [{ id: 'c1', title: 'First', updatedAt: null }];
				}),
				openChat: vi.fn(async () => {
					throw new Error('load failed');
				})
			})
		);
		await s.listChats();
		expect(s.chatsError).toContain('session/list unsupported');
		s.receive({ type: 'state', state: 'ready', history: true });
		await vi.waitFor(() => expect(s.chats.map((c) => c.id)).toEqual(['c1']));
		expect(s.chatsError).toBe('');
		s.receive({ type: 'state', state: 'ready' });
		await s.openChat('older');
		expect(s.items.at(-1)).toMatchObject({ kind: 'error', text: 'load failed' });
	});

	it('formats model switch errors with the model name and localized bridge reason across locales', async () => {
		const s = new AgentSession(() => makeBridge({ setConfig: vi.fn(async () => ({ ok: false, error: 'AI is disabled' })) }));
		s.config = [cfg('a')];
		await s.setConfig('model', 'b');
		expect(s.items.at(-1)).toMatchObject({
			kind: 'error',
			text: 'Could not switch Model: AI is disabled.'
		});

		setLocale('zh-Hans', { reload: false });
		await s.setConfig('model', 'b');
		expect(s.items.at(-1)).toMatchObject({
			kind: 'error',
			text: '切换 Model 失败：AI 未启用。'
		});

		setLocale('zh-Hant', { reload: false });
		expect(s.items.at(-1)).toMatchObject({ kind: 'error' });
	});

	it('localizes chat list, rename, remove and restore fallback errors', async () => {
		const s = new AgentSession(() =>
			makeBridge({
				chats: vi.fn(async () => ({ ok: false as const, error: '' })),
				renameChat: vi.fn(async () => ({ ok: false as const })),
				forgetChat: vi.fn(async () => ({ ok: false as const })),
				openChat: vi.fn(async () => ({ ok: false as const }))
			})
		);
		await s.listChats();
		expect(s.chatsError).toBe('Could not load the chat list');

		expect(await s.renameChat('c1', 'Title')).toBe('Could not rename the chat');
		expect(await s.forgetChat('c2')).toBe('Could not remove the chat');
		s.chat = 'current';
		expect(await s.forgetChat('current')).toBe('The current chat cannot be removed');

		s.state = 'ready';
		await s.openChat('c1');
		expect(s.chatError).toBe('Could not restore the previous chat');

		setLocale('zh-Hans', { reload: false });
		await s.listChats();
		expect(s.chatsError).toBe('历史列表读取失败');
		expect(await s.renameChat('c1', 'Title')).toBe('重命名失败');
		expect(await s.forgetChat('c2')).toBe('移除对话失败');
		s.state = 'ready';
		await s.openChat('c1');
		expect(s.chatError).toBe('历史会话恢复失败');

		setLocale('zh-Hant', { reload: false });
		expect(await s.renameChat('c1', 'Title')).toBe('重新命名失敗');
		s.state = 'ready';
		await s.openChat('c1');
		expect(s.chatError).toBe('歷史對話還原失敗');
	});

	it('localizes main-provided workspace fallback reasons and keeps unknown ones verbatim', async () => {
		const s = new AgentSession(() =>
			makeBridge({
				start: vi.fn(async () => ({
					ok: true as const,
					agent: 'dsh' as const,
					workspaceFallbackReason: 'custom agent workspace is missing or not a directory'
				}))
			})
		);
		await s.start('/paper');
		expect(s.agentWorkspaceNote).toBe('Custom agent workspace does not exist or is not a folder.');

		setLocale('zh-Hans', { reload: false });
		const zh = new AgentSession(() =>
			makeBridge({
				start: vi.fn(async () => ({
					ok: true as const,
					agent: 'dsh' as const,
					workspaceFallbackReason: 'custom agent workspace is missing or not a directory'
				}))
			})
		);
		await zh.start('/paper');
		expect(zh.agentWorkspaceNote).toBe('自定义代理工作区不存在或不是文件夹。');
	});

	it('uses only main-reported changes for non-native ACP and never arms a renderer turn scope', async () => {
		const s = new AgentSession(() =>
			makeBridge({
				prompt: vi.fn(async () => ({
					ok: true,
					stopReason: 'end_turn',
					changes: [{ path: '/p/other.typ', kind: 'modified' as const, before: 'x' }]
				}))
			})
		);
		await s.start('/p');
		s.receive({ type: 'state', state: 'ready' });
		await s.send('edit', [{ path: '/p/ch1.typ', lines: null }]);
		expect(turnScopeMock.create).not.toHaveBeenCalled();
		const changeItems = s.items.filter((i) => i.kind === 'changes');
		expect(changeItems).toHaveLength(1);
		expect(changeItems[0].kind === 'changes' && changeItems[0].files.map((f) => f.path)).toEqual(['/p/other.typ']);
	});
});

it('sends attached selected lines as an embedded resource block with line fragment and text', async () => {
	const prompt = vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] }));
	const s = new AgentSession(() => makeBridge({ prompt }));
	await s.start('/p');
	s.receive({ type: 'state', state: 'ready' });
	await s.send('improve', [{ path: '/p/ch1.typ', lines: { first: 2, last: 3, text: 'selected words' } }]);
	const blocks = (prompt as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{ type: string; resource?: { uri: string; text: string } }>;
	const resource = blocks.find((b) => b.type === 'resource');
	expect(resource?.resource?.text).toBe('selected words');
	expect(resource?.resource?.uri).toMatch(/ch1\.typ#L2:3$/);
});
