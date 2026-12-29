// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { modelCapability, modelOptionGroups, updateSessionModel } from '$lib/ai/agentPanel/sessionModel';
import type { ConfigOption } from '$lib/ai/agentPanel/agentPanel.types';
import type { ModelEntry } from '$lib/ai/agentPanel/sessionModel';

const cur = { provider: 'p1', model: 'm1', reasoningEffort: 'low' };

afterEach(() => {
	setLocale('en', { reload: false });
	delete (window as unknown as { texpileAgent?: unknown }).texpileAgent;
});

describe('updateSessionModel', () => {
	it('passes full merged selection to texpileAgent.setModel for a confirmed DSH fallback and returns current', async () => {
		const setModel = vi.fn(async () => ({ ok: true, current: { ...cur, reasoningEffort: 'high' } }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { setModel };
		const r = await updateSessionModel({ agent: 'dsh', current: cur, patch: { reasoningEffort: 'high' }, sessionId: 's1', launched: true });
		expect(setModel).toHaveBeenCalledWith({ provider: 'p1', model: 'm1', reasoningEffort: 'high' });
		expect(r).toEqual({ ok: true, current: { ...cur, reasoningEffort: 'high' } });
	});

	it('returns real host error when setModel resolves ok:false or rejects, without swallowing', async () => {
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			setModel: vi.fn(async () => ({ ok: false, error: 'provider and model are required' }))
		};
		expect(await updateSessionModel({ agent: 'dsh', current: cur, patch: { reasoningEffort: 'high' } })).toEqual({
			ok: false,
			error: 'Provider and model are required.'
		});

		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			setModel: vi.fn(async () => {
				throw new Error('EACCES settings.json');
			})
		};
		expect(await updateSessionModel({ agent: 'dsh', current: cur, patch: { reasoningEffort: 'high' } })).toEqual({
			ok: false,
			error: 'EACCES settings.json'
		});
	});

	it('reports unsupported host when setModel is absent', async () => {
		const r = await updateSessionModel({ agent: 'dsh', current: cur, patch: { model: 'm2' } });
		expect(r.ok).toBe(false);
	});

	it('keeps a launched chat off selectModel on DSH, and lets Orca take it and report what became of it', async () => {
		const setModel = vi.fn(async () => ({ ok: true, current: cur }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { setModel };
		const selectSessionModel = vi.fn(async () => ({
			selected: { provider: 'p2', model: null, reasoningEffort: null },
			switchedAgentOnLiveSession: true,
			previousAgent: 'p1',
			newAgent: 'p2',
			nextSessionId: 'draft-2'
		}));
		const base = {
			agent: 'dsh' as const,
			native: true,
			current: cur,
			patch: { provider: 'p2' },
			sessionId: 'draft-1',
			launched: true,
			selectSessionModel
		};
		// DSH's host would change the launched chat's own model: there only the default moves
		const dsh = await updateSessionModel(base);
		expect(dsh).toEqual({ ok: true, current: cur });
		expect(selectSessionModel).not.toHaveBeenCalled();
		expect(setModel).toHaveBeenCalledWith({ ...cur, provider: 'p2' });
		// Orca's host starts a new conversation for the other agent and says which: its whole report comes back
		const orca = await updateSessionModel({ ...base, liveChatSelect: true });
		expect(orca).toEqual({
			ok: true,
			current: { provider: 'p2', model: null, reasoningEffort: null },
			switchedAgentOnLiveSession: true,
			previousAgent: 'p1',
			newAgent: 'p2',
			nextSessionId: 'draft-2'
		});
		expect(selectSessionModel).toHaveBeenCalledWith('draft-1', { provider: 'p2' });
	});

	it('blocks DSH default model writes for unconfirmed identity and non-DSH ACP', async () => {
		const setModel = vi.fn(async () => ({ ok: true, current: cur }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { setModel };
		expect((await updateSessionModel({ agent: null, current: cur, patch: { model: 'm2' } })).ok).toBe(false);
		expect((await updateSessionModel({ agent: 'codex', current: cur, patch: { model: 'm2' } })).ok).toBe(false);
		expect((await updateSessionModel({ agent: 'custom', current: cur, patch: { reasoningEffort: 'high' } })).ok).toBe(false);
		expect(setModel).not.toHaveBeenCalled();
	});

	it('does not write ACP-owned fields through the DSH default-model fallback', async () => {
		const setModel = vi.fn(async () => ({ ok: true, current: cur }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { setModel };
		const blockedModel = await updateSessionModel({
			agent: 'dsh',
			hasAcpModel: true,
			hasAcpEffort: false,
			current: cur,
			patch: { model: 'm2' }
		});
		expect(blockedModel.ok).toBe(false);
		const onlyEffort = await updateSessionModel({
			agent: 'dsh',
			hasAcpModel: true,
			hasAcpEffort: false,
			current: cur,
			patch: { reasoningEffort: 'high' }
		});
		expect(onlyEffort.ok).toBe(true);
		expect(setModel).toHaveBeenCalledTimes(1);
	});

	it('uses localized more-models label and plain ASCII count parentheses', () => {
		const many: ModelEntry[] = Array.from({ length: 10 }, (_, i) => ({
			provider: 'p1',
			id: `m${i}`,
			name: `Model ${i}`,
			contextWindow: null,
			efforts: null
		}));
		const [group] = modelOptionGroups(many);
		expect(group.label).toBe('p1(10)');
		expect(group.more?.label).toBe('More models');

		setLocale('zh-Hans', { reload: false });
		expect(modelOptionGroups(many)[0].more?.label).toBe('更多模型');
	});

	it('localizes the seven model update guard errors and bridge fallback at call time', async () => {
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { setModel: vi.fn(async () => ({ ok: false })) };
		const unknown = await updateSessionModel({ agent: null, current: cur, patch: { model: 'm2' } });
		expect(unknown).toEqual({
			ok: false,
			error: 'The current agent identity is not confirmed yet, so the DSH default model cannot be changed'
		});
		const other = await updateSessionModel({ agent: 'codex', current: cur, patch: { model: 'm2' } });
		expect(other.ok === false && other.error).toBe('The current agent is not DSH, so the DSH default model cannot be changed');
		const rejected = await updateSessionModel({ agent: 'dsh', current: cur, patch: { reasoningEffort: 'high' } });
		expect(rejected).toEqual({ ok: false, error: 'The model switch request was rejected by the host' });

		setLocale('zh-Hans', { reload: false });
		expect(await updateSessionModel({ agent: null, current: cur, patch: { model: 'm2' } })).toEqual({
			ok: false,
			error: '当前 Agent 身份尚未确认，不能修改 DSH 默认模型'
		});
		expect(await updateSessionModel({ agent: 'dsh', current: cur, patch: { reasoningEffort: 'high' } })).toEqual({
			ok: false,
			error: '模型切换请求被宿主拒绝'
		});

		setLocale('zh-Hant', { reload: false });
		expect(await updateSessionModel({ agent: 'codex', current: cur, patch: { model: 'm2' } })).toEqual({
			ok: false,
			error: '目前 Agent 不是 DSH，無法修改 DSH 預設模型'
		});
	});
});

describe('modelCapability', () => {
	const modelCfg: ConfigOption = { id: 'model', name: 'Model', category: 'model', currentValue: 'm', choices: [] };
	const effortCfg: ConfigOption = { id: 'thought_level', name: 'Effort', category: 'thought_level', currentValue: 'low', choices: [] };

	it('follows running agent identity rather than display name, preference or model provider', () => {
		expect(modelCapability(null, false, [modelCfg]).kind).toBe('unknown');
		expect(modelCapability('custom', false, []).kind).toBe('other-acp');
		expect(modelCapability('codex', false, [modelCfg]).showModelMenu).toBe(false);
		expect(modelCapability('dsh', false, [modelCfg, effortCfg]).canLoadDshCatalog).toBe(false);
		expect(modelCapability('dsh', false, [modelCfg])).toMatchObject({ showModelMenu: false, showEffortMenu: true });
		expect(modelCapability('dsh', false, [effortCfg])).toMatchObject({ showModelMenu: true, showEffortMenu: false });
		expect(modelCapability('claude', true, [modelCfg]).kind).toBe('native-dsh');
	});
});
