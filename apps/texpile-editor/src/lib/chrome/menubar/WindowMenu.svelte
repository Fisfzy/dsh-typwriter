<script lang="ts">
	import { Menu, Portal } from '@skeletonlabs/skeleton-svelte';
	import MenuBarTrigger from './MenuBarTrigger.svelte';
	import { menuContentClass, menuBarItemClass } from '$lib/menus/menuStyles';
	import { m } from '$lib/paraglide/messages';

	let { index, sidebarOpen, onToggleSidebar }: { index: number; sidebarOpen: boolean; onToggleSidebar?: () => void } = $props();
	let fullscreen = $state(!!document.fullscreenElement);

	function select(value: string) {
		if (value === 'sidebar') onToggleSidebar?.();
		if (value === 'fullscreen') {
			const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
			// The embedding browser can decline a request even when the API is available.
			void change.catch(() => {});
		}
	}
</script>

<svelte:document onfullscreenchange={() => (fullscreen = !!document.fullscreenElement)} />

<Menu onSelect={(d) => select(d.value)}>
	<MenuBarTrigger id="window" {index} label={m.menubar_mac_menu_window()} />
	<Portal>
		<Menu.Positioner>
			<Menu.Content class={menuContentClass}>
				{#if onToggleSidebar}
					<Menu.Item value="sidebar" class={menuBarItemClass}>
						<Menu.ItemText>{sidebarOpen ? m.palette_hide_sidebar() : m.palette_show_sidebar()}</Menu.ItemText>
					</Menu.Item>
				{/if}
				<Menu.Item value="fullscreen" class={menuBarItemClass} disabled={!document.fullscreenEnabled}>
					<Menu.ItemText>{fullscreen ? m.menubar_mac_exit_full_screen() : m.menubar_mac_enter_full_screen()}</Menu.ItemText>
				</Menu.Item>
			</Menu.Content>
		</Menu.Positioner>
	</Portal>
</Menu>
