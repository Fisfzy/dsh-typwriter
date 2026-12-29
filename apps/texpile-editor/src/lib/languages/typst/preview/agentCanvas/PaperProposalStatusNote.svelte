<script lang="ts">
	import { localizePaperProposalReason, paperProposalCapability, retryPaperProposalProbe } from './paperProposalCapability.svelte';
	import { m } from '$lib/paraglide/messages';

	const reasonText = $derived(localizePaperProposalReason(paperProposalCapability.reason));
</script>

{#if paperProposalCapability.status === 'unavailable'}
	<span class="text-warning-ink flex max-w-full items-center gap-1 text-[11px]">
		<span class="max-w-56 truncate" data-paper-proposal-reason title={reasonText}>{reasonText}</span>
		<button
			type="button"
			class="btn btn-xs preset-tonal shrink-0 px-1.5 text-[11px]"
			data-paper-proposal-retry
			aria-label={m.paper_proposal_retry_aria()}
			title={m.paper_proposal_retry_title()}
			onclick={() => void retryPaperProposalProbe()}>{m.agent_panel_try_again()}</button
		>
	</span>
{/if}
