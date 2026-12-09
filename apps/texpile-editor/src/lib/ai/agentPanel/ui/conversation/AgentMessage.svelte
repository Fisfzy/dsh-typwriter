<script lang="ts">
	import { Bot, CircleAlert } from '@lucide/svelte';
	import { renderMarkdown } from '../../agentMarkdown';
	import AgentFilePill from '../AgentFilePill.svelte';
	import { imageUrl } from '../../attach/pastedImages';
	import { previewedImage } from '../AgentImagePreview.svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { Attached, PastedImage } from '../../agentPanel.types';

	type Props = { kind: 'user' | 'agent' | 'error'; text: string; agent: string; attached?: Attached[] | null; images?: PastedImage[] };
	const props: Props = $props();
	const html = $derived(props.kind === 'agent' ? renderMarkdown(props.text) : '');
</script>

{#if props.kind === 'user'}
	<!-- what it went with above it, as chats show what was attached -->
	<div class="ms-auto flex w-fit max-w-[88%] flex-col items-end gap-1.5">
		{#if props.attached?.length}
			<div class="flex flex-wrap justify-end gap-1">
				{#each props.attached as a (a.path + (a.lines ? `#${a.lines.first}` : ''))}
					<AgentFilePill attached={a} />
				{/each}
			</div>
		{/if}
		{#if props.images?.length}
			<div class="flex flex-wrap justify-end gap-1">
				{#each props.images as image, i (i)}
					<button
						type="button"
						class="cursor-zoom-in"
						use:tip={m.agent_panel_image_preview()}
						onclick={() => (previewedImage.current = image)}
					>
						<img
							src={imageUrl(image)}
							alt={m.agent_panel_image()}
							class="border-surface-200-800 rounded-container max-h-32 max-w-full border object-contain"
						/>
					</button>
				{/each}
			</div>
		{/if}
		{#if props.text.trim()}
			<p
				class="border-surface-200-800 bg-surface-100-900 max-w-full rounded-xl rounded-ee-sm border px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
			>
				{props.text}
			</p>
		{/if}
	</div>
{:else if props.kind === 'agent'}
	<div class="min-w-0">
		<div class="mb-1.5 flex min-w-0 items-center gap-2">
			<span class="bg-primary-tint text-primary-ink grid size-6 shrink-0 place-items-center rounded-md">
				<Bot class="size-3.5" />
			</span>
			<span class="truncate text-xs font-semibold">{props.agent}</span>
		</div>
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdown-it with html off: the agent's own HTML stays text -->
		<div class="agent-markdown text-sm leading-relaxed [overflow-wrap:anywhere]">{@html html}</div>
	</div>
{:else}
	<p
		class="border-error-wash bg-error-tonal text-error-ink flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap"
	>
		<CircleAlert class="mt-0.5 size-4 shrink-0" /><span class="min-w-0 [overflow-wrap:anywhere]">{props.text}</span>
	</p>
{/if}

<style>
	.agent-markdown :global(p) {
		margin: 0 0 0.5rem;
	}
	.agent-markdown > :global(:last-child) {
		margin-bottom: 0;
	}
	.agent-markdown :global(img) {
		max-width: 100%;
	}
	.agent-markdown :global(:is(ul, ol)) {
		margin: 0.15rem 0 0.35rem;
		padding-inline-start: 1.25rem;
		list-style: revert;
	}
	.agent-markdown :global(code) {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
		padding: 0 0.25rem;
		border-radius: var(--radius-base);
		background-color: color-mix(in oklab, currentColor 10%, transparent);
	}
	.agent-markdown :global(pre) {
		margin: 0.25rem 0 0.5rem;
		padding: 0.5rem 0.75rem;
		overflow-x: auto;
		border-radius: var(--radius-base);
		background-color: color-mix(in oklab, currentColor 7%, transparent);
	}
	.agent-markdown :global(pre code) {
		padding: 0;
		background: none;
	}
	.agent-markdown :global(.agent-table) {
		margin: 0.25rem 0 0.5rem;
		overflow-x: auto;
	}
	.agent-markdown :global(table) {
		border-collapse: collapse;
	}
	.agent-markdown :global(:is(th, td)) {
		padding: 0.25rem 0.6rem;
		border: 1px solid color-mix(in oklab, currentColor 18%, transparent);
		text-align: start;
		vertical-align: top;
	}
	.agent-markdown :global(th) {
		font-weight: 600;
		background-color: color-mix(in oklab, currentColor 7%, transparent);
	}
</style>
