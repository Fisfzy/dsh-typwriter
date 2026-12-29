// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

vi.mock('$lib/ai/agentPanel/nativeBridge', () => ({ nativeSessionBridge: () => undefined }));
vi.mock('$lib/workspace/groups/editorGroups.svelte', () => ({ editorGroups: { allClosed: false } }));
vi.mock('$lib/identity/ownName.svelte', () => ({ ensureName: async () => true }));
vi.mock('$lib/collab/guestStore.svelte', () => ({ collabGuest: { hostRecords: false } }));
vi.mock('$lib/languages/typst/intellisense/lspClient', () => ({ addTypstDiagnosticsListener: () => () => {} }));
vi.mock('$lib/languages/typst/export/dialog/typstExportState.svelte', () => ({ typstExport: { connect: vi.fn() } }));
vi.mock('$lib/files/service/fileService', () => ({ fileService: { realRelative: async () => null, readText: async () => '' } }));

// WorkspaceMain children -> lightweight stubs (same approach as aiPanelLayout.test.ts)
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
vi.mock('$lib/ai/agentPanel/ui/AgentPane.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/preview/PreviewPopout.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/components/PaneSplitter.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/terminal/TerminalDock.svelte', async () => ({ default: (await import('./stubs/EmptyStub.svelte')).default }));
vi.mock('$lib/languages/typst/preview/agentCanvas/AgentCanvas.svelte', async () => ({
	default: (await import('./stubs/EmptyStub.svelte')).default
}));

import WorkspaceMain from '../../../../src/views/workspace/WorkspaceMain.svelte';
import TypstPreview from '$lib/languages/typst/preview/TypstPreview.svelte';
import { documentControls } from '$lib/preview/documentControls.svelte';
import { PaneLayout } from '$lib/workspace/paneLayout.svelte';
import { TerminalDockState } from '$lib/workspace/terminalDockState.svelte';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { provideAgentHost, type AgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { applyAiStateChanged } from '$lib/ai/aiPermission.svelte';
import { paperProposalActionLabel, paperProposalCapability } from '$lib/languages/typst/preview/agentCanvas/paperProposalCapability.svelte';
import { canProposePaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';

const host: AgentHost = {
	openCompareTab: () => {},
	openFile: () => {},
	writeText: async () => {},
	paperText: () => '= Title',
	applyPaperProposal: async () => true,
	flushPendingSave: async () => {},
	selection: () => null
};

let cleanup: (() => Promise<void>) | undefined;
let rev = 80_000;

beforeEach(() => {
	applyAiStateChanged({ enabled: true, revision: ++rev });
	workspaceRoot.current = '/paper';
});

afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
	applyAiStateChanged({ enabled: true, revision: ++rev });
	workspaceRoot.current = null;
	delete (globalThis as { texpileAgent?: unknown }).texpileAgent;
	delete (window as unknown as { texpileTypst?: unknown }).texpileTypst;
	document.body.innerHTML = '';
});

async function mountBothEntries(): Promise<HTMLButtonElement[]> {
	const releaseHost = provideAgentHost(host);
	const layout = new PaneLayout();
	const termDock = new TerminalDockState(() => false);
	const mainProps = {
		doc: { path: '/paper/main.typ' },
		modes: {},
		layout,
		diff: {},
		parser: {},
		termDock,
		commentsCtl: {},
		compiler: { compiling: false },
		session: { isGuest: false },
		guest: false,
		kind: 'typ',
		nameOnly: false,
		folderEmpty: false,
		dockShrunk: false,
		draft: { paused: false },
		typstPreviewHost: null,
		typstPreviewWanted: true,
		mainIsTypst: true,
		guestTypstOffered: false,
		mainUnset: false,
		onPickMain: () => {},
		panes: { commentRanges: [], commentsNotVisible: new Set(), comments: [], commentGhosts: new Set(), cwd: '/paper' },
		actions: {},
		dockView: 'problems',
		pdfPaneRef: null
	};
	const mainTarget = document.body.appendChild(document.createElement('div'));
	const mainApp = mount(WorkspaceMain, { target: mainTarget, props: mainProps as never });
	flushSync();
	const previewTarget = document.body.appendChild(document.createElement('div'));
	const previewApp = mount(TypstPreview, {
		target: previewTarget,
		props: {
			host: null,
			paneDragging: false,
			get controls() {
				return documentControls.current ?? undefined;
			}
		} as never
	});
	cleanup = async () => {
		await unmount(previewApp);
		await unmount(mainApp);
		releaseHost();
	};
	flushSync();
	const label = paperProposalActionLabel();
	return Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label]')).filter(
		(b) => b.getAttribute('aria-label') === label
	);
}

describe('both circle-select entries', () => {
	it('render the unified label, share one probe, and reactively update reason and retry across both', async () => {
		const paperProposalStatus = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: false, error: 'Sign in to DSH' }));
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { paperProposalStatus, supportsPaperProposals: false };
		const buttons = await mountBothEntries();
		expect(buttons.length).toBe(2);
		flushSync();
		await vi.waitFor(() => expect(paperProposalCapability.status).toBe('unavailable'));
		flushSync();

		const tips = buttons.map((b) => b.getAttribute('title') ?? b.getAttribute('data-tip'));
		expect(tips[0]).toBe(tips[1]);
		expect(tips[0]).toContain('Sign in to DSH');
		expect(paperProposalStatus).toHaveBeenCalledTimes(1);
		expect(canProposePaperEdit()).toBe(false);

		const reasons = Array.from(document.querySelectorAll('[data-paper-proposal-reason]'));
		expect(reasons.length).toBe(2);
		for (const r of reasons) expect(r.textContent).toContain('Sign in to DSH');

		paperProposalStatus.mockResolvedValueOnce({ ok: true });
		(document.querySelector('[data-paper-proposal-retry]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(paperProposalCapability.status).toBe('ready'));
		flushSync();
		expect(document.querySelectorAll('[data-paper-proposal-reason]').length).toBe(0);
		expect(canProposePaperEdit()).toBe(true);
		expect(buttons[0].disabled).toBe(false);
		expect(buttons[0].getAttribute('title')).toBe(paperProposalActionLabel());
		expect(buttons[1].getAttribute('data-tip')).toBe(paperProposalActionLabel());
	});
});
