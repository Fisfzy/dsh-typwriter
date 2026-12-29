// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { ModelMenuState } from '$lib/ai/agentPanel/ui/box/modelMenuState.svelte';
import type { ChatInfo, ConfigOption, PanelAgent } from '$lib/ai/agentPanel/agentPanel.types';
import type { ModelEntry, ModelSelection, NativeSessionApi } from '$lib/ai/agentPanel/sessionModel';

function cfg(id: string, category: string): ConfigOption {
	return { id, name: id, category, currentValue: 'm1', choices: [{ value: 'm1', name: 'M1' }] };
}

const models: ModelEntry[] = [
	{ provider: 'p1', id: 'm1', name: 'Model One', contextWindow: null, efforts: ['low', 'high'] },
	{ provider: 'p1', id: 'm2', name: 'Model Two', contextWindow: null, efforts: ['low', 'high'] }
];

const infoResult = {
	ok: true,
	models,
	current: { provider: 'p1', model: 'm1', reasoningEffort: 'low' },
	efforts: ['low', 'high']
};

function setup(opts?: { agent?: PanelAgent | null; native?: boolean; config?: ConfigOption[]; nativeSession?: NativeSessionApi }) {
	const modelInfo = vi.fn(async () => infoResult);
	const setModel = vi.fn(async () => ({ ok: true, current: infoResult.current }));
	(window as unknown as { texpileAgent?: unknown }).texpileAgent = { modelInfo, setModel };
	let agent = opts?.agent ?? null;
	let config = opts?.config ?? [];
	const nativeSession = opts?.nativeSession ?? { modelCatalog: vi.fn(async () => ({ default: infoResult.current, groups: [] })) };
	const menu = new ModelMenuState({
		nativeSession: () => nativeSession,
		currentChat: () => undefined,
		sessionId: () => 'chat-1',
		config: () => config,
		agent: () => agent,
		native: () => opts?.native ?? false
	});
	return {
		menu,
		modelInfo,
		setModel,
		nativeSession,
		setAgent: (next: PanelAgent | null) => (agent = next),
		setConfig: (next: ConfigOption[]) => (config = next)
	};
}

beforeEach(() => {
	delete (window as unknown as { texpileSession?: unknown }).texpileSession;
});

afterEach(() => {
	setLocale('en', { reload: false });
	delete (window as unknown as { texpileAgent?: unknown }).texpileAgent;
});

describe('ModelMenuState identity and capability isolation', () => {
	it('never reads or writes DSH catalog for a non-DSH ACP agent without config options', async () => {
		const t = setup({ agent: 'codex', config: [] });
		t.menu.load();
		await Promise.resolve();
		expect(t.modelInfo).not.toHaveBeenCalled();
		expect(t.nativeSession.modelCatalog).not.toHaveBeenCalled();
		expect(t.menu.modelData).toBeNull();
		expect(t.menu.showModelMenu).toBe(false);
		expect(t.menu.showEffortMenu).toBe(false);
		await t.menu.applyModel({ model: 'm2' });
		expect(t.setModel).not.toHaveBeenCalled();
	});

	it('never reads or writes DSH catalog while agent identity is unconfirmed', async () => {
		const t = setup({ agent: null });
		t.menu.load();
		await t.menu.applyModel({ reasoningEffort: 'high' });
		expect(t.modelInfo).not.toHaveBeenCalled();
		expect(t.setModel).not.toHaveBeenCalled();
	});

	it('uses native modelCatalog and native selectModel only for native DSH', async () => {
		const selectModel = vi.fn(async (_id: string, patch: Partial<ModelSelection>) => ({
			selected: { ...infoResult.current, model: patch.model ?? 'm1' }
		}));
		const nativeSession: NativeSessionApi = {
			modelCatalog: vi.fn(async () => ({
				default: infoResult.current,
				groups: [
					{
						id: 'p1',
						models: [
							{ id: 'm1', name: 'Model One' },
							{ id: 'm2', name: 'Model Two' }
						]
					}
				]
			})),
			selectModel
		};
		const t = setup({ native: true, nativeSession });
		t.menu.load();
		await vi.waitFor(() => expect(t.menu.modelData?.models).toHaveLength(2));
		expect(t.modelInfo).not.toHaveBeenCalled();
		await t.menu.applyModel({ model: 'm2' });
		expect(selectModel).toHaveBeenCalledWith('chat-1', { model: 'm2' });
		expect(t.setModel).not.toHaveBeenCalled();
	});

	it('DSH ACP prefers ACP configOptions and only loads/applies fallback for missing fields', async () => {
		const onlyModel = setup({ agent: 'dsh', config: [cfg('model', 'model')] });
		onlyModel.menu.load();
		await vi.waitFor(() => expect(onlyModel.menu.modelData).not.toBeNull());
		expect(onlyModel.menu.showModelMenu).toBe(false);
		expect(onlyModel.menu.showEffortMenu).toBe(true);
		await onlyModel.menu.applyModel({ model: 'm2' });
		expect(onlyModel.setModel).not.toHaveBeenCalled();
		await onlyModel.menu.applyModel({ reasoningEffort: 'high' });
		expect(onlyModel.setModel).toHaveBeenCalledTimes(1);

		const both = setup({ agent: 'dsh', config: [cfg('model', 'model'), cfg('thought_level', 'thought_level')] });
		both.menu.load();
		await Promise.resolve();
		expect(both.modelInfo).not.toHaveBeenCalled();
		expect(both.menu.modelError).toBe('');
		expect(both.menu.showModelMenu).toBe(false);
		expect(both.menu.showEffortMenu).toBe(false);
	});

	it('ignores a late DSH catalog result after the running agent changes', async () => {
		let release!: (r: typeof infoResult) => void;
		const modelInfo = vi.fn(() => new Promise<typeof infoResult>((r) => (release = r)));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { modelInfo, setModel: vi.fn() };
		let agent: PanelAgent | null = 'dsh';
		const menu = new ModelMenuState({
			nativeSession: () => undefined,
			currentChat: () => undefined,
			sessionId: () => 'chat-1',
			config: () => [],
			agent: () => agent,
			native: () => false
		});
		menu.load();
		expect(modelInfo).toHaveBeenCalledTimes(1);
		agent = 'claude';
		menu.load();
		release(infoResult);
		await Promise.resolve();
		await Promise.resolve();
		expect(menu.modelData).toBeNull();
		expect(menu.loading).toBe(false);
	});

	it('serializes DSH fallback writes and keeps the last confirmed model when a later write fails', async () => {
		const calls: Array<{ value: string; resolve: (r: unknown) => void }> = [];
		const setModel = vi.fn(
			(selection: { model?: string }) => new Promise<unknown>((resolve) => calls.push({ value: selection.model ?? '', resolve }))
		);
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			modelInfo: vi.fn(async () => infoResult),
			setModel
		};
		const menu = new ModelMenuState({
			nativeSession: () => undefined,
			currentChat: () => undefined,
			sessionId: () => 'chat-1',
			config: () => [],
			agent: () => 'dsh',
			native: () => false
		});
		menu.load();
		await vi.waitFor(() => expect(menu.modelData).not.toBeNull());

		const p1 = menu.applyModel({ model: 'm2' });
		const p2 = menu.applyModel({ model: 'm3' });
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		calls[0].resolve({ ok: true, current: { ...infoResult.current, model: 'm2' } });
		await p1;
		await vi.waitFor(() => expect(calls).toHaveLength(2));
		expect(menu.modelData?.current.model).toBe('m2');

		calls[1].resolve({ ok: false, error: 'host refused m3' });
		await p2;
		expect(menu.modelData?.current.model).toBe('m2');
		expect(menu.modelError).toBe('host refused m3');
		expect(menu.switching).toBe(false);
	});

	it('localizes catalog errors, effort labels and status bar strings at read time', async () => {
		const t = setup({ native: true });
		await t.menu.loadAgentModelInfo();
		expect(t.menu.currentModelLabel).toBe('p1 · Model One');
		expect(t.menu.effortGroups[0].label).toBe('Reasoning effort');
		expect(t.menu.effortGroups[0].options[0].label).toBe('Default (follow model)');
		expect(t.menu.currentEffortLabel).toBe('Thinking: Low');
		expect(t.menu.currentEfforts.map((o) => o.label)).toEqual(['Low', 'High']);

		setLocale('zh-Hans', { reload: false });
		expect(t.menu.effortGroups[0].label).toBe('思考强度');
		expect(t.menu.effortGroups[0].options[0].label).toBe('默认（跟随模型）');
		expect(t.menu.currentEffortLabel).toBe('思考 低');

		setLocale('zh-Hant', { reload: false });
		expect(t.menu.currentEffortLabel).toBe('思考 低');
		expect(t.menu.effortGroups[0].options[0].label).toBe('預設（跟隨模型）');

		setLocale('en', { reload: false });
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			modelInfo: vi.fn(async () => ({ ok: false, error: 'AI is disabled' }))
		};
		const failed = new ModelMenuState({
			nativeSession: () => undefined,
			currentChat: () => undefined,
			sessionId: () => 'chat-1',
			config: () => [],
			agent: () => 'dsh',
			native: () => false
		});
		expect(await failed.loadAgentModelInfo()).toBe(false);
		expect(failed.modelError).toBe('AI is disabled.');

		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			modelInfo: vi.fn(async () => ({ ok: false }))
		};
		expect(await failed.loadAgentModelInfo()).toBe(false);
		expect(failed.modelError).toBe('Could not load the model catalog');

		setLocale('zh-Hant', { reload: false });
		expect(await failed.loadAgentModelInfo()).toBe(false);
		expect(failed.modelError).toBe('模型目錄讀取失敗');
	});

	it('localizes status bar chat-runs-on text with agent and model interpolation', async () => {
		let chat: ChatInfo | undefined = { id: 'c1', title: 'c1', updatedAt: null, launched: true, agent: 'p0', model: 'old' };
		const t = setup({ native: true });
		const menu = new ModelMenuState({
			nativeSession: () => t.nativeSession,
			currentChat: () => chat,
			sessionId: () => 'chat-1',
			config: () => [],
			agent: () => null,
			native: () => true
		});
		await menu.loadAgentModelInfo();
		expect(menu.chatRunsOn).toContain('p0 · old');

		chat = { ...chat, agent: undefined };
		expect(menu.chatRunsOn).toBe('The launch model for this chat was not recorded; model selection only applies to new chats');

		chat = { id: 'c1', title: 'c1', updatedAt: null, launched: true, agent: 'p1', model: 'm1', reasoningEffort: 'high' };
		expect(menu.chatRunsOn).toBe('This chat still uses p1 · Model One; the model selected above applies to new chats');

		setLocale('zh-Hans', { reload: false });
		expect(menu.chatRunsOn).toBe('本对话仍使用 p1 · Model One；上面的模型选择从新对话开始生效');
	});
});
