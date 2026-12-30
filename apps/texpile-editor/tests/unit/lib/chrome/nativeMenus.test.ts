// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { hasNativeMenus } from '$lib/workspace/nativeMenu';
import { applyUiLocale } from '$lib/settings';
import { preferencesOpen } from '$lib/stores/dialogStore';
import { m } from '$lib/paraglide/messages';
import TitleBar from '$lib/chrome/TitleBar.svelte';
import WorkspaceMenuBar from '$lib/chrome/WorkspaceMenuBar.svelte';

const platform = vi.hoisted(() => ({ isMac: true, isWindows: false }));
vi.mock('$lib/platform', () => platform);

describe('workspace menus on macOS', () => {
	const openFolder = vi.fn();
	const publishMenuState = vi.fn();
	const detach = vi.fn();
	const onMenuAction = vi.fn(() => detach);
	let cleanup: (() => Promise<void>) | undefined;

	beforeEach(() => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
	});

	afterEach(async () => {
		await cleanup?.();
		cleanup = undefined;
		preferencesOpen.current = false;
		platform.isMac = true;
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	function render(bridge: object) {
		vi.stubGlobal('texpileNative', bridge);
		const title = mount(TitleBar, { target: document.body });
		const menus = mount(WorkspaceMenuBar, { target: document.body, props: { terminalAvailable: true } });
		cleanup = async () => {
			await unmount(menus);
			await unmount(title);
		};
		flushSync();
	}

	it('shows the in-app menu and opens Preferences in an Orca tab with desktop file access', () => {
		vi.stubGlobal('__TYPWRITER_SHIM__', true);
		applyUiLocale('zh-Hans', { reload: false });
		render({ openFolder });
		expect(document.querySelector('[class*="w-[76px]"]')).toBeNull();
		const buttons = Array.from(document.querySelectorAll('nav button'));
		const labels = buttons.map((button) => button.textContent?.trim());
		expect(labels).not.toContain(m.menubar_menu_spelling());
		expect(labels).toEqual([
			'偏好设置…',
			m.menubar_menu_file(),
			m.menubar_menu_edit(),
			m.menubar_menu_view(),
			m.menubar_menu_insert(),
			m.menubar_menu_format(),
			m.menubar_menu_terminal(),
			m.menubar_mac_menu_window(),
			m.menubar_menu_help()
		]);
		const preferences = document.querySelector<HTMLButtonElement>('nav button[title]');
		preferences?.click();
		expect(preferencesOpen.current).toBe(true);
	});

	it('requires desktop file access and both callable methods on macOS', () => {
		for (const bridge of [
			{ openFolder, publishMenuState },
			{ openFolder, onMenuAction },
			{ publishMenuState, onMenuAction },
			{ openFolder, publishMenuState, onMenuAction: true }
		]) {
			vi.stubGlobal('texpileNative', bridge);
			expect(hasNativeMenus()).toBe(false);
		}
		platform.isMac = false;
		vi.stubGlobal('texpileNative', { openFolder, publishMenuState, onMenuAction });
		expect(hasNativeMenus()).toBe(false);
	});

	it('keeps the Electron traffic lights and both directions of the native menu bridge', async () => {
		render({ openFolder, publishMenuState, onMenuAction });
		expect(document.querySelector('[class*="w-[76px]"]')).toBeTruthy();
		expect(document.querySelector('nav')).toBeNull();
		expect(publishMenuState).toHaveBeenCalled();
		expect(onMenuAction).toHaveBeenCalledOnce();
		await cleanup?.();
		cleanup = undefined;
		expect(detach).toHaveBeenCalledOnce();
	});
});
