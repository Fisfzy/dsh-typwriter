<script lang="ts">
	// 历史会话列表：Typwriter 自己的会话（Orca 里直接开的对话不在这里），点一条接续（会话流回放消息与工具卡片），
	// 「开新对话」另起一条全新会话（当前会话保留，Orca 里同样可见）。
	// Orca 宿主还能给每条改名（已启动的在 Orca 里同步改）、从列表移除（Orca 不能删会话，只是这里不再显示）。
	import { Check, MessageSquarePlus, Pencil, X } from '@lucide/svelte';
	import { agentSession, restartAgentSession } from '../agentSession.svelte';
	import { agentAutoOpen, setAgentAutoOpen } from '../agentActivity.svelte';
	import { confirmAsk } from '$lib/modals/confirm.svelte';
	import { inOrca } from '../orcaAgent';
	import type { ChatInfo } from '../agentPanel.types';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	type Props = {
		/** a popover closes itself after a pick; the empty state has nowhere to close */
		onPicked?: () => void;
	};
	const props: Props = $props();
	let renamingId = $state<string | null>(null);
	let titleDraft = $state('');
	let error = $state('');
	// Orca: removing drops the conversation from Orca's list for good, so it asks first
	const orca = inOrca();

	// 最新在前；没有时间的（目录缺失）垫底按 id 稳定排序
	const sorted = $derived(
		[...agentSession.chats].sort((a, b) => {
			const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
			const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
			return tb - ta || a.id.localeCompare(b.id);
		})
	);

	function ago(iso: string | null): string {
		if (!iso) return '';
		const ms = Date.now() - Date.parse(iso);
		if (!Number.isFinite(ms) || ms < 0) return '';
		const min = Math.round(ms / 60000);
		if (min < 1) return m.agent_hist_just_now();
		if (min < 60) return min === 1 ? m.agent_hist_minutes_ago_one({ count: min }) : m.agent_hist_minutes_ago_other({ count: min });
		const h = Math.round(min / 60);
		if (h < 24) return h === 1 ? m.agent_hist_hours_ago_one({ count: h }) : m.agent_hist_hours_ago_other({ count: h });
		const d = Math.round(h / 24);
		if (d < 30) return d === 1 ? m.agent_hist_days_ago_one({ count: d }) : m.agent_hist_days_ago_other({ count: d });
		return new Date(ms < 0 ? Date.now() : Date.parse(iso)).toLocaleDateString();
	}

	function titleOf(chat: ChatInfo): string {
		return chat.title ?? chat.id.replace(/^session-/, '').slice(0, 8);
	}

	/** what a conversation runs: the agent and the model it launched with, which a launched one keeps; one that has
	 *  not launched yet says so */
	function runsOn(chat: ChatInfo): string {
		if (!chat.agent) return '';
		const model = chat.model && chat.model !== 'default' ? chat.model : m.agent_model_default_name();
		const what = chat.reasoningEffort ? `${chat.agent} · ${model} · ${chat.reasoningEffort}` : `${chat.agent} · ${model}`;
		return chat.launched === false ? m.agent_hist_runs_on_unstarted({ runsOn: what }) : what;
	}

	async function resume(id: string): Promise<void> {
		if (agentSession.chatLoading || agentSession.state !== 'ready') return;
		props.onPicked?.();
		await agentSession.openChat(id);
	}

	function beginRename(chat: ChatInfo): void {
		renamingId = chat.id;
		titleDraft = titleOf(chat);
		error = '';
	}

	async function saveRename(chat: ChatInfo): Promise<void> {
		error = (await agentSession.renameChat(chat.id, titleDraft)) ?? '';
		if (!error) renamingId = null;
	}

	async function forget(chat: ChatInfo): Promise<void> {
		error = '';
		if (orca) {
			const ok = await confirmAsk(m.agent_hist_remove_confirm_title({ name: titleOf(chat) }), {
				detail: m.agent_hist_remove_confirm_detail(),
				confirmLabel: m.agent_hist_remove_confirm_ok(),
				danger: true
			});
			if (!ok) return;
		}
		error = (await agentSession.forgetChat(chat.id)) ?? '';
	}

	function onRenameKeydown(e: KeyboardEvent, chat: ChatInfo): void {
		if (e.key === 'Enter') {
			e.preventDefault();
			void saveRename(chat);
		} else if (e.key === 'Escape') {
			renamingId = null;
			error = '';
		}
	}
</script>

<div class="flex min-h-0 flex-col gap-1">
	<div class="flex items-center justify-between px-1">
		<span class="text-muted text-xs">{m.agent_hist_heading({ count: sorted.length })}</span>
		<!-- 开新对话就摆在历史标题旁边，一眼可见 -->
		<button
			class="hover:preset-tonal text-muted hover:text-primary-ink rounded-base flex items-center gap-1 px-1.5 py-0.5 text-[11px]"
			title={m.agent_panel_new_chat()}
			disabled={agentSession.chatLoading}
			onclick={() => {
				props.onPicked?.();
				void restartAgentSession(undefined, { fresh: true });
			}}
		>
			<MessageSquarePlus class="size-3" />{m.agent_panel_new_chat()}
		</button>
	</div>
	<div class="max-h-56 overflow-y-auto">
		{#each sorted as chat, i (chat.id)}
			<div
				class="group rounded-base flex w-full items-center gap-1 px-1 py-1 text-xs {chat.id === agentSession.chat ? 'preset-tonal' : ''}"
			>
				<span class="text-muted w-6 shrink-0 text-right tabular-nums">#{i + 1}</span>
				{#if renamingId === chat.id}
					<input
						class="input min-w-0 flex-1 py-0 font-mono text-xs"
						aria-label={m.agent_hist_name_label()}
						bind:value={titleDraft}
						onkeydown={(e) => onRenameKeydown(e, chat)}
					/>
					<button
						class="btn-icon btn-icon-sm text-primary-ink shrink-0"
						title={m.agent_hist_save_name()}
						aria-label={m.agent_hist_save_name()}
						onclick={() => void saveRename(chat)}><Check class="size-3.5" /></button
					>
					<button
						class="btn-icon btn-icon-sm text-muted shrink-0"
						title={m.agent_hist_cancel_rename()}
						aria-label={m.agent_hist_cancel_rename()}
						onclick={() => (renamingId = null)}><X class="size-3" /></button
					>
				{:else}
					{@const runs = runsOn(chat)}
					<button
						class="hover:text-primary-ink min-w-0 flex-1 py-0.5 text-left font-mono"
						disabled={agentSession.chatLoading || agentSession.state !== 'ready'}
						onclick={() => void resume(chat.id)}
					>
						<span class="block truncate">{titleOf(chat)}</span>
						{#if runs}<span class="text-muted block truncate text-[10px]">{runs}</span>{/if}
					</button>
					<span class="text-muted shrink-0">{ago(chat.updatedAt)}</span>
					{#if chat.id === agentSession.chat}<Check class="text-primary-ink size-3.5 shrink-0" />{/if}
					{#if agentSession.managesChats}
						<button
							class="btn-icon btn-icon-sm text-muted shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
							title={m.agent_hist_rename_tip()}
							aria-label={m.agent_hist_rename_aria({ name: chat.title ?? chat.id })}
							onclick={() => beginRename(chat)}><Pencil class="size-3" /></button
						>
						{#if chat.id !== agentSession.chat}
							<button
								class="btn-icon btn-icon-sm text-muted hover:text-error-ink shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
								title={m.agent_hist_remove_tip()}
								aria-label={m.agent_hist_remove_aria({ name: chat.title ?? chat.id })}
								onclick={() => void forget(chat)}><X class="size-3" /></button
							>
						{/if}
					{/if}
				{/if}
			</div>
		{:else}
			{#if !agentSession.chatsError}
				<p class="text-muted px-2 py-3 text-center text-xs">{m.agent_hist_empty()}</p>
			{/if}
		{/each}
	</div>
	{#if agentSession.chatsLoading}
		<p class="text-muted px-1 text-[11px]" role="status">{m.agent_hist_loading()}</p>
	{/if}
	{#if agentSession.chatLoading}
		<p class="text-muted px-1 text-[11px]" role="status">{m.agent_hist_restoring()}</p>
	{/if}
	{#if error}
		<p class="text-error-ink px-1 text-[11px]">{localizeMainError(error)}</p>
	{/if}
	{#if agentSession.chatsError}
		<p class="text-error-ink px-1 text-[11px]" role="alert">
			{m.agent_hist_load_failed({ error: localizeMainError(agentSession.chatsError) })}
			<button
				type="button"
				class="btn btn-xs preset-tonal ml-1"
				disabled={agentSession.chatsLoading}
				onclick={() => void agentSession.listChats()}>{m.agent_panel_try_again()}</button
			>
		</p>
	{/if}
	<label class="text-muted flex cursor-pointer items-center gap-1.5 px-1 text-[11px]">
		<input
			type="checkbox"
			class="checkbox scale-75"
			checked={agentAutoOpen()}
			onchange={(e) => setAgentAutoOpen(e.currentTarget.checked)}
		/>
		{orca ? m.agent_hist_auto_open_orca() : m.agent_hist_auto_open()}
	</label>
	{#if agentSession.agentWorkspace}
		<p class="text-muted truncate px-1 text-[11px]" title={agentSession.agentWorkspace}>
			{m.agent_ws_label({ path: agentSession.agentWorkspace })}
		</p>
	{/if}
	{#if agentSession.agentWorkspaceNote}
		<p class="text-warning-ink px-1 text-[11px]">{m.agent_ws_fallback_reason({ reason: agentSession.agentWorkspaceNote })}</p>
	{/if}
	<p class="text-muted px-1 text-[11px] leading-relaxed">
		{#if orca}
			{m.agent_hist_orca_note()}
		{:else if agentSession.managesChats}
			{m.agent_hist_managed_note()}
		{:else}
			{m.agent_hist_acp_note()}
		{/if}
	</p>
</div>
