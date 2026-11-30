// @vitest-environment jsdom
// The "..." menu of the PDF viewer's toolbar: every row is named, from the message files, in whichever language
// is set. Its rows used to be named in English alone, under tooltips that were Chinese.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { PresentationModeState, type PdfViewerActions, type PdfViewerContext, type PdfViewerState } from '$lib/pdf-view/pdf-viewer/context';
import PdfToolbarHost from './pdfToolbarHost.svelte';
import { m } from '$lib/paraglide/messages';
import { setLocale } from '$lib/paraglide/runtime';

beforeEach(() => {
	// jsdom has no ResizeObserver, which the toolbar asks for to know what to fold
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	setLocale('en');
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
	setLocale('en');
});

/** a viewer with three pages and every action there, doing nothing */
function viewer(): PdfViewerContext {
	const nothing = () => undefined;
	const never = async () => undefined;
	const actions: PdfViewerActions = {
		zoomIn: nothing,
		zoomOut: nothing,
		fitWidth: nothing,
		fitPage: nothing,
		setScale: nothing,
		rotateClockwise: nothing,
		rotateCounterClockwise: nothing,
		goToPage: nothing,
		search: never,
		searchNext: nothing,
		searchPrevious: nothing,
		clearSearch: nothing,
		savePdf: never,
		enterPresentationMode: async () => true,
		exitPresentationMode: never
	};
	const state: PdfViewerState = {
		loading: false,
		error: null,
		totalPages: 3,
		currentPage: 1,
		scale: 1,
		rotation: 0,
		searchQuery: '',
		searchCurrent: 0,
		searchTotal: 0,
		isSearching: false,
		presentationMode: PresentationModeState.NORMAL,
		canSavePdf: true
	};
	return {
		state,
		actions,
		src: 'paper.pdf',
		views: [{ state, actions }],
		activeView: { state, actions },
		_attachView: () => {
			throw new Error('no view attaches under a toolbar');
		},
		_setSrcDataForDownload: nothing
	};
}

function openToolbar(): ReturnType<typeof mount> {
	const view = mount(PdfToolbarHost, { target: document.body, props: { ctx: viewer() } });
	flushSync();
	return view;
}

/** open the "..." if it is closed, and give the menu */
function menu(): HTMLElement {
	const more = document.querySelector<HTMLButtonElement>('.preview-overflow > button');
	if (!more) throw new Error('no "..." on the toolbar');
	if (!document.querySelector('.preview-overflow-menu')) more.click();
	flushSync();
	const found = document.querySelector<HTMLElement>('.preview-overflow-menu');
	if (!found) throw new Error('the "..." did not open');
	return found;
}

const words = (button: Element) => (button.textContent ?? '').trim();
const rows = () => [...menu().querySelectorAll<HTMLButtonElement>('button.menu-item')].map(words);

describe('the "..." menu of the PDF viewer', () => {
	it('names every row, in the toolbar’s order', () => {
		const view = openToolbar();
		expect(rows()).toEqual([
			m.pdf_rotate(),
			m.preview_invert_pages(),
			m.color_vision_button(),
			m.pdf_presentation(),
			m.draft_toolbar_save_pdf()
		]);
		unmount(view);
	});

	it('leaves no button without its name', () => {
		const view = openToolbar();
		const buttons = [...menu().querySelectorAll<HTMLButtonElement>('.preview-toolbar-group > button')];
		expect(buttons.length).toBeGreaterThanOrEqual(5);
		for (const button of buttons) expect(words(button), 'a button in the menu shows its name').not.toBe('');
		unmount(view);
	});

	it('is named itself, from the messages', () => {
		const view = openToolbar();
		expect(document.querySelector<HTMLButtonElement>('.preview-overflow > button')?.getAttribute('aria-label')).toBe(
			m.preview_more_options()
		);
		unmount(view);
	});

	it('names its rows in the language that is set', async () => {
		const view = openToolbar();
		await setLocale('zh-Hans');
		expect(rows()).toEqual(['顺时针旋转', '反转页面颜色', '模拟色觉', '演示模式', '保存 PDF']);
		expect(rows()).not.toContain('Rotate');
		unmount(view);
	});
});
