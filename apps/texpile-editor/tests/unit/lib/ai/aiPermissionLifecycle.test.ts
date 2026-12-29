// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSession, agentSession, openAgentSession, restartAgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import { aiRunPermitted, applyAiStateChanged, beginAiDisable, installAiStateBridge, setLocalAiEnabled } from '$lib/ai/aiPermission.svelte';
import { panelTabOff } from '$lib/ai/agentPanel/agentOffer.svelte';
import { setAiOff } from '$lib/ai/aiSwitch';
import { settings } from '$lib/settings';
import { fileService } from '$lib/files/service/fileService';
import { agentCanvas } from '$lib/languages/typst/preview/agentCanvas/agentCanvasState.svelte';
import { pendingAgentPrompt } from '$lib/ai/agentPanel/pendingPrompt.svelte';
import { pendingPaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
import { agentRegion, beginAgentRegion } from '$lib/ai/agentRegion.svelte';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import type { AcpEvent, StartResult } from '$lib/ai/agentPanel/agentPanel.types';

let rev = 1000;
const nextRev = () => ++rev;

function makeBridge(over: Partial<AcpBridge> = {}): AcpBridge {
	return {
		detect: vi.fn(async () => ({})),
		start: vi.fn(async () => ({ ok: true as const, agent: 'claude' as const })),
		prompt: vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] })),
		cancel: vi.fn(),
		answer: vi.fn(),
		setConfig: vi.fn(async () => {}),
		chats: vi.fn(async () => []),
		openChat: vi.fn(async () => ({ ok: true })),
		close: vi.fn(),
		onEvent: vi.fn(() => () => {}),
		...over
	};
}

let savedSettings: typeof settings.current;

beforeEach(() => {
	savedSettings = settings.current;
	settings.current = {
		...savedSettings,
		aiOff: false,
		agentPanelAgents: ['claude'],
		agentPanel: 'claude'
	} as typeof settings.current;
	(settings.current as Record<string, unknown>).agentWorkspaceMode = 'paper';
	setLocalAiEnabled(true);
	agentSession.close();
	delete (globalThis as { texpileSession?: unknown }).texpileSession;
	agentCanvas.armed = false;
	pendingAgentPrompt.current = null;
	pendingPaperEdit.current = null;
	agentRegion.current = null;
});

afterEach(() => {
	agentSession.close();
	setLocalAiEnabled(true);
	settings.current = savedSettings;
	vi.restoreAllMocks();
	delete (window as unknown as { texpileNative?: unknown }).texpileNative;
});

describe('AI global permission and local switch', () => {
	it('blocks starts, sends and fresh restarts once AI is disabled, and never treats idle as a reason to start', async () => {
		const bridge = makeBridge({ start: vi.fn(async () => ({ ok: false as const, reason: 'closed' as const })) });
		const s = new AgentSession(() => bridge);
		await s.start('/p');
		expect(s.root).toBe('/p');
		expect(s.state).toBe('idle');
		expect(bridge.start).toHaveBeenCalledTimes(1);

		// singleton idle at same root: openAgentSession must not restart it
		agentSession.root = '/p';
		agentSession.state = 'idle';
		const globalBridge = makeBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = globalBridge;
		await openAgentSession('/p');
		expect(globalBridge.start).not.toHaveBeenCalled();
		agentSession.root = null;

		settings.current.aiOff = true;
		expect(panelTabOff()).toBe(true);
		await s.start('/p');
		await s.send('hi', []);
		expect(bridge.start).toHaveBeenCalledTimes(1);
		expect(bridge.prompt).not.toHaveBeenCalled();

		settings.current.aiOff = false;
		setLocalAiEnabled(true);
		await s.start('/p');
		expect(s.state).toBe('idle');
		beginAiDisable();
		expect(aiRunPermitted()).toBe(false);
		await s.start('/other');
		expect(bridge.start).toHaveBeenCalledTimes(2);
		delete (globalThis as { texpileAcp?: unknown }).texpileAcp;
	});

	it('re-checks permission before and after async workspace resolution and bridge.start', async () => {
		const settingsWithCustom = settings.current as Record<string, unknown>;
		settingsWithCustom.agentWorkspaceMode = 'custom';
		settingsWithCustom.agentWorkspacePath = '/custom';
		let releaseStat!: (v: { exists: boolean; isDirectory: boolean }) => void;
		const statSpy = vi.spyOn(fileService, 'stat').mockImplementation(() => new Promise((r) => (releaseStat = r)) as never);
		const bridge = makeBridge();
		const s = new AgentSession(() => bridge);
		const pending = s.start('/p');
		// turn off while resolveAgentWorkspace is still reading /custom
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		releaseStat({ exists: true, isDirectory: true });
		await pending;
		expect(bridge.start).not.toHaveBeenCalled();
		expect(s.state).toBe('idle');
		statSpy.mockRestore();

		// turn off while bridge.start itself is in flight: late ok must not resurrect the session
		settingsWithCustom.agentWorkspaceMode = 'paper';
		setLocalAiEnabled(true);
		settings.current = { ...settings.current, aiOff: false };
		let releaseStart!: (v: { ok: true; agent: 'claude' }) => void;
		const slowBridge = makeBridge({
			start: vi.fn(() => new Promise<StartResult>((r) => (releaseStart = r)))
		});
		const s2 = new AgentSession(() => slowBridge);
		const p2 = s2.start('/p');
		await vi.waitFor(() => expect(slowBridge.start).toHaveBeenCalledTimes(1));
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		releaseStart({ ok: true, agent: 'claude' });
		await p2;
		expect(s2.state).toBe('idle');
		expect(s2.agent).toBeNull();

		// disabled at call time: bridge.start never touched
		const neverBridge = makeBridge();
		const s3 = new AgentSession(() => neverBridge);
		await s3.start('/p');
		expect(neverBridge.start).not.toHaveBeenCalled();
		expect(neverBridge.onEvent).not.toHaveBeenCalled();
	});

	it('clears permission asks, stream buffers, auto-open state and old callbacks immediately on ai:state-changed off', async () => {
		const sink: { emit: ((e: AcpEvent) => void) | null } = { emit: null };
		const unsub = vi.fn(() => {
			sink.emit = null;
		});
		const bridge = makeBridge({
			onEvent: vi.fn((cb) => {
				sink.emit = cb;
				return unsub;
			})
		});
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;
		const showEvents: Event[] = [];
		const onShow = (e: Event) => showEvents.push(e);
		window.addEventListener('typwriter:agent-show', onShow);

		const onStateCb: { current: ((s: { enabled: boolean; revision: number }) => void) | null } = { current: null };
		const offBridge = vi.fn();
		const nativeApi = {
			onAiStateChanged: (cb: (s: { enabled: boolean; revision: number }) => void) => {
				onStateCb.current = cb;
				return offBridge;
			},
			setSettings: vi.fn(async () => ({}))
		};
		(window as unknown as { texpileNative?: unknown }).texpileNative = nativeApi;
		const dispose = installAiStateBridge();

		await agentSession.start('/p');
		sink.emit?.({ type: 'state', state: 'ready' });
		expect(agentSession.state).toBe('ready');
		sink.emit?.({ type: 'permission', id: 'q1', toolCall: { title: 'Write' }, options: [] });
		expect(agentSession.asks.length).toBe(1);
		expect(showEvents.length).toBe(1);

		agentCanvas.armed = true;
		pendingAgentPrompt.current = 'rewrite this';
		pendingPaperEdit.current = { file: 'a.typ', intent: 'x' } as never;
		beginAgentRegion('preview', { left: 0, top: 0, width: 5, height: 5 });

		// stream text that has not flushed yet, then close AI from another window
		sink.emit?.({
			type: 'update',
			update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LATE STREAM' } } as never
		});
		const cb = onStateCb.current!;
		cb({ enabled: false, revision: nextRev() });

		expect(aiRunPermitted()).toBe(false);
		expect(panelTabOff()).toBe(true);
		expect(settings.current.aiOff).toBe(true);
		expect(agentSession.asks).toEqual([]);
		expect(agentSession.state).toBe('idle');
		expect(agentSession.root).toBeNull();
		expect(bridge.cancel).toHaveBeenCalled();
		expect(bridge.close).toHaveBeenCalled();
		expect(unsub).toHaveBeenCalled();
		expect(agentCanvas.armed).toBe(false);
		expect(pendingAgentPrompt.current).toBeNull();
		expect(pendingPaperEdit.current).toBeNull();
		expect(agentRegion.current).toBeNull();
		expect(nativeApi.setSettings).not.toHaveBeenCalled();

		// late events and explicit agent-show / fresh / send after close do nothing
		(agentSession as unknown as { receive: (e: AcpEvent) => void }).receive({ type: 'state', state: 'ready' });
		expect(agentSession.state).toBe('idle');
		await openAgentSession('/p');
		await restartAgentSession(undefined, { fresh: true });
		await agentSession.send('again', []);
		await restartAgentSession('claude', { fresh: true });
		window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
		await new Promise((r) => setTimeout(r, 90));
		expect(agentSession.items.some((i) => i.kind === 'agent' && i.text.includes('LATE STREAM'))).toBe(false);
		expect(bridge.start).toHaveBeenCalledTimes(1);
		expect(bridge.prompt).not.toHaveBeenCalled();
		expect(bridge.answer).not.toHaveBeenCalled();

		// re-enable: restores permission only; no automatic session revival, and panelTabOff follows settings
		cb({ enabled: true, revision: nextRev() });
		expect(aiRunPermitted()).toBe(true);
		expect(panelTabOff()).toBe(false);
		expect(agentSession.state).toBe('idle');
		expect(agentSession.root).toBeNull();

		dispose();
		expect(offBridge).toHaveBeenCalledTimes(1);
		window.removeEventListener('typwriter:agent-show', onShow);
		delete (globalThis as { texpileAcp?: unknown }).texpileAcp;
	});

	it('ignores stale and duplicate revisions, including an old disable arriving after a newer enable', async () => {
		const r1 = nextRev();
		applyAiStateChanged({ enabled: false, revision: r1 });
		expect(aiRunPermitted()).toBe(false);
		applyAiStateChanged({ enabled: true, revision: r1 });
		expect(aiRunPermitted()).toBe(false);
		applyAiStateChanged({ enabled: true, revision: r1 + 1 });
		expect(aiRunPermitted()).toBe(true);
		applyAiStateChanged({ enabled: false, revision: r1 });
		expect(aiRunPermitted()).toBe(true);
		applyAiStateChanged({ enabled: false, revision: r1 + 2 });
		expect(aiRunPermitted()).toBe(false);
	});

	it('stays compatible when texpileNative.onAiStateChanged is missing, and setAiOff cleans synchronously', async () => {
		(window as unknown as { texpileNative?: unknown }).texpileNative = {};
		const dispose = installAiStateBridge();
		expect(typeof dispose).toBe('function');

		const bridge = makeBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;
		await agentSession.start('/p');
		expect(agentSession.root).toBe('/p');

		await setAiOff(true);
		expect(panelTabOff()).toBe(true);
		expect(aiRunPermitted()).toBe(false);
		expect(agentSession.state).toBe('idle');
		expect(agentSession.root).toBeNull();

		// off state survives repeated local setAiOff(true) and unrelated effect runs without a loop
		await setAiOff(true);
		await openAgentSession('/p');
		expect(bridge.start).toHaveBeenCalledTimes(1);
		expect(agentSession.state).toBe('idle');

		await setAiOff(false);
		expect(aiRunPermitted()).toBe(true);
		expect(panelTabOff()).toBe(false);
		expect(agentSession.state).toBe('idle');
		dispose();
		delete (globalThis as { texpileAcp?: unknown }).texpileAcp;
	});
});
