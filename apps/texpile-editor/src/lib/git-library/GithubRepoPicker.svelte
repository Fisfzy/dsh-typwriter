<script lang="ts">
	import { LoaderCircle } from '@lucide/svelte';
	import { errorMessage, getGitBridge, type GitHostRepo } from './gitBridge';
	import { modalData } from './gitModalShared.svelte';

	let {
		bindBusy = false,
		onFill,
		onBindRepo
	}: {
		bindBusy?: boolean;
		onFill: (url: string) => void;
		onBindRepo: (url: string, branch?: string) => void;
	} = $props();

	let repos = $state<GitHostRepo[]>([]);
	let reposLoading = $state(false);
	let reposLoaded = $state(false);
	let reposError = $state('');

	async function loadHostRepos(): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || reposLoading) return;
		reposLoading = true;
		reposError = '';
		try {
			const r = await bridge.hostRepos({ host: 'github.com' });
			if (r?.ok) {
				repos = r.repos ?? [];
				reposLoaded = true;
			} else {
				reposError = r?.error || (r?.failure === 'auth' ? 'GitHub 登录已失效，请重新登录' : '获取仓库列表失败');
			}
		} catch (e) {
			reposError = errorMessage(e);
		} finally {
			reposLoading = false;
		}
	}
</script>

<div class="border-surface-200-800 space-y-2 border-t pt-3">
	<div class="flex items-center justify-between">
		<span class="text-xs font-medium">从我的 GitHub 仓库选择（@{modalData.githubUser}）</span>
		<button
			type="button"
			class="btn btn-sm preset-outlined-surface-200-800 gap-1 text-xs"
			disabled={reposLoading}
			onclick={() => void loadHostRepos()}
		>
			{#if reposLoading}<LoaderCircle class="size-3 animate-spin" />{/if}
			{reposLoaded ? '刷新列表' : '加载仓库列表'}
		</button>
	</div>
	{#if reposError}
		<p class="text-error-ink text-xs">{reposError}</p>
	{/if}
	{#if reposLoaded && repos.length === 0 && !reposLoading}
		<p class="text-muted text-xs">你的 GitHub 账号下暂无仓库。</p>
	{/if}
	{#if repos.length > 0}
		<ul class="border-surface-200-800 rounded-base max-h-56 space-y-1 overflow-y-auto border p-1.5">
			{#each repos as r (r.fullName || r.name)}
				<li class="hover:bg-surface-200-800 rounded-base flex items-center justify-between gap-2 px-2 py-1.5">
					<div class="min-w-0 flex-1">
						<div class="flex items-center gap-1.5">
							<span class="truncate text-xs font-medium">{r.fullName || r.name}</span>
							{#if r.private}
								<span class="preset-tonal-warning rounded px-1 py-0.5 text-[10px]">私有</span>
							{/if}
						</div>
						<div class="text-muted truncate text-[11px]">{r.cloneUrl}</div>
					</div>
					<div class="flex shrink-0 gap-1">
						<button
							type="button"
							class="btn btn-sm preset-outlined-surface-200-800 px-2 py-0.5 text-xs"
							disabled={bindBusy}
							onclick={() => onFill(r.cloneUrl)}>填入</button
						>
						<button
							type="button"
							class="btn btn-sm preset-tonal-primary px-2 py-0.5 text-xs"
							disabled={bindBusy}
							onclick={() => onBindRepo(r.cloneUrl, r.defaultBranch)}>绑定</button
						>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>
