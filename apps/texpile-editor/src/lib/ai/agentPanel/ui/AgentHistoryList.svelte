<script lang="ts">
	// 历史会话列表：Typwriter 自己的会话（Orca 里直接开的对话不在这里），点一条接续（会话流回放消息与工具卡片），
	// 「开新对话」另起一条全新会话（当前会话保留，Orca 里同样可见）。
	// Orca 宿主还能给每条改名（已启动的在 Orca 里同步改）、从列表移除（Orca 不能删会话，只是这里不再显示）。
	import { Check, MessageSquarePlus, Pencil, X } from '@lucide/svelte';
	import { agentSession, restartAgentSession } from '../agentSession.svelte';
	import { agentAutoOpen, setAgentAutoOpen } from '../agentActivity.svelte';
	import { confirmAsk } from '$lib/modals/confirm.svelte';
	import type { ChatInfo } from '../agentPanel.types';

	type Props = {
		/** a popover closes itself after a pick; the empty state has nowhere to close */
		onPicked?: () => void;
	};
	const props: Props = $props();

	// 最新在前；没有时间的（目录缺失）垫底按 id 稳定排序
	const sorted = $derived(
		[...agentSession.chats].sort((a, b) => {
			const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
			const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
			return tb - ta || a.id.localeCompare(b.id);
		})
	);
	const manages = $derived(agentSession.managesChats);

	/** 正在改名的那条与输入框里的名字 */
	let renaming = $state<string | null>(null);
	let draft = $state('');
	let error = $state('');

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

	function titleOf(chat: ChatInfo): string {
		return chat.title ?? chat.id.replace(/^session-/, '').slice(0, 8);
	}

	/** 这条会话用的代理与模型：已启动的一直用启动时的；还没发过消息的写「尚未开始」 */
	function runsOn(chat: ChatInfo): string {
		if (!chat.agent) return '';
		const model = chat.model && chat.model !== 'default' ? chat.model : '默认模型';
		const what = `${chat.agent} · ${model}${chat.reasoningEffort ? ` · ${chat.reasoningEffort}` : ''}`;
		return chat.launched === false ? `${what}（尚未开始）` : what;
	}

	async function resume(id: string): Promise<void> {
		props.onPicked?.();
		await agentSession.openChat(id);
	}

	function beginRename(chat: ChatInfo): void {
		error = '';
		renaming = chat.id;
		draft = titleOf(chat);
	}

	async function commitRename(id: string): Promise<void> {
		if (renaming !== id) return;
		renaming = null;
		const name = draft.trim();
		const current = agentSession.chats.find((c) => c.id === id);
		if (!name || (current && name === titleOf(current))) return;
		error = (await agentSession.renameChat(id, name)) ?? '';
	}

	async function forget(chat: ChatInfo): Promise<void> {
		error = '';
		const ok = await confirmAsk(`从列表移除「${titleOf(chat)}」？`, {
			detail: '只是不再在 Typwriter 里显示；已经开始的对话仍保留在 Orca 的会话记录里。',
			confirmLabel: '移除',
			danger: true
		});
		if (ok) error = (await agentSession.forgetChat(chat.id)) ?? '';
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
			{@const current = chat.id === agentSession.chat}
			<div class="group hover:preset-tonal rounded-base flex w-full items-center gap-1 pr-1 {current ? 'preset-tonal' : ''}">
				{#if renaming === chat.id}
					<span class="text-muted w-6 shrink-0 pl-2 text-right text-xs tabular-nums">#{i + 1}</span>
					<!-- svelte-ignore a11y_autofocus -->
					<input
						class="input min-w-0 flex-1 py-0.5 text-xs"
						aria-label="对话名称"
						autofocus
						bind:value={draft}
						onkeydown={(e) => {
							if (e.key === 'Enter') void commitRename(chat.id);
							else if (e.key === 'Escape') {
								e.stopPropagation();
								renaming = null;
							}
						}}
						onblur={() => void commitRename(chat.id)}
					/>
				{:else}
					<button class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs" title={runsOn(chat)} onclick={() => void resume(chat.id)}>
						<span class="text-muted w-6 shrink-0 text-right tabular-nums">#{i + 1}</span>
						<span class="flex min-w-0 flex-1 flex-col">
							<span class="truncate font-mono">{titleOf(chat)}</span>
							{#if runsOn(chat)}<span class="text-muted truncate text-[10px]">{runsOn(chat)}</span>{/if}
						</span>
						<span class="text-muted shrink-0">{ago(chat.updatedAt)}</span>
						{#if current}<Check class="text-primary-ink size-3.5 shrink-0" />{/if}
					</button>
					{#if manages}
						<button
							class="btn-icon btn-icon-sm text-muted hover:text-primary-ink shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
							title="重命名"
							aria-label="重命名 {titleOf(chat)}"
							onclick={() => beginRename(chat)}><Pencil class="size-3" /></button
						>
						{#if !current}
							<button
								class="btn-icon btn-icon-sm text-muted hover:text-error-ink shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
								title="从列表移除"
								aria-label="从列表移除 {titleOf(chat)}"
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
		圈选发到当前对话时，自动打开 AGENT 面板
	</label>
	{#if agentSession.agentWorkspace}
		<p class="text-muted truncate px-1 text-[11px]" title={agentSession.agentWorkspace}>AGENT 工作区：{agentSession.agentWorkspace}</p>
	{/if}
	{#if agentSession.agentWorkspaceNote}
		<p class="text-warning-ink px-1 text-[11px]">{agentSession.agentWorkspaceNote}（已回退论文文件夹）</p>
	{/if}
	<p class="text-muted px-1 text-[11px] leading-relaxed">
		接续会回放历史消息与工具步骤，上下文延续。这些对话在 Orca 里同样可见；Orca 里直接开的对话不会出现在这里。
	</p>
</div>
