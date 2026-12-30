// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import WorkspaceChrome from '../../../../src/views/workspace/WorkspaceChrome.svelte';
import { PaneLayout } from '$lib/workspace/paneLayout.svelte';
import { activeFilePath, fileTree, workspaceRoot } from '$lib/workspace/workspaceStore';
import { sourceTocStore, tocCaretStore } from '$lib/editor/visual/extensions/tableofcontents/tocStore';
import { refreshGitStatus } from '$lib/workspace/scm/gitStore';

// Mount the actual workspace row, its left sidebar and all three views.
vi.mock('$lib/chrome/TitleBar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/modals/window/WindowDialogs.svelte', () => ({ default: () => {} }));
vi.mock('../../../../src/views/workspace/RightRail.svelte', () => ({ default: () => {} }));
vi.mock('../../../../src/views/workspace/SnippetPatternsBar.svelte', () => ({ default: () => {} }));

let app: ReturnType<typeof mount> | undefined;
let layout: PaneLayout;
const scroll = vi.fn();
const gitLog = vi.fn(async () => ({ ok: true, entries: [] }));

beforeEach(async () => {
	vi.stubGlobal('matchMedia', () => ({ matches: false }));
	vi.stubGlobal('texpileNative', { gitLog, gitStatus: async () => ({ ok: true, branch: 'main', head: 'abc' }) });
	Element.prototype.animate = vi.fn(() => ({ cancel() {}, onfinish: null })) as never;
	HTMLElement.prototype.scrollIntoView = scroll;
	workspaceRoot.current = '/p';
	fileTree.current = [
		{ type: 'file', path: '/p/main.typ', name: 'main.typ' },
		{ type: 'dir', path: '/p/dir', name: 'dir', children: [{ type: 'file', path: '/p/dir/b.typ', name: 'b.typ' }] }
	];
	activeFilePath.current = '/p/main.typ';
	sourceTocStore.current = [
		{ level: 1, text: 'Title', pos: 0 },
		{ level: 2, text: 'Section', pos: 5 }
	];
	tocCaretStore.current = 0;
	await refreshGitStatus('/p');
	layout = new PaneLayout();
	layout.settled = true;
});

afterEach(async () => {
	if (app) await unmount(app);
	app = undefined;
	await refreshGitStatus(null);
	document.body.replaceChildren();
	Reflect.deleteProperty(Element.prototype, 'animate');
	Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.clearAllMocks();
});

function render() {
	app = mount(WorkspaceChrome, {
		target: document.body,
		intro: false,
		props: {
			layout,
			toc: 'source',
			children: () => {},
			guest: false,
			menu: {},
			treeOps: {},
			compiler: {},
			scm: { combine: {} },
			termDock: {},
			actions: { closeGlobalSearch: () => (layout.sidebarView = 'explorer') }
		} as unknown as ComponentProps<typeof WorkspaceChrome>
	});
	flushSync();
}

it('keeps expansion, selection, folds and both scrollers while removing the inactive search and SCM panels', async () => {
	layout.sidebarView = 'search';
	render();
	expect(layout.splitEl).toBeUndefined();
	const search = document.querySelector('.find-field input')!;
	expect(search).toBeTruthy();
	flushSync(() => (layout.sidebarView = 'explorer'));
	expect(search.isConnected).toBe(false);
	const split = layout.splitEl!;
	const folder = split.querySelector<HTMLElement>('[data-path="/p/dir"]')!;
	const fold = split.querySelector<HTMLButtonElement>('button[aria-label="Title"]')!;
	folder.querySelector('button')!.click();
	fold.click();
	flushSync();
	const row = split.querySelector('[data-path="/p/dir/b.typ"]')!;
	expect(row).toBeTruthy();
	split.firstElementChild!.scrollTop = 190;
	split.lastElementChild!.scrollTop = 75;
	scroll.mockClear();
	flushSync(() => (layout.sidebarView = 'scm'));
	expect(split.hidden).toBe(true);
	const scm = layout.scmSplitEl!;
	expect(scm).toBeTruthy();
	await Promise.resolve();
	flushSync(() => (layout.sidebarView = 'search'));
	expect(scm.isConnected).toBe(false);
	expect(split.hidden).toBe(true);
	document
		.querySelector('.find-field input')!
		.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	flushSync();
	expect(layout.sidebarView).toBe('explorer');
	expect(layout.splitEl).toBe(split);
	expect(split.hidden).toBe(false);
	expect(row.isConnected).toBe(true);
	expect(folder.classList.contains('bg-surface-strong-wash')).toBe(true);
	expect(fold.getAttribute('aria-expanded')).toBe('false');
	expect(split.firstElementChild!.scrollTop).toBe(190);
	expect(split.lastElementChild!.scrollTop).toBe(75);
	expect(scroll).not.toHaveBeenCalled();
	flushSync(() => (layout.sidebarView = 'scm'));
	expect(gitLog).toHaveBeenCalledOnce();
	flushSync(() => {
		tocCaretStore.current = 5;
		activeFilePath.current = '/p/dir/b.typ';
	});
	expect(scroll).not.toHaveBeenCalled();
});

it('releases the pinned editor only on sidebar width or slide completion and cancels stale releases', () => {
	vi.useFakeTimers();
	render();
	const sidebar = document.querySelector('aside')!;
	const main = sidebar.parentElement!.lastElementChild as HTMLElement;
	vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 600));
	flushSync(() => (layout.sidebarOpen = false));
	expect(main.style.flexBasis).toBe('700px');
	sidebar.firstElementChild!.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'width', bubbles: true }));
	sidebar.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'opacity' }));
	expect(main.style.flexBasis).toBe('700px');
	sidebar.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'width' }));
	expect(main.style.flex).toBe('');
	flushSync(() => (layout.sidebarOpen = true));
	vi.advanceTimersByTime(200);
	flushSync(() => (layout.sidebarOpen = false));
	sidebar.dispatchEvent(new Event('introend'));
	vi.advanceTimersByTime(160);
	expect(main.style.flexBasis).toBe('700px');
	sidebar.dispatchEvent(new Event('outroend'));
	expect(main.style.flex).toBe('');
	flushSync(() => (layout.sidebarOpen = true));
	expect(main.style.flexBasis).toBe('700px');
	vi.advanceTimersByTime(350);
	expect(main.style.flex).toBe('');
});

it('pins a freshly opened sidebar and removes the pending release on unmount', async () => {
	vi.useFakeTimers();
	layout.sidebarOpen = false;
	render();
	const main = document.querySelector('.overflow-clip')!.lastElementChild as HTMLElement;
	vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 600));
	flushSync(() => (layout.sidebarOpen = true));
	expect(main.style.flexBasis).toBe('900px');
	const sidebar = document.querySelector('aside')!;
	await unmount(app!);
	app = undefined;
	expect(main.style.flex).toBe('');
	main.style.flex = '1 1 auto';
	sidebar.dispatchEvent(new Event('introend'));
	vi.advanceTimersByTime(350);
	expect(main.style.flex).toBe('1 1 auto');
});
