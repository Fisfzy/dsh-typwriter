<script lang="ts">
	import { Check, Contrast } from '@lucide/svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import type { PreviewToolbarPlace } from '$lib/preview/PreviewToolbar.svelte';
	import { pagesInverted, togglePagesInverted } from './pagesInverted';
	import { m } from '$lib/paraglide/messages';

	const props: { place?: PreviewToolbarPlace } = $props();
	const place = $derived(props.place ?? 'bar');

	const inverted = $derived(pagesInverted());
</script>

<button
	class:menu-item={place === 'menu'}
	aria-pressed={inverted}
	onclick={togglePagesInverted}
	aria-label={m.invert_colors_label()}
	use:tip={m.invert_colors_label()}
>
	<Contrast size={16} />
	{#if place === 'menu'}{m.invert_colors_label()}{#if inverted}<Check size={14} class="ml-auto" />{/if}{/if}
</button>
