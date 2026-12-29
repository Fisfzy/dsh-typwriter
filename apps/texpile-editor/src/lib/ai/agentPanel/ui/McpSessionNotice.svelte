<script lang="ts">
	import type { McpSessionStatus } from '../agentPanel.types';
	import { mcpSecureStorageFailure } from '../dshPresets';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	let { mcp }: { mcp: McpSessionStatus } = $props();
	const readFailed = $derived(mcpSecureStorageFailure(mcp));
	const cleanReason = $derived(typeof mcp.reason === 'string' ? mcp.reason.trim() : '');
</script>

<div
	class="px-3 pb-1 text-[11px] {readFailed || !mcp.supported || cleanReason ? 'text-warning-ink' : 'text-muted'}"
	data-mcp-session-status
>
	{#if readFailed}
		<p class="text-error-ink" data-mcp-read-failed>{m.mcp_session_read_failed()}</p>
	{/if}
	{#if !mcp.supported}
		<p data-mcp-unsupported>{m.mcp_session_unsupported()}</p>
	{/if}
	<p data-mcp-counts>{m.mcp_session_counts({ configured: mcp.configured, active: mcp.active })}</p>
	{#if cleanReason}
		<p class="break-words" data-mcp-reason>{m.mcp_session_reason({ reason: localizeMainError(cleanReason) })}</p>
	{/if}
</div>
