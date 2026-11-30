<script lang="ts">
	import { MoveHorizontal, Maximize } from '@lucide/svelte';
	import { m } from '$lib/paraglide/messages';
	import { getPdfViewerContext } from './pdf-viewer/context';
	import ZoomMenu from '$lib/preview/zoom/ZoomMenu.svelte';

	const ctx = getPdfViewerContext();
</script>

<ZoomMenu
	scale={ctx.state.scale}
	fits={[
		{ label: m.draft_toolbar_fit_width(), icon: MoveHorizontal, run: ctx.actions.fitWidth },
		{ label: m.pdf_fit_page(), icon: Maximize, run: ctx.actions.fitPage }
	]}
	onscale={(scale) => ctx.actions.setScale(scale)}
/>
