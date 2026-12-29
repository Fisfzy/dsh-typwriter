<script lang="ts">
	import { pendingPaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
	import { toaster } from '$lib/modals/toaster-svelte';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	let edit = $derived(pendingPaperEdit.current);
	let applying = $state(false);
	let refused = $state.raw<typeof pendingPaperEdit.current>(null);
	let stale = $derived(refused !== null && refused === edit);

	$effect(() => {
		if (edit !== null && !edit.isCurrent()) pendingPaperEdit.current = null;
	});

	function discard(): void {
		pendingPaperEdit.current = null;
		refused = null;
	}

	async function accept(): Promise<void> {
		const proposal = edit;
		if (!proposal || applying || stale) return;
		applying = true;
		try {
			if (!(await proposal.accept())) {
				if (edit === proposal) refused = proposal;
				return;
			}
			if (edit === proposal) discard();
			toaster.success({ title: m.paper_proposal_applied() });
		} catch (e) {
			toaster.error({
				title: m.paper_proposal_apply_failed(),
				description: localizeMainError(e instanceof Error ? e.message : String(e))
			});
		} finally {
			applying = false;
		}
	}
</script>

{#if edit}
	<section
		aria-labelledby="paper-proposal-title"
		class="bg-surface-100-900 border-surface-300-700 rounded-container fixed right-3 bottom-4 left-3 z-[90] ml-auto flex max-h-[75dvh] max-w-2xl flex-col gap-3 overflow-auto border p-4 text-sm shadow-xl"
	>
		<div class="min-w-0">
			<h2 id="paper-proposal-title" class="font-semibold">{m.paper_proposal_title()}</h2>
			<p class="text-muted truncate font-mono text-xs" title={edit.file}>{edit.file}:{edit.fromLine}–{edit.toLine}</p>
			<p class="text-muted mt-1 [overflow-wrap:anywhere]">{edit.intent}</p>
		</div>
		<div class="grid min-w-0 gap-2 sm:grid-cols-2">
			<div class="min-w-0">
				<h3 class="text-error-ink mb-1 text-xs font-semibold">{m.paper_proposal_original()}</h3>
				<pre
					class="preset-tonal-error rounded-base max-h-[34dvh] overflow-auto p-2 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">{edit.before}</pre>
			</div>
			<div class="min-w-0">
				<h3 class="text-success-ink mb-1 text-xs font-semibold">{m.paper_proposal_suggested()}</h3>
				<pre
					class="preset-tonal-success rounded-base max-h-[34dvh] overflow-auto p-2 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">{edit.after ||
						m.paper_proposal_delete_selection()}</pre>
			</div>
		</div>
		<p class="text-muted text-xs" role="status">
			{stale ? m.paper_proposal_stale_note() : m.paper_proposal_preview_note()}
		</p>
		<div class="flex justify-end gap-2">
			<button type="button" class="btn btn-sm preset-tonal" disabled={applying} onclick={discard}>{m.agent_panel_deny()}</button>
			<button type="button" class="btn btn-sm preset-filled-primary-500" disabled={applying || stale} onclick={accept}>
				{applying ? m.paper_proposal_checking() : m.paper_proposal_accept()}
			</button>
		</div>
	</section>
{/if}
