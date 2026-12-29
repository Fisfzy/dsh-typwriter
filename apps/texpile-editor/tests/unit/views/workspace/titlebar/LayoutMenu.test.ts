// @vitest-environment jsdom
import { it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import LayoutMenu from '../../../../../src/views/workspace/titlebar/LayoutMenu.svelte';
import { layout } from '../../../../../src/lib/storage/layout';
import { setLocale } from '$lib/paraglide/runtime';

let app: Record<string, unknown> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	setLocale('en', { reload: false });
});

const panes = { sidebarOpen: true, pdfPaneOpen: true, pdfPopout: false, toggleSidebar() {}, togglePdfPane() {}, setPdfPopout() {} };
const termDock = { available: false, visible: false, toggle() {} };

function openMenu(splittable: boolean) {
	app = mount(LayoutMenu, {
		target: document.body.appendChild(document.createElement('div')),
		props: { panes, termDock, splittable } as never
	});
	flushSync();
	document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click();
	flushSync();
}

function item(label: string): HTMLButtonElement {
	return [...document.querySelectorAll<HTMLButtonElement>('[role=menu] button')].find((b) => b.textContent?.trim() === label)!;
}

// its click-away layer stayed up after a Preview item, and ate the next click anywhere in the window
it.each(['Split the preview', 'Open preview in its own window'])('closes after %s', (label) => {
	openMenu(true);
	item(label).click();
	flushSync();
	expect(document.querySelector('[role=menu]')).toBeNull();
});

it('leaves the split alone where the preview cannot split', () => {
	const before = layout.current.pdfSplit;
	openMenu(false);
	const split = item('Split the preview');
	expect(split.getAttribute('aria-disabled')).toBe('true');
	expect(split.getAttribute('data-tip')).toBe('Only a compiled PDF can be split');
	split.click();
	flushSync();
	expect(layout.current.pdfSplit).toBe(before);
	expect(document.querySelector('[role=menu]')).not.toBeNull();
});

it('localizes the three-column layout option per UI locale', async () => {
	try {
		for (const [locale, label] of [
			['en', 'Three columns'],
			['zh-Hans', '横向三栏'],
			['zh-Hant', '橫向三欄']
		] as const) {
			if (app) await unmount(app);
			app = null;
			document.body.innerHTML = '';
			setLocale(locale, { reload: false });
			openMenu(true);
			const radios = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
			const three = radios.find((b) => b.getAttribute('aria-label') === label);
			expect(three, `three-column radio for ${locale}`).toBeDefined();
			expect(three!.getAttribute('data-tip')).toBe(label);
		}
	} finally {
		setLocale('en', { reload: false });
	}
});
