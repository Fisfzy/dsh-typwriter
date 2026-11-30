<script lang="ts">
	import { Check, Contrast } from '@lucide/svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { PreviewToolbarPlace } from '$lib/preview/PreviewToolbar.svelte';
	import { pagesInverted, togglePagesInverted } from './pagesInverted';

	const props: { place?: PreviewToolbarPlace } = $props();
	const place = $derived(props.place ?? 'bar');

	const inverted = $derived(pagesInverted());
</script>

<button
	class:menu-item={place === 'menu'}
	aria-pressed={inverted}
	onclick={togglePagesInverted}
	aria-label={m.preview_invert_pages()}
	use:tip={m.preview_invert_pages()}
>
	<Contrast size={16} />
	{#if place === 'menu'}{m.preview_invert_pages()}{#if inverted}<Check size={14} class="ml-auto" />{/if}{/if}
</button>
