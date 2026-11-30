// @vitest-environment jsdom
// The "..." menu of the Typst preview's toolbar, as a narrow pane shows it: every group of one button is a row
// with its name, a switch that is on says so with a check, and the names are the message files' in whichever
// language is set.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TypstPreview from '../../../../src/lib/languages/typst/preview/TypstPreview.svelte';
import { m } from '$lib/paraglide/messages';
import { setLocale } from '$lib/paraglide/runtime';
import { settings, updateSettings } from '$lib/settings';

let frames: FrameRequestCallback[] = [];

beforeEach(() => {
	// jsdom lays nothing out and has no ResizeObserver, and the toolbar asks both to know what to fold
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.stubGlobal(
		'requestAnimationFrame',
		vi.fn((callback: FrameRequestCallback) => frames.push(callback))
	);
	vi.stubGlobal('cancelAnimationFrame', vi.fn());
	setLocale('en');
});

afterEach(() => {
	vi.unstubAllGlobals();
	frames = [];
	document.body.innerHTML = '';
	setLocale('en');
});

/** run the frames the toolbar asked for: each folds one more group while the row overflows */
function runFrames(count: number): void {
	for (let i = 0; i < count; i++) {
		const due = frames;
		frames = [];
		for (const callback of due) callback(0);
	}
	flushSync();
}

/** the preview as the sidebar has it, its pane too narrow for the toolbar: every group that can fold has */
function openNarrow(): ReturnType<typeof mount> {
	const view = mount(TypstPreview, {
		target: document.body,
		props: { host: null, paneDragging: false, onPopout: () => {}, asTabStrip: false }
	});
	flushSync();
	const row = document.querySelector<HTMLElement>('.preview-toolbar')!;
	Object.defineProperty(row, 'clientWidth', { configurable: true, get: () => 120 });
	Object.defineProperty(row, 'scrollWidth', { configurable: true, get: () => 2400 });
	runFrames(12);
	return view;
}

/** open the "..." if it is closed, and give its rows as the words on them. The button is found by where it
 *  stands, not by its name: that was worded in the language of the moment it was drawn */
function menu(): HTMLElement {
	const more = document.querySelector<HTMLButtonElement>('.preview-overflow > button');
	if (!more) throw new Error('no "..." on the toolbar: nothing was folded');
	if (!document.querySelector('.preview-overflow-menu')) more.click();
	flushSync();
	const menu = document.querySelector<HTMLElement>('.preview-overflow-menu');
	if (!menu) throw new Error('the "..." did not open');
	return menu;
}

const words = (button: Element) => (button.textContent ?? '').trim();

describe('the "..." menu of the Typst preview', () => {
	it('is named itself, from the messages', () => {
		const view = openNarrow();
		expect(
			[...document.querySelectorAll('.preview-toolbar button')].some((b) => b.getAttribute('aria-label') === m.preview_more_options())
		).toBe(true);
		unmount(view);
	});

	it('has a name on every group of one button, in the toolbar’s order', () => {
		const view = openNarrow();
		const rows = [...menu().querySelectorAll<HTMLButtonElement>('button.menu-item')].map(words);
		expect(rows).toEqual([
			m.typst_preview_restart(),
			m.typst_preview_copy_source(),
			m.typst_preview_follow_aria(),
			m.typst_preview_agent_edit(),
			m.preview_invert_pages(),
			m.color_vision_button(),
			m.typst_export_toolbar(),
			m.wsview_popout_preview()
		]);
		unmount(view);
	});

	it('leaves no button without its name: a group of one control in the menu is a named row', () => {
		const view = openNarrow();
		const lone = [...menu().querySelectorAll<HTMLElement>(':scope > .preview-toolbar-group')].filter(
			(group) => group.querySelectorAll(':scope > *').length === 1
		);
		expect(lone.length).toBeGreaterThanOrEqual(6);
		for (const group of lone) {
			const control = group.firstElementChild!;
			expect(control, 'a lone control is a button').toBeInstanceOf(HTMLButtonElement);
			expect(control.classList.contains('menu-item')).toBe(true);
			expect(words(control), 'a lone button shows its name').not.toBe('');
		}
		unmount(view);
	});

	it('says a switch is on with a check at its end, and takes it off when the switch is off', () => {
		const followRow = () =>
			[...menu().querySelectorAll<HTMLButtonElement>('button.menu-item')].find((row) => words(row) === m.typst_preview_follow_aria())!;
		const was = settings.current.typstPreviewFollow;
		updateSettings({ typstPreviewFollow: true });
		let view = openNarrow();
		setLocale('en');
		expect(followRow().querySelector('svg.ml-auto')).not.toBeNull();
		unmount(view);
		document.body.innerHTML = '';
		updateSettings({ typstPreviewFollow: false });
		view = openNarrow();
		setLocale('en');
		expect(followRow().querySelector('svg.ml-auto')).toBeNull();
		unmount(view);
		updateSettings({ typstPreviewFollow: was });
	});

	it('names its rows in the language that is set, the invert row among them', async () => {
		const view = openNarrow();
		await setLocale('zh-Hans');
		const rows = [...menu().querySelectorAll<HTMLButtonElement>('button.menu-item')].map(words);
		expect(rows).toContain('反转页面颜色');
		expect(rows).toContain('圈选让 AI 修改');
		expect(rows).toContain('复制选中内容为源码');
		expect(rows).toContain('在独立窗口中打开预览');
		expect(rows).not.toContain('Invert colors');
		unmount(view);
	});
});
