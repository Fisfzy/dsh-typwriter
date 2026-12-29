// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { announceAgentSelected, inOrca, orcaAgentName, shareAgentSession } from '$lib/ai/agentPanel/orcaAgent';
import { ModelMenuState } from '$lib/ai/agentPanel/ui/box/modelMenuState.svelte';
import type { ChatInfo } from '$lib/ai/agentPanel/agentPanel.types';
import type { ModelSelection, NativeSessionApi } from '$lib/ai/agentPanel/sessionModel';

type Win = Window & {
	__TEXPILE_BOOTSTRAP__?: { orcaTheme?: string | null };
	__twHandled?: boolean;
	__TYPWRITER_ACTIVE_AGENT_NAME__?: string;
	__TYPWRITER_AGENT_SESSION__?: unknown;
	texpileSession?: NativeSessionApi;
	texpileAgent?: unknown;
};
const win = window as Win;

const current: ModelSelection = { provider: 'claude', model: 'default', reasoningEffort: null };

function catalog(): NativeSessionApi['modelCatalog'] {
	return async () => ({
		default: current,
		groups: [
			{ id: 'claude', name: 'Claude Code', models: [{ id: 'default', name: 'Claude Code (Default)' }] },
			{ id: 'codex', name: 'Codex', models: [{ id: 'default', name: 'Codex (Default)' }] }
		]
	});
}

function launchedChat(): ChatInfo {
	return { id: 'draft-1', title: 'Methods', updatedAt: null, agent: 'claude', model: 'default', reasoningEffort: null, launched: true };
}

function insideOrca(): void {
	win.__TEXPILE_BOOTSTRAP__ = { orcaTheme: null };
}

beforeEach(() => {
	delete win.__TEXPILE_BOOTSTRAP__;
	delete win.__TYPWRITER_ACTIVE_AGENT_NAME__;
	delete win.__TYPWRITER_AGENT_SESSION__;
	delete win.texpileSession;
	delete win.texpileAgent;
});

afterEach(() => {
	setLocale('en', { reload: false });
	delete win.__TEXPILE_BOOTSTRAP__;
	delete win.__TYPWRITER_ACTIVE_AGENT_NAME__;
	delete win.__TYPWRITER_AGENT_SESSION__;
	delete win.texpileSession;
	delete win.texpileAgent;
});

describe('orcaAgent: what the panel shares with the Orca shim', () => {
	it('tells Orca by the bootstrap its host injects, and names the native session accordingly', () => {
		expect(inOrca()).toBe(false);
		expect(orcaAgentName()).toBe('DeepSeek Harness');
		insideOrca();
		expect(inOrca()).toBe(true);
		expect(orcaAgentName()).toBe('Orca Agent');
		// the name the shim writes for the agent Orca picked
		win.__TYPWRITER_ACTIVE_AGENT_NAME__ = 'Claude Code';
		expect(orcaAgentName()).toBe('Claude Code');
	});

	it('announces a pick to the shim as typwriter:agent-selected with what it did, and names the agent', () => {
		insideOrca();
		const seen: unknown[] = [];
		window.addEventListener('typwriter:agent-selected', (e) => seen.push((e as CustomEvent).detail));
		announceAgentSelected('Codex', {
			selected: { provider: 'codex', model: null, reasoningEffort: null },
			switchedAgentOnLiveSession: true,
			nextSessionId: 'draft-2'
		});
		expect(win.__TYPWRITER_ACTIVE_AGENT_NAME__).toBe('Codex');
		expect(seen).toEqual([
			{ selected: { provider: 'codex', model: null, reasoningEffort: null }, switchedAgentOnLiveSession: true, nextSessionId: 'draft-2' }
		]);
	});

	it('puts the panel conversation where the shim reaches it: chat, agent, name, openChat', () => {
		const session = { chat: 'draft-1', agent: 'dsh', name: '', openChat: vi.fn(async () => {}) };
		shareAgentSession(session);
		const shared = win.__TYPWRITER_AGENT_SESSION__ as typeof session;
		expect(shared).toBe(session);
		expect(shared.chat).toBe('draft-1');
		// the shim pushes the agent name in itself: the panel title follows it
		shared.name = 'Codex';
		expect(session.name).toBe('Codex');
	});
});

describe('ModelMenuState inside Orca: the shim pill hands a switch to the panel', () => {
	it('takes the switch, marks the event for the shim, and follows into the conversation Orca started', async () => {
		insideOrca();
		const selectModel = vi.fn(async () => ({
			selected: { provider: 'codex', model: 'default', reasoningEffort: null },
			switchedAgentOnLiveSession: true,
			previousAgent: 'claude',
			newAgent: 'codex',
			nextSessionId: 'draft-2'
		}));
		win.texpileSession = { modelCatalog: catalog(), selectModel } as NativeSessionApi;
		const openChat = vi.fn(async () => {});
		const announced: unknown[] = [];
		window.addEventListener('typwriter:agent-selected', (e) => announced.push((e as CustomEvent).detail));
		const menu = new ModelMenuState({
			nativeSession: () => win.texpileSession,
			currentChat: () => launchedChat(),
			sessionId: () => 'draft-1',
			config: () => [],
			agent: () => 'dsh',
			native: () => true,
			openChat
		});
		const undo = menu.listenExternalSelect();
		menu.load();
		await vi.waitFor(() => expect(menu.modelData).not.toBeNull());
		expect(menu.currentModelLabel).toBe('Claude Code');

		const pillSwitch = new CustomEvent('typwriter:external-select-agent', { detail: { provider: 'codex' } });
		window.dispatchEvent(pillSwitch);
		expect((pillSwitch as Event & { __twHandled?: boolean }).__twHandled).toBe(true);
		await vi.waitFor(() => expect(openChat).toHaveBeenCalledWith('draft-2'));
		// another agent without a model of its own: the host starts that agent's default
		expect(selectModel).toHaveBeenCalledWith('draft-1', { provider: 'codex' });
		expect(announced).toEqual([
			{
				selected: { provider: 'codex', model: 'default', reasoningEffort: null },
				switchedAgentOnLiveSession: true,
				newAgent: 'codex',
				nextSessionId: 'draft-2',
				keptLiveSession: undefined,
				sessionModel: undefined
			}
		]);
		expect(win.__TYPWRITER_ACTIVE_AGENT_NAME__).toBe('Codex');
		expect(menu.currentModelLabel).toBe('Codex');
		undo();
	});

	it('leaves the event unhandled while the catalog is not loaded, so the shim switches by itself', () => {
		insideOrca();
		const selectModel = vi.fn();
		win.texpileSession = { modelCatalog: catalog(), selectModel } as unknown as NativeSessionApi;
		const menu = new ModelMenuState({
			nativeSession: () => win.texpileSession,
			currentChat: () => undefined,
			sessionId: () => 'draft-1',
			config: () => [],
			agent: () => 'dsh',
			native: () => true
		});
		const undo = menu.listenExternalSelect();
		const pillSwitch = new CustomEvent('typwriter:external-select-agent', { detail: { provider: 'codex' } });
		window.dispatchEvent(pillSwitch);
		expect((pillSwitch as Event & { __twHandled?: boolean }).__twHandled).toBeUndefined();
		expect(selectModel).not.toHaveBeenCalled();
		// undone: the listener is gone
		undo();
		window.dispatchEvent(new CustomEvent('typwriter:external-select-agent', { detail: { provider: 'codex' } }));
		expect(selectModel).not.toHaveBeenCalled();
	});

	it('keeps a live conversation on the same agent, and tells the shim which model it still runs', async () => {
		insideOrca();
		const selectModel = vi.fn(async () => ({
			selected: { provider: 'claude', model: 'opus', reasoningEffort: 'high' },
			keptLiveSession: true,
			sessionModel: { provider: 'claude', model: 'default', reasoningEffort: null }
		}));
		win.texpileSession = { modelCatalog: catalog(), selectModel } as unknown as NativeSessionApi;
		const openChat = vi.fn(async () => {});
		const announced: unknown[] = [];
		window.addEventListener('typwriter:agent-selected', (e) => announced.push((e as CustomEvent).detail));
		const menu = new ModelMenuState({
			nativeSession: () => win.texpileSession,
			currentChat: () => launchedChat(),
			sessionId: () => 'draft-1',
			config: () => [],
			agent: () => 'dsh',
			native: () => true,
			openChat
		});
		menu.load();
		await vi.waitFor(() => expect(menu.modelData).not.toBeNull());
		await menu.applyModel({ model: 'opus', reasoningEffort: 'high' });
		expect(selectModel).toHaveBeenCalledWith('draft-1', { model: 'opus', reasoningEffort: 'high' });
		expect(openChat).not.toHaveBeenCalled();
		expect(announced).toEqual([
			{
				selected: { provider: 'claude', model: 'opus', reasoningEffort: 'high' },
				switchedAgentOnLiveSession: undefined,
				newAgent: undefined,
				nextSessionId: undefined,
				keptLiveSession: true,
				sessionModel: { provider: 'claude', model: 'default', reasoningEffort: null }
			}
		]);
		// the conversation keeps its launch model, and the status line says so by the agent's name
		expect(menu.chatRunsOn).toContain('Claude Code');
	});
});
