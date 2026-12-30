// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { TypstPreviewController } from '$lib/languages/typst/preview/previewController.svelte';
import { startTypstPreview, killTypstPreview, type TypstPreviewTarget } from '$lib/languages/typst/preview/previewCommands';
import { previewRelay } from '$lib/collab/previewRelay.svelte';
import { documentControls } from '$lib/preview/documentControls.svelte';
import { PaneLayout } from '$lib/workspace/paneLayout.svelte';
import { mainFile, workspaceRoot } from '$lib/workspace/workspaceStore';
import WorkspaceMain from '../../../../src/views/workspace/WorkspaceMain.svelte';

vi.mock('$lib/languages/typst/preview/previewCommands', () => ({ startTypstPreview: vi.fn(), killTypstPreview: vi.fn() }));
vi.mock('$lib/languages/typst/preview/themeColour', () => ({
	themeColour: () => '#fff',
	textColour: () => '#000',
	scrollbarRadius: () => 5
}));
// Exercise the real pane, lazy Typst component and iframe, without mounting unrelated editors.
vi.mock('../../../../src/views/workspace/groups/EditorGroups.svelte', () => ({ default: () => {} }));
vi.mock('../../../../src/views/workspace/EditorTopbar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/ai/agentPanel/ui/AgentPane.svelte', () => ({ default: () => {} }));
vi.mock('$lib/terminal/TerminalDock.svelte', () => ({ default: () => {} }));
vi.mock('$lib/preview/PDFViewer.svelte', () => ({ default: () => {} }));

let layout: PaneLayout;
let enabled = $state(true);
let controller: TypstPreviewController;
let destroy: () => void;
let app: Record<string, unknown> | undefined;

function start() {
	destroy = $effect.root(() => {
		controller = new TypstPreviewController({
			getGuest: () => false,
			getMainFile: () => mainFile.current,
			getPreviewSwitchOn: () => enabled,
			getTexFileCount: () => 1,
			getPaneOpen: () => layout.pdfPaneOpen,
			getPanePopout: () => layout.pdfPopout,
			setPaneOpen: layout.setPdfPaneOpen,
			setPreviewSwitch: vi.fn(),
			getDocPath: () => mainFile.current,
			getFollow: () => false,
			getVisualCaretSourcePos: () => null,
			syncJumpToFileLine: vi.fn()
		});
	});
	flushSync();
}

function show(open: boolean) {
	layout.pdfPaneOpen = open;
	flushSync();
}

beforeEach(() => {
	vi.useFakeTimers();
	workspaceRoot.current = '/ws';
	mainFile.current = '/ws/main.typ';
	enabled = true;
	layout = new PaneLayout();
	layout.pdfPaneOpen = true;
	vi.mocked(startTypstPreview).mockResolvedValue({ host: 'localhost:1234', taskId: 'task' });
});

afterEach(async () => {
	if (app) await unmount(app);
	app = undefined;
	destroy();
	previewRelay.demand = 0;
	workspaceRoot.current = mainFile.current = null;
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.clearAllMocks();
});

it('reopens the same iframe before 4 seconds and releases it 4 seconds after the next hide', async () => {
	const preparePreview = vi.fn(async () => ({ ok: true, url: 'about:blank' }));
	const releasePreview = vi.fn();
	vi.stubGlobal('texpileTypst', { preparePreview, releasePreview });
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
	start();
	const props = {
		layout,
		doc: { path: mainFile.current },
		kind: 'typ',
		session: { isGuest: false },
		compiler: {},
		termDock: { available: true },
		draft: {},
		panes: { commentRanges: [], commentsNotVisible: new Set(), comments: [], commentGhosts: new Set() },
		actions: {},
		get typstPreviewHost() {
			return controller.paneHost;
		},
		typstPreviewWanted: true,
		mainIsTypst: true
	};
	app = mount(WorkspaceMain, { target: document.body, props: props as never });
	flushSync();
	await vi.dynamicImportSettled();
	await vi.advanceTimersByTimeAsync(0);
	const frame = document.querySelector('iframe')!;
	expect(frame).not.toBeNull();
	expect(documentControls.previewBars).toBe(1);
	show(false);
	expect(frame.closest('aside')?.style.display).toBe('none');
	expect(documentControls.previewBars).toBe(0);
	await vi.advanceTimersByTimeAsync(3999);
	show(true);
	await vi.advanceTimersByTimeAsync(4000);
	expect(document.querySelector('iframe')).toBe(frame);
	expect(frame.closest('aside')?.style.display).not.toBe('none');
	expect(documentControls.previewBars).toBe(1);
	expect(startTypstPreview).toHaveBeenCalledTimes(1);
	expect(preparePreview).toHaveBeenCalledTimes(1);
	expect(releasePreview).not.toHaveBeenCalled();
	expect(killTypstPreview).not.toHaveBeenCalled();

	show(false);
	await vi.advanceTimersByTimeAsync(3999);
	expect(frame.isConnected).toBe(true);
	await vi.advanceTimersByTimeAsync(1);
	expect(killTypstPreview).toHaveBeenCalledExactlyOnceWith('/ws', 'task');
	expect(releasePreview).toHaveBeenCalledTimes(1);
	expect(frame.isConnected).toBe(false);
});

it.each(['unmount', 'disable', 'root', 'main'] as const)('ends a pending grace period immediately on %s', async (reason) => {
	start();
	await vi.advanceTimersByTimeAsync(0);
	show(false);
	if (reason === 'unmount') destroy();
	if (reason === 'disable') enabled = false;
	if (reason === 'root') workspaceRoot.current = '/other';
	if (reason === 'main') mainFile.current = '/ws/other.typ';
	flushSync();
	expect(controller.host).toBeNull();
	expect(killTypstPreview).toHaveBeenCalledExactlyOnceWith('/ws', 'task');
	expect(vi.getTimerCount()).toBe(0);
	await vi.advanceTimersByTimeAsync(4000);
	expect(killTypstPreview).toHaveBeenCalledTimes(1);
	expect(startTypstPreview).toHaveBeenCalledTimes(1);
});

it('closes a popped-out preview without creating a hidden docked viewer', async () => {
	layout.pdfPopout = true;
	start();
	await vi.advanceTimersByTimeAsync(0);
	expect(controller.paneHost).toBe('localhost:1234');
	layout.pdfPopout = false;
	show(false);
	expect(controller.paneHost).toBeNull();
	expect(killTypstPreview).toHaveBeenCalledExactlyOnceWith('/ws', 'task');
	expect(vi.getTimerCount()).toBe(0);
});

it('discards a late start for a previous root without replacing the new preview', async () => {
	const pending = Promise.withResolvers<TypstPreviewTarget>();
	vi.mocked(startTypstPreview).mockReturnValueOnce(pending.promise);
	start();
	workspaceRoot.current = '/other';
	mainFile.current = '/other/main.typ';
	flushSync();
	await vi.advanceTimersByTimeAsync(0);
	expect(controller.paneHost).toBe('localhost:1234');
	pending.resolve({ host: 'localhost:4321', taskId: 'stale' });
	await vi.advanceTimersByTimeAsync(0);
	expect(killTypstPreview).toHaveBeenCalledExactlyOnceWith('/ws', 'stale');
	expect(controller.paneHost).toBe('localhost:1234');
});

it('drops the local renderer after grace while a guest still needs the task', async () => {
	start();
	await vi.advanceTimersByTimeAsync(0);
	previewRelay.demand = 1;
	show(false);
	await vi.advanceTimersByTimeAsync(4000);
	expect(controller.paneHost).toBeNull();
	expect(controller.host).toBe('localhost:1234');
	previewRelay.demand = 0;
	flushSync();
	expect(killTypstPreview).toHaveBeenCalledExactlyOnceWith('/ws', 'task');
});
