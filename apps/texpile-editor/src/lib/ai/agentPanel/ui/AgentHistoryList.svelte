<script lang="ts">
	// 历史会话列表：DSH 保存的会话（session/list），点一条接续（会话流回放消息与工具卡片），
	// 「开新对话」另起一条全新会话（当前会话保留，DSH 侧栏同步可见可管理）。
	import { Check, MessageSquarePlus, Pencil, X } from '@lucide/svelte';
	import { agentSession, restartAgentSession } from '../agentSession.svelte';
	import { agentAutoOpen, setAgentAutoOpen } from '../agentActivity.svelte';
	import type { ChatInfo } from '../agentPanel.types';

	type Props = {
		/** a popover closes itself after a pick; the empty state has nowhere to close */
		onPicked?: () => void;
	};
	const props: Props = $props();
	let renamingId = $state<string | null>(null);
	let titleDraft = $state('');
	let error = $state('');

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
		if (min < 1) return '刚刚';
		if (min < 60) return `${min} 分钟前`;
		const h = Math.round(min / 60);
		if (h < 24) return `${h} 小时前`;
		const d = Math.round(h / 24);
		if (d < 30) return `${d} 天前`;
		return new Date(ms < 0 ? Date.now() : Date.parse(iso)).toLocaleDateString();
	}

	async function resume(id: string): Promise<void> {
		props.onPicked?.();
		await agentSession.openChat(id);
	}

	function beginRename(chat: ChatInfo): void {
		renamingId = chat.id;
		titleDraft = chat.title ?? chat.id.replace(/^session-/, '').slice(0, 8);
		error = '';
	}

	async function saveRename(chat: ChatInfo): Promise<void> {
		error = (await agentSession.renameChat(chat.id, titleDraft)) ?? '';
		if (!error) renamingId = null;
	}

	async function forget(chat: ChatInfo): Promise<void> {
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
		<span class="text-muted text-xs">历史对话（{sorted.length}）</span>
		<!-- 开新对话就摆在历史标题旁边，一眼可见 -->
		<button
			class="hover:preset-tonal text-muted hover:text-primary-ink rounded-base flex items-center gap-1 px-1.5 py-0.5 text-[11px]"
			title="开新对话"
			onclick={() => {
				props.onPicked?.();
				void restartAgentSession(undefined, { fresh: true });
			}}
		>
			<MessageSquarePlus class="size-3" />新对话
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
						aria-label="对话名称"
						bind:value={titleDraft}
						onkeydown={(e) => onRenameKeydown(e, chat)}
					/>
					<button
						class="btn-icon btn-icon-sm text-primary-ink shrink-0"
						title="保存名称"
						aria-label="保存名称"
						onclick={() => void saveRename(chat)}><Check class="size-3.5" /></button
					>
					<button
						class="btn-icon btn-icon-sm text-muted shrink-0"
						title="取消重命名"
						aria-label="取消重命名"
						onclick={() => (renamingId = null)}><X class="size-3" /></button
					>
				{:else}
					<button class="hover:text-primary-ink min-w-0 flex-1 truncate py-0.5 text-left font-mono" onclick={() => void resume(chat.id)}>
						{chat.title ?? chat.id.replace(/^session-/, '').slice(0, 8)}
					</button>
					<span class="text-muted shrink-0">{ago(chat.updatedAt)}</span>
					{#if chat.id === agentSession.chat}<Check class="text-primary-ink size-3.5 shrink-0" />{/if}
					{#if agentSession.managesChats}
						<button
							class="btn-icon btn-icon-sm text-muted shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
							title="在 Typwriter 中重命名"
							aria-label="在 Typwriter 中重命名 {chat.title ?? chat.id}"
							onclick={() => beginRename(chat)}><Pencil class="size-3" /></button
						>
						{#if chat.id !== agentSession.chat}
							<button
								class="btn-icon btn-icon-sm text-muted hover:text-error-ink shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
								title="从 Typwriter 列表移除"
								aria-label="从 Typwriter 列表移除 {chat.title ?? chat.id}"
								onclick={() => void forget(chat)}><X class="size-3" /></button
							>
						{/if}
					{/if}
				{/if}
			</div>
		{:else}
			<p class="text-muted px-2 py-3 text-center text-xs">还没有历史对话</p>
		{/each}
	</div>
	{#if error}
		<p class="text-error-ink px-1 text-[11px]">{error}</p>
	{/if}
	<label class="text-muted flex cursor-pointer items-center gap-1.5 px-1 text-[11px]">
		<input
			type="checkbox"
			class="checkbox scale-75"
			checked={agentAutoOpen()}
			onchange={(e) => setAgentAutoOpen(e.currentTarget.checked)}
		/>
		圈选发送后自动打开 AGENT 面板
	</label>
	{#if agentSession.agentWorkspace}
		<p class="text-muted truncate px-1 text-[11px]" title={agentSession.agentWorkspace}>AGENT 工作区：{agentSession.agentWorkspace}</p>
	{/if}
	{#if agentSession.agentWorkspaceNote}
		<p class="text-warning-ink px-1 text-[11px]">{agentSession.agentWorkspaceNote}（已回退论文文件夹）</p>
	{/if}
	<p class="text-muted px-1 text-[11px] leading-relaxed">
		列表仅显示由 Typwriter 管理的对话；重命名仅作用于 Typwriter，从列表移除不会删除 DSH 中的会话。
	</p>
</div>
