<script lang="ts">
	// 偏好设置 → AI 助手的外部 HTTP MCP 服务器管理。配置由宿主接口持久化（桌面端由 main 保存并加密 token），
	// 改动在新对话 / 重启对话后生效。
	// Orca 宿主：MCP 由 Orca 全局统一管理并同步给全部 AGENT 对话，这里只读列出、可测连通；
	// 增删与配置（Zotero 等）都在 Orca 的全局设置里做。
	import { onMount } from 'svelte';
	import { McpManagerState } from './mcpManagerState.svelte';
	import { agentSession, restartAgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
	import { inOrca } from '$lib/ai/agentPanel/orcaAgent';
	import McpSessionNotice from '$lib/ai/agentPanel/ui/McpSessionNotice.svelte';
	import { m } from '$lib/paraglide/messages';

	const orca = inOrca();
	const mcpState = new McpManagerState();
	let name = $state('');
	let url = $state('');
	let token = $state('');
	let formError = $state('');

	onMount(() => {
		void mcpState.load();
	});

	async function add(): Promise<void> {
		formError = (await mcpState.add(name, url, token)) ?? '';
		if (!formError) {
			name = '';
			url = '';
			token = '';
		}
	}

	async function restartNow(): Promise<void> {
		mcpState.restartNote = '';
		mcpState.restarting = true;
		try {
			await restartAgentSession(undefined, { fresh: true });
		} catch (e) {
			mcpState.restartNote = e instanceof Error ? e.message : String(e);
		} finally {
			mcpState.restarting = false;
		}
	}
</script>

<div class="border-surface-200-800 border-b py-3">
	<div class="flex items-start justify-between gap-6">
		<div class="min-w-0">
			<div class="text-sm">{m.mcp_mgr_title()}</div>
			<div class="text-muted text-xs">
				{#if orca}
					{m.mcp_mgr_orca_desc()}
				{:else}
					{m.mcp_mgr_desc_before()} <b>{m.mcp_mgr_restart_phrase()}</b>
					{m.mcp_mgr_desc_after()}
				{/if}
			</div>
		</div>
		{#if !orca}
			<button
				type="button"
				class="btn btn-xs preset-tonal shrink-0 text-xs"
				disabled={!mcpState.canMutate}
				onclick={() => void mcpState.addOrRefreshZotero()}>{m.mcp_mgr_zotero_button()}</button
			>
		{/if}
	</div>

	{#if agentSession.mcp}
		<div class="rounded-base surface-100-900 mt-1 py-1">
			<div class="text-muted px-3 pt-1 text-[11px]">{m.mcp_mgr_session_mount_label()}</div>
			<McpSessionNotice mcp={agentSession.mcp} />
		</div>
	{/if}

	{#if mcpState.status === 'unsupported'}
		<p class="text-warning-ink px-1 pt-2 text-xs">{mcpState.unsupported}</p>
	{:else if mcpState.servers === null && (mcpState.status === 'idle' || mcpState.status === 'loading')}
		<p class="text-muted px-1 py-3 text-center text-xs">{m.mcp_mgr_loading()}</p>
	{:else}
		{#if mcpState.status === 'error'}
			<div class="flex items-center justify-between gap-2 px-1 pt-2">
				<p class="text-error-ink text-xs" role="alert">{mcpState.loadError || mcpState.saveError || m.mcp_mgr_op_failed()}</p>
				<button type="button" class="btn btn-xs preset-tonal shrink-0 text-xs" onclick={() => void mcpState.load()}>
					{m.agent_panel_try_again()}
				</button>
			</div>
		{:else if mcpState.status === 'conflict'}
			<div class="flex items-center justify-between gap-2 px-1 pt-2">
				<p class="text-error-ink text-xs" role="alert">
					{mcpState.saveError || m.main_err_mcp_conflict()}
				</p>
				<button type="button" class="btn btn-xs preset-tonal shrink-0 text-xs" onclick={() => void mcpState.load()}>
					{m.mcp_mgr_reload()}
				</button>
			</div>
		{/if}
		{#if mcpState.servers !== null}
			<div class="mt-2 flex flex-col gap-1">
				{#each mcpState.servers as s (s.name)}
					<div class="surface-100-900 rounded-base flex items-center gap-2 border px-2 py-1.5">
						<span class="preset-tonal-primary-500 rounded-full px-1.5 py-0.5 text-[10px] uppercase">{s.name}</span>
						<span class="text-muted min-w-0 flex-1 truncate text-xs" title={s.url}>{s.url}</span>
						{#if s.hasToken}
							<span class="text-muted shrink-0 text-[10px]" title={m.mcp_mgr_token_saved_title()}>{m.mcp_mgr_token_configured()}</span>
						{/if}
						{#if mcpState.results[s.name]}
							<span
								class="shrink-0 text-xs {mcpState.results[s.name].ok ? 'text-success-ink' : 'text-error-ink'}"
								title={mcpState.results[s.name].text}
							>
								{mcpState.results[s.name].text.slice(0, 28)}
							</span>
						{/if}
						<button
							type="button"
							class="btn btn-xs preset-tonal shrink-0 px-1.5 text-[11px]"
							disabled={mcpState.testing === s.name}
							onclick={() => void mcpState.test(s)}
						>
							{mcpState.testing === s.name ? m.mcp_mgr_testing() : m.mcp_mgr_test()}
						</button>
						{#if !orca}
							<button
								type="button"
								class="btn-icon btn-icon-xs hover:preset-tonal hover:text-error-ink shrink-0"
								aria-label={m.mcp_mgr_remove_server({ name: s.name })}
								disabled={!mcpState.canMutate}
								onclick={() => void mcpState.remove(s.name)}>✕</button
							>
						{/if}
					</div>
				{/each}
				{#if mcpState.servers.length === 0 && mcpState.status === 'ready'}
					<p class="text-muted px-1 py-1 text-xs">{orca ? m.mcp_mgr_orca_empty() : m.mcp_mgr_empty_hint()}</p>
				{/if}
			</div>
		{/if}

		{#if !orca}
			<div class="mt-2 flex flex-wrap items-center gap-1">
				<input
					class="input w-28 text-xs"
					placeholder={m.mcp_mgr_name_placeholder()}
					aria-label={m.mcp_mgr_name_label()}
					bind:value={name}
				/>
				<input
					class="input min-w-40 flex-1 text-xs"
					placeholder="http://127.0.0.1:23119/…/mcp"
					aria-label={m.mcp_mgr_url_label()}
					bind:value={url}
				/>
				<input
					class="input w-36 text-xs"
					type="password"
					autocomplete="off"
					placeholder={m.mcp_mgr_token_placeholder()}
					aria-label="MCP token"
					bind:value={token}
				/>
				<button
					type="button"
					class="btn btn-xs preset-tonal text-xs"
					disabled={!name.trim() || !url.trim() || !mcpState.canMutate}
					onclick={() => void add()}>{m.mcp_mgr_add()}</button
				>
			</div>
			{#if formError && mcpState.status !== 'conflict'}
				<p class="text-error-ink mt-1.5 px-1 text-xs">{formError}</p>
			{/if}
			{#if mcpState.zoteroNote}
				<p class="text-warning-ink mt-1.5 px-1 text-xs">{mcpState.zoteroNote}</p>
			{/if}
			{#if mcpState.changed}
				<div class="rounded-base preset-tonal mt-2 flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 text-xs">
					<span>{m.mcp_mgr_saved_lead()} <b>{m.mcp_mgr_saved_phrase()}</b> {m.mcp_mgr_saved_tail()}</span>
					<button
						type="button"
						class="btn btn-xs preset-filled-primary-500 shrink-0 text-xs"
						disabled={agentSession.state !== 'ready' || mcpState.restarting}
						title={agentSession.state === 'ready' ? m.mcp_mgr_restart_now_hint() : m.mcp_mgr_restart_unavailable_hint()}
						onclick={() => void restartNow()}
					>
						{mcpState.restarting ? m.mcp_mgr_restarting() : m.mcp_mgr_restart_now()}
					</button>
				</div>
				{#if mcpState.restartNote}
					<p class="text-error-ink mt-1 px-1 text-xs">{mcpState.restartNote}</p>
				{/if}
			{/if}
		{/if}
	{/if}
</div>
