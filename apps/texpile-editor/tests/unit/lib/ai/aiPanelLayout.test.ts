// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import type { Mock } from 'vitest';
import { settings } from '$lib/settings';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { fileMode } from '$lib/workspace/fileMode.svelte';
import { PaneLayout } from '$lib/workspace/paneLayout.svelte';
import { TerminalDockState } from '$lib/workspace/terminalDockState.svelte';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import { m } from '$lib/paraglide/messages';

const mocks = vi.hoisted(() => ({
	prewarm: vi.fn(() => Promise.resolve({})),
	setAgentPane: vi.fn(),
	nativeBridge: undefined as unknown
}));

vi.mock('$lib/ai/agentPanel/nativeBridge', () => ({
	nativeSessionBridge: () => mocks.nativeBridge
}));

vi.mock('$lib/workspace/groups/editorGroups.svelte', () => ({ editorGroups: { allClosed: false } }));
vi.mock('$lib/identity/ownName.svelte', () => ({ ensureName: async () => true }));
vi.mock('$lib/collab/guestStore.svelte', () => ({ collabGuest: { hostRecords: false } }));

// WorkspaceMain children
vi.mock('../../../../src/views/workspace/EditorTopbar.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('../../../../src/views/workspace/pane/EditorStripControls.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('../../../../src/views/workspace/groups/EditorGroups.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/preview/PreviewPane.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/AgentPane.svelte', async () => ({ default: (await import('./stubs/AgentPaneStub.svelte')).default }));
vi.mock('$lib/preview/PreviewPopout.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/components/PaneSplitter.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/terminal/TerminalDock.svelte', async () => ({ default: (await import('./stubs/TerminalDockStub.svelte')).default }));

// BottomDock children (keep AgentPanel real; Terminal stubbed so xterm never loads)
vi.mock('$lib/workspace/ProblemsPanel.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/comments/CommentsPanel.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/strip/AgentPicker.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/terminal/Terminal.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));

// AgentPanel leaf children
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentMessage.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/AgentImagePreview.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentThought.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentPlan.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentCompaction.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentSteps.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/conversation/AgentChanges.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/AgentQuestion.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/box/AgentPromptBox.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/AgentHistoryList.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/notice/AgentNotice.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/ai/agentPanel/ui/notice/AgentNoticeBar.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('$lib/ai/agentPanel/ui/notice/AgentUnavailable.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));

// WorkspaceChrome children
vi.mock('$lib/chrome/TitleBar.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/chrome/WorkspaceMenuBar.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/chrome/SessionPresence.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/collab/presence/GuestPresence.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/modals/window/WindowDialogs.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('../../../../src/views/workspace/WorkspaceSidebar.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('../../../../src/views/workspace/RightRail.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('../../../../src/views/workspace/ReviewPane.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('../../../../src/views/workspace/SnippetPatternsBar.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));
vi.mock('../../../../src/views/workspace/titlebar/LayoutControls.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));

// workspacePipelines heavy controllers -> cheap stubs; the real $effect listeners stay intact
vi.mock('$lib/draft/draftController.svelte', () => ({ DraftController: class {} }));
vi.mock('$lib/languages/typst/preview/previewController.svelte', () => ({
	TypstPreviewController: class {
		restart() {}
	}
}));
vi.mock('$lib/languages/typst/intellisense/typstDocumentStream', () => ({ TypstDocumentStream: class {} }));
vi.mock('$lib/workspace/compilePipeline.svelte', () => ({ CompilePipeline: class {} }));
vi.mock('../../../../src/views/workspace/workspaceCompileState.svelte', () => ({ WorkspaceCompileState: class {} }));
vi.mock('../../../../src/views/workspace/workspaceNav.svelte', () => ({ WorkspaceNav: class {} }));
vi.mock('$lib/workspace/projectConfigSync.svelte', () => ({
	projectConfigSync: { setTypstPreview: vi.fn() },
	compileConfig: { current: { typst: { preview: false } } }
}));
vi.mock('$lib/languages/typst/export/dialog/typstExportState.svelte', () => ({ typstExport: { connect: vi.fn() } }));

const { default: WorkspaceMain } = await import('../../../../src/views/workspace/WorkspaceMain.svelte');
const { default: WorkspaceChrome } = await import('../../../../src/views/workspace/WorkspaceChrome.svelte');
const { default: BottomDock } = await import('$lib/terminal/BottomDock.svelte');
const { default: PipelinesHarness } = await import('./stubs/PipelinesHarness.svelte');
const { agentSession, restartAgentSession, openAgentSession } = await import('$lib/ai/agentPanel/agentSession.svelte');
const { setAiOff } = await import('$lib/ai/aiSwitch');
const { applyAiStateChanged, aiRunPermitted, setLocalAiEnabled } = await import('$lib/ai/aiPermission.svelte');
const { liveTurnScopeCount } = await import('$lib/ai/agentPanel/turnScope');

let rev = 9000;
const nextRev = () => ++rev;

type App = Record<string, unknown>;
const apps: App[] = [];
function track(a: App): App {
	apps.push(a);
	return a;
}
function untrackUnmount(a: App): void {
	const i = apps.indexOf(a);
	if (i >= 0) apps.splice(i, 1);
	unmount(a);
}

function fakeAcpBridge(over: Partial<AcpBridge> = {}): AcpBridge & { prewarm: Mock; start: Mock } {
	return {
		detect: vi.fn(async () => ({})),
		start: vi.fn(async () => ({ ok: true as const, agent: 'claude' as const })),
		prewarm: mocks.prewarm,
		prompt: vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] })),
		cancel: vi.fn(),
		answer: vi.fn(),
		setConfig: vi.fn(async () => {}),
		chats: vi.fn(async () => []),
		openChat: vi.fn(async () => ({ ok: true })),
		close: vi.fn(),
		onEvent: vi.fn(() => () => {}),
		...over
	} as AcpBridge & { prewarm: Mock; start: Mock };
}

let savedSettings: typeof settings.current;
let savedFileMode: boolean;

beforeEach(() => {
	savedSettings = settings.current;
	savedFileMode = fileMode.current;
	fileMode.current = false;
	workspaceRoot.current = '/ws';
	settings.current = {
		...savedSettings,
		aiOff: false,
		agentPanel: 'claude',
		agentPanelAgents: ['claude']
	} as typeof settings.current;
	setLocalAiEnabled(true);
	agentSession.close();
	mocks.prewarm.mockClear().mockImplementation(() => Promise.resolve({}));
	mocks.nativeBridge = undefined;
	delete (globalThis as { texpileSession?: unknown }).texpileSession;
});

afterEach(async () => {
	for (const app of apps.splice(0)) unmount(app);
	agentSession.close();
	setLocalAiEnabled(true);
	settings.current = savedSettings;
	fileMode.current = savedFileMode;
	workspaceRoot.current = null;
	delete (globalThis as { texpileAcp?: unknown }).texpileAcp;
	delete (window as unknown as { texpileNative?: unknown }).texpileNative;
	document.body.innerHTML = '';
	expect(liveTurnScopeCount()).toBe(0);
});

function mountMain(layout: PaneLayout, termDock: TerminalDockState, dockView: 'terminal' | 'agent' = 'terminal'): App {
	const target = document.body.appendChild(document.createElement('div'));
	const props = {
		doc: { path: '/ws/main.tex' },
		modes: {},
		layout,
		diff: {},
		parser: {},
		termDock,
		commentsCtl: {},
		compiler: { compiling: false },
		session: { isGuest: false },
		guest: false,
		kind: 'tex',
		nameOnly: false,
		folderEmpty: false,
		dockShrunk: false,
		draft: { paused: false },
		typstPreviewHost: null,
		typstPreviewWanted: false,
		mainIsTypst: false,
		guestTypstOffered: false,
		mainUnset: false,
		onPickMain: () => {},
		panes: { commentRanges: [], commentsNotVisible: new Set(), comments: [], commentGhosts: new Set(), cwd: '/ws' },
		actions: {},
		dockView,
		pdfPaneRef: null
	};
	return track(mount(WorkspaceMain, { target, props: props as never }));
}

describe('WorkspaceMain / BottomDock layout and normal terminal under AI off', () => {
	it('releases the right Agent pane placeholder, clears agentRequest, keeps terminal dock alive and leaves agentRequest clean afterwards', async () => {
		const bridge = fakeAcpBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;
		const layout = new PaneLayout();
		layout.agentPaneOpen = true;
		const termDock = new TerminalDockState(() => false);
		termDock.available = true;
		termDock.mounted = true;
		termDock.visible = true;

		mountMain(layout, termDock, 'terminal');
		flushSync();
		expect(document.querySelector('[data-testid="agent-pane"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="terminal-dock"]')).not.toBeNull();

		termDock.agentRequest = true;
		flushSync();
		expect(termDock.agentRequest).toBe(false); // consumed while enabled

		// panel open when AI turns off from another window
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		flushSync();
		expect(document.querySelector('[data-testid="agent-pane"]')).toBeNull();
		expect(document.querySelector('[data-testid="terminal-dock"]')).not.toBeNull();
		expect(termDock.available).toBe(true);
		expect(termDock.visible).toBe(true);

		// user closes the right pane choice while disabled; repeated agent-show / agentRequest cannot reopen it
		layout.setAgentPane(false);
		termDock.agentRequest = true;
		for (let i = 0; i < 3; i++) window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
		flushSync();
		expect(termDock.agentRequest).toBe(false);
		expect(layout.agentPaneOpen).toBe(false);
		expect(document.querySelector('[data-testid="agent-pane"]')).toBeNull();

		// enable restores permission but keeps user's closed panel closed; no session auto-start
		applyAiStateChanged({ enabled: true, revision: nextRev() });
		flushSync();
		expect(aiRunPermitted()).toBe(true);
		expect(layout.agentPaneOpen).toBe(false);
		expect(document.querySelector('[data-testid="agent-pane"]')).toBeNull();
		expect(bridge.start).not.toHaveBeenCalled();

		// panel had stayed open choice: user opens it, then off->on preserves choice without loop
		layout.setAgentPane(true);
		flushSync();
		expect(document.querySelector('[data-testid="agent-pane"]')).not.toBeNull();
	});

	it('BottomDock moves off agent view on AI off, keeps terminal view and shells, and AgentPanel stops auto-starting', async () => {
		const bridge = fakeAcpBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;

		const target = document.body.appendChild(document.createElement('div'));
		track(
			mount(BottomDock, {
				target,
				props: {
					cwd: '/ws',
					terminalEnabled: true,
					view: 'agent',
					onToggleShrink: () => {},
					onClose: () => {},
					onProblemJump: () => {}
				} as never
			})
		);
		flushSync();
		// AgentPanel auto-open effect started exactly one session for /ws
		await vi.waitFor(() => expect(bridge.start).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(agentSession.root).toBe('/ws'));
		agentSession.receive({ type: 'state', state: 'ready' });
		expect(panelAgentTabVisible()).toBe(true);
		flushSync();

		// simulate a permission card asking, then disable from Preferences in this window
		agentSession.asks = [{ id: 'p1', title: 'Bash', options: [] }];
		flushSync();

		await setAiOff(true);
		flushSync();
		expect(agentSession.state).toBe('idle');
		expect(agentSession.asks).toEqual([]);
		expect(panelAgentTabVisible()).toBe(false);
		const terminalBtn = findButtonByText('Terminal');
		expect(terminalBtn).not.toBeNull();
		if (terminalBtn) terminalBtn.click();
		flushSync();
		expect(termDockTerminalSelected()).toBe(true);
		expect(bridge.start).toHaveBeenCalledTimes(1);

		// user only closed panel (not AI): ordinary terminal stays working while AI re-enabled
		await setAiOff(false);
		flushSync();
		expect(aiRunPermitted()).toBe(true);
		expect(termDockTerminalSelected()).toBe(true);
		expect(bridge.prompt).not.toHaveBeenCalled();
	});

	function findButtonByText(text: string): HTMLButtonElement | null {
		return [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim().startsWith(text)) ?? null;
	}
	function panelAgentTabVisible(): boolean {
		const label = m.agent_panel_tab();
		return [...document.querySelectorAll<HTMLButtonElement>('button')].some((b) => b.textContent?.trim().startsWith(label));
	}
	function termDockTerminalSelected(): boolean {
		const btn = findButtonByText('Terminal');
		return !!btn && btn.className.includes('preset-tonal');
	}
});

describe('typwriter:agent-show and prewarm gates', () => {
	function mountPipelines(layout: PaneLayout, termDock: TerminalDockState): App {
		mocks.setAgentPane.mockClear();
		const deps = {
			provider: {},
			session: () => ({}),
			guest: () => false,
			wsdoc: { doc: { kind: 'typ', path: '/ws/main.typ', binaryWarning: false }, modes: {} },
			editFlow: () => ({ saver: { flushAndWait: async () => {}, textOf: () => null } }),
			files: () => ({ mainPrompt: { confirmed: true } }),
			layout: () => ({ ...layoutProxy(layout) }),
			termDock: () => termDock,
			openCompileModal: () => {}
		};
		const target = document.body.appendChild(document.createElement('div'));
		return track(mount(PipelinesHarness, { target, props: { deps } as never }));
	}
	function layoutProxy(layout: PaneLayout) {
		return {
			pdfPaneOpen: layout.pdfPaneOpen,
			pdfPopout: layout.pdfPopout,
			setPdfPaneOpen: (v: boolean) => layout.setPdfPaneOpen(v),
			setAgentPane: (open: boolean) => {
				mocks.setAgentPane(open);
				layout.setAgentPane(open);
			}
		};
	}

	it('ignores repeated typwriter:agent-show while disabled and handles it when enabled', async () => {
		const layout = new PaneLayout();
		const termDock = new TerminalDockState(() => false);
		mountPipelines(layout, termDock);
		flushSync();

		window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
		flushSync();
		expect(layout.agentPaneOpen).toBe(true);
		expect(termDock.agentRequest).toBe(true);

		layout.setAgentPane(false);
		termDock.agentRequest = false;
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		mocks.setAgentPane.mockClear();
		flushSync();

		for (let i = 0; i < 5; i++) window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
		flushSync();
		expect(mocks.setAgentPane).not.toHaveBeenCalled();
		expect(layout.agentPaneOpen).toBe(false);
		expect(termDock.agentRequest).toBe(false);
	});

	it('WorkspaceChrome prewarms only with permission, bridge, host and workspace, at most once per enable', async () => {
		(globalThis as { texpileAcp?: unknown }).texpileAcp = fakeAcpBridge();
		const mountChrome = () =>
			track(
				mount(WorkspaceChrome, {
					target: document.body.appendChild(document.createElement('div')),
					props: {
						children: createRawSnippet(() => ({ render: () => '<div></div>' })),
						layout: new PaneLayout(),
						termDock: new TerminalDockState(() => false),
						compiler: { runCompile: () => {} },
						scm: {},
						treeOps: {},
						guest: false,
						toc: {},
						actions: {},
						menu: {
							disabled: false,
							fileKind: 'tex',
							previewHtml: false,
							imageDir: undefined,
							shareable: false,
							hostMode: true,
							canManageTree: false,
							canFormat: false,
							uiZoomPercent: 100,
							typstProject: false,
							spelling: { choice: null, fixed: false }
						}
					} as never
				})
			);

		// enabled with workspace: one prewarm, never repeats on unrelated flushes
		const app1 = mountChrome();
		flushSync();
		expect(mocks.prewarm).toHaveBeenCalledTimes(1);
		flushSync();
		expect(mocks.prewarm).toHaveBeenCalledTimes(1);
		untrackUnmount(app1);

		// disabled: no prewarm; prewarm rejection handled without unhandled error
		settings.current = { ...settings.current, aiOff: true };
		mocks.prewarm.mockImplementationOnce(() => Promise.reject(new Error('AI is disabled')));
		const app2 = mountChrome();
		flushSync();
		expect(mocks.prewarm).toHaveBeenCalledTimes(1);

		// enable via main broadcast -> at most one new prewarm, rejection swallowed cleanly
		mocks.prewarm.mockClear();
		applyAiStateChanged({ enabled: true, revision: nextRev() });
		flushSync();
		expect(mocks.prewarm).toHaveBeenCalledTimes(1);

		// cycle off/on again: exactly one prewarm on enable
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		flushSync();
		mocks.prewarm.mockClear();
		applyAiStateChanged({ enabled: true, revision: nextRev() });
		flushSync();
		expect(mocks.prewarm).toHaveBeenCalledTimes(1);
		untrackUnmount(app2);

		// no workspace or lone-file mode or guest or native session -> never prewarm
		settings.current = { ...settings.current, aiOff: true };
		setLocalAiEnabled(true);
		workspaceRoot.current = null;
		settings.current = { ...settings.current, aiOff: false };
		mocks.prewarm.mockClear();
		const appNoRoot = mountChrome();
		flushSync();
		expect(mocks.prewarm).not.toHaveBeenCalled();
		untrackUnmount(appNoRoot);

		workspaceRoot.current = '/ws';
		fileMode.current = true;
		const appLoneFile = mountChrome();
		flushSync();
		expect(mocks.prewarm).not.toHaveBeenCalled();
		untrackUnmount(appLoneFile);
		fileMode.current = false;

		(globalThis as { texpileSession?: unknown }).texpileSession = { available: () => true };
		mocks.nativeBridge = { start: vi.fn() };
		const appNative = mountChrome();
		flushSync();
		expect(mocks.prewarm).not.toHaveBeenCalled();
		untrackUnmount(appNative);
		mocks.nativeBridge = undefined;
	});

	it('AgentPanel mounted during disabled never starts and turnScope from P0-A is not leaked on close', async () => {
		const bridge = fakeAcpBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;
		settings.current = { ...settings.current, aiOff: true };
		const { default: AgentPanel } = await import('$lib/ai/agentPanel/ui/AgentPanel.svelte');
		track(
			mount(AgentPanel, {
				target: document.body.appendChild(document.createElement('div')),
				props: { onOpenTerminal: () => {} }
			})
		);
		flushSync();
		await Promise.resolve();
		expect(bridge.start).not.toHaveBeenCalled();
		await openAgentSession('/ws');
		await restartAgentSession(undefined, { fresh: true });
		expect(bridge.start).not.toHaveBeenCalled();
	});

	it('settles without an open-close loop across rapid off/on cycles and command barrages', async () => {
		const bridge = fakeAcpBridge();
		(globalThis as { texpileAcp?: unknown }).texpileAcp = bridge;
		const { default: AgentPanel } = await import('$lib/ai/agentPanel/ui/AgentPanel.svelte');
		track(
			mount(AgentPanel, {
				target: document.body.appendChild(document.createElement('div')),
				props: { onOpenTerminal: () => {} }
			})
		);
		flushSync();
		await vi.waitFor(() => expect(bridge.start).toHaveBeenCalledTimes(1));

		for (let i = 0; i < 5; i++) {
			applyAiStateChanged({ enabled: false, revision: nextRev() });
			flushSync();
			expect(agentSession.state).toBe('idle');
			const callsWhileOff = bridge.start.mock.calls.length;
			window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
			await openAgentSession('/ws');
			await restartAgentSession(undefined, { fresh: true });
			await agentSession.send('send while off', []);
			mocks.prewarm.mockClear();
			flushSync();
			expect(bridge.start.mock.calls.length).toBe(callsWhileOff);
			expect(agentSession.state).toBe('idle');
			expect(bridge.prompt).not.toHaveBeenCalled();

			applyAiStateChanged({ enabled: true, revision: nextRev() });
			flushSync();
			// AgentPanel is still mounted (user choice): auto-open effect may start at most one session for /ws
			await vi.waitFor(() => expect(bridge.start.mock.calls.length).toBeGreaterThan(callsWhileOff));
			expect(bridge.start.mock.calls.length).toBe(callsWhileOff + 1);
		}
		applyAiStateChanged({ enabled: false, revision: nextRev() });
		flushSync();
		expect(agentSession.state).toBe('idle');
		expect(agentSession.asks).toEqual([]);
	});
});
