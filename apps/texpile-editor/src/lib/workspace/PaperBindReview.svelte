<script lang="ts">
	import { untrack } from 'svelte';
	import { paperError, paperVersions, type BoundPaper, type PaperBindingRequest, type PaperBindingReview } from './paperVersions';

	let {
		root,
		branch = '',
		request,
		autoProbe = false,
		busy = $bindable(false),
		onBound
	}: {
		root: string;
		branch?: string;
		request?: PaperBindingRequest;
		autoProbe?: boolean;
		busy?: boolean;
		onBound: (remote: BoundPaper) => void;
	} = $props();

	let url = $state(untrack(() => request?.url ?? ''));
	let targetBranch = $state(untrack(() => branch));
	let error = $state(untrack(() => (request?.rejectedAddress ? '未采用这条地址。请输入不含密码或令牌的 HTTPS 或 SSH 仓库地址。' : '')));
	let review = $state<PaperBindingReview>();

	async function probe() {
		if (busy || !url.trim()) return;
		busy = true;
		error = '';
		review = undefined;
		try {
			review = await paperVersions('prepareBinding', root, { url, branch: targetBranch.trim() });
		} catch (e) {
			error = paperError(e);
		} finally {
			busy = false;
		}
	}

	$effect(() => {
		if (autoProbe) untrack(() => void probe());
	});

	async function bind() {
		if (!review || busy) return;
		busy = true;
		error = '';
		try {
			onBound(await paperVersions('bind', root, { token: review.token }));
		} catch (e) {
			error = paperError(e);
		} finally {
			busy = false;
			review = undefined;
		}
	}
</script>

<div class="space-y-2 text-xs">
	{#if review}
		<dl class="space-y-1">
			<div>
				<dt class="inline font-semibold">目标仓库：</dt>
				<dd class="inline break-all">{review.url}</dd>
			</div>
			<div>
				<dt class="inline font-semibold">目标分支：</dt>
				<dd class="inline break-all">{review.branch}</dd>
			</div>
		</dl>
		<p role="status">
			Git 已读到远端：{review.empty
				? '空仓库'
				: review.remoteHead
					? `分支提交 ${review.remoteHead.slice(0, 12)}`
					: '仓库有历史，但目标分支不存在'}。
		</p>
		<div class="flex flex-wrap gap-2">
			<button type="button" class="btn btn-xs preset-filled-primary-500" disabled={busy} onclick={bind}>确认绑定</button>
			<button type="button" class="btn btn-xs preset-outlined-surface-200-800" disabled={busy} onclick={() => (review = undefined)}
				>修改地址或分支</button
			>
		</div>
	{:else}
		<form
			class="space-y-2"
			onsubmit={(event) => {
				event.preventDefault();
				void probe();
			}}
		>
			<label class="block">
				<span>仓库地址（HTTPS 或 SSH）</span>
				<input
					class="input mt-1"
					placeholder="https://github.com/owner/paper.git"
					type="text"
					maxlength="500"
					autocomplete="off"
					spellcheck="false"
					bind:value={url}
					required
					disabled={busy}
				/>
			</label>
			<label class="block">
				<span>目标分支</span>
				<input
					class="input mt-1"
					placeholder="默认使用本地分支或 main"
					type="text"
					autocomplete="off"
					spellcheck="false"
					bind:value={targetBranch}
					disabled={busy}
				/>
			</label>
			<button type="submit" class="btn btn-xs preset-filled-primary-500" disabled={busy || !url.trim()}>只读探测远端</button>
		</form>
	{/if}
	{#if busy}<p class="text-muted" role="status">正在通过 Git 读取远端…</p>{/if}
	{#if error}<p class="text-warning-ink break-words" role="alert">{error}</p>{/if}
	<p class="text-muted">只验证并记录远端，不合并、不上传。凭据由系统 Git 或 SSH 提供。</p>
</div>
