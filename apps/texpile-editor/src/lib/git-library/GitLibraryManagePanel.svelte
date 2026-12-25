<script lang="ts">
	import { GitBranch, LoaderCircle, Unlink, PanelLeft } from '@lucide/svelte';
	import { errorMessage, getGitBridge, type GitSyncMode } from './gitBridge';
	import { formatTime, modalData, refreshOverview } from './gitModalShared.svelte';
	import GithubRepoPicker from './GithubRepoPicker.svelte';

	let { onOpenScm }: { onOpenScm: () => void } = $props();

	let bindUrl = $state('');
	let bindBranch = $state('');
	let bindBusy = $state(false);
	let manageError = $state('');
	let manageNotice = $state('');
	let commitMessage = $state('');
	let syncBusy = $state<GitSyncMode | null>(null);
	let syncFeedback = $state<{ ok: boolean; text: string } | null>(null);
	let confirmUnbind = $state(false);
	let unbindBusy = $state(false);

	const overview = $derived(modalData.overview);
	const repoStatus = $derived(overview?.repo?.isRepo ? overview.repo : null);
	const binding = $derived(overview?.binding ?? null);
	const originRemote = $derived(repoStatus?.remotes?.find((r) => r.name === 'origin') ?? null);

	async function doBind(urlOverride?: string): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || bindBusy) return;
		const url = (urlOverride ?? bindUrl).trim();
		if (!url) {
			manageError = '请填写远端 Git 仓库地址';
			return;
		}
		bindBusy = true;
		manageError = '';
		manageNotice = '';
		try {
			const branch = bindBranch.trim();
			const root = overview?.root || undefined;
			const r = await bridge.bind({ root, url, ...(branch ? { branch } : {}) });
			if (r?.ok) {
				manageNotice = '绑定成功：本地库已关联到 ' + (r.binding?.url || url);
				bindUrl = url;
				await refreshOverview();
			} else {
				manageError = r?.error || '绑定失败';
			}
		} catch (e) {
			manageError = errorMessage(e);
		} finally {
			bindBusy = false;
		}
	}

	async function bindExistingOrigin(): Promise<void> {
		if (!originRemote) return;
		bindUrl = originRemote.url;
		await doBind(originRemote.url);
	}

	const syncLabels: Record<GitSyncMode, string> = {
		sync: '已对齐',
		commitAndSync: '已提交并同步',
		pull: '已拉取',
		push: '已推送'
	};

	async function doSync(mode: GitSyncMode): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || syncBusy) return;
		syncBusy = mode;
		syncFeedback = null;
		try {
			const message = commitMessage.trim();
			const root = overview?.root || undefined;
			const r = await bridge.sync({ root, mode, ...(message ? { message } : {}) });
			if (r?.ok) {
				const extra: string[] = [];
				if (typeof r.ahead === 'number' && r.ahead > 0) extra.push(`领先 ${r.ahead}`);
				if (typeof r.behind === 'number' && r.behind > 0) extra.push(`落后 ${r.behind}`);
				syncFeedback = { ok: true, text: syncLabels[mode] + (extra.length ? `（${extra.join(' / ')}）` : '，本地与远端已同步') };
				if (mode === 'commitAndSync') commitMessage = '';
			} else {
				const base = r?.error || r?.failure || '操作失败';
				syncFeedback = { ok: false, text: r?.hasConflicts ? `${base}（存在合并冲突，请先解决冲突）` : base };
			}
			await refreshOverview();
		} catch (e) {
			syncFeedback = { ok: false, text: errorMessage(e) };
		} finally {
			syncBusy = null;
		}
	}

	async function doUnbind(): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || unbindBusy) return;
		unbindBusy = true;
		try {
			await bridge.unbind(overview?.root ?? null);
			confirmUnbind = false;
			syncFeedback = null;
			manageNotice = '已解除绑定（仅删除绑定记录，本地与远端仓库均保留）';
			manageError = '';
			await refreshOverview();
		} catch (e) {
			manageError = errorMessage(e);
		} finally {
			unbindBusy = false;
		}
	}
</script>

<section class="space-y-3">
	<div class="bg-surface-100-900 border-surface-200-800 rounded-base border p-3">
		<div class="text-muted mb-1 text-xs">当前本地库</div>
		{#if overview?.root}
			<div class="font-mono text-xs break-all select-all">{overview.root}</div>
		{:else}
			<div class="text-muted text-xs">请先打开一个论文文件夹（当前未检测到活动工作目录，将尝试使用宿主默认目录）</div>
		{/if}
	</div>

	{#if !binding}
		<div class="space-y-3">
			<div class="flex items-center gap-2">
				<span class="size-2 rounded-full bg-gray-400"></span>
				<span class="font-medium">未绑定远端仓库</span>
			</div>

			{#if originRemote}
				<div
					class="bg-surface-100-900 border-surface-200-800 rounded-base flex flex-wrap items-center justify-between gap-2 border p-3 text-xs"
				>
					<div class="min-w-0 flex-1 break-all">检测到本地已有 origin：<span class="font-mono">{originRemote.url}</span></div>
					<button
						type="button"
						class="btn btn-sm preset-tonal-primary shrink-0"
						disabled={bindBusy}
						onclick={() => void bindExistingOrigin()}
					>
						按此绑定
					</button>
				</div>
			{/if}

			<div class="space-y-2">
				<label class="block text-xs font-medium" for="gl-remote-url">远端 Git 仓库地址（HTTPS 或 SSH）</label>
				<input
					id="gl-remote-url"
					class="input w-full text-xs"
					placeholder="https://github.com/owner/repo.git 或 git@github.com:owner/repo.git"
					bind:value={bindUrl}
					disabled={bindBusy}
				/>
			</div>
			<div class="flex items-end gap-2">
				<div class="flex-1 space-y-1">
					<label class="text-muted block text-xs" for="gl-remote-branch">分支名（可选，留空用默认分支）</label>
					<input id="gl-remote-branch" class="input w-full text-xs" placeholder="main" bind:value={bindBranch} disabled={bindBusy} />
				</div>
				<button
					type="button"
					class="btn btn-sm preset-filled-primary-500 h-9 shrink-0 gap-1.5"
					disabled={bindBusy || !bindUrl.trim()}
					onclick={() => void doBind()}
				>
					{#if bindBusy}<LoaderCircle class="size-3.5 animate-spin" />{/if}
					{bindBusy ? '绑定中…' : '绑定'}
				</button>
			</div>
			{#if !overview || !overview.repo || !overview.repo.isRepo}
				<p class="text-muted text-xs">当前目录还不是 Git 仓库，绑定时会自动初始化 Git 仓库。</p>
			{/if}

			{#if manageError}
				<p class="preset-tonal-error rounded-base p-2.5 text-xs">{manageError}</p>
			{/if}
			{#if manageNotice}
				<p class="preset-tonal-success rounded-base p-2.5 text-xs">{manageNotice}</p>
			{/if}

			{#if modalData.githubUser}
				<GithubRepoPicker
					{bindBusy}
					onFill={(url) => {
						bindUrl = url;
						manageError = '';
					}}
					onBindRepo={(url, branch) => {
						bindUrl = url;
						if (branch && !bindBranch) bindBranch = branch;
						void doBind(url);
					}}
				/>
			{/if}
		</div>
	{:else}
		<div class="border-surface-200-800 bg-surface-100-900 rounded-base space-y-3 border p-3.5">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div class="flex items-center gap-1.5 font-medium text-emerald-600">
					<span class="size-2 rounded-full bg-emerald-500"></span>
					已绑定远端仓库
				</div>
				<button type="button" class="text-muted hover:text-surface-950-50 flex items-center gap-1 text-xs" onclick={onOpenScm}>
					<PanelLeft class="size-3.5" />
					打开细粒度源代码管理
				</button>
			</div>

			<div class="space-y-1.5 text-xs">
				<div class="flex items-start gap-2">
					<span class="text-muted w-16 shrink-0">本地路径</span>
					<span class="min-w-0 flex-1 font-mono break-all">{overview?.root || binding.root}</span>
				</div>
				<div class="flex items-start gap-2">
					<span class="text-muted w-16 shrink-0">远端 URL</span>
					<span class="min-w-0 flex-1 font-mono break-all">{binding.url}</span>
				</div>
				<div class="flex items-center gap-2">
					<span class="text-muted w-16 shrink-0">分支</span>
					<span class="flex items-center gap-1">
						<GitBranch class="size-3" />
						{repoStatus?.branch || binding.branch || '（未命名分支）'}
					</span>
				</div>
				<div class="flex items-center gap-2">
					<span class="text-muted w-16 shrink-0">上游跟踪</span>
					<span>{repoStatus?.upstream || '未设置上游分支（推送时可自动发布）'}</span>
				</div>
				<div class="flex flex-wrap items-center gap-x-4 gap-y-1">
					<span>领先 {repoStatus?.ahead ?? 0} 个提交</span>
					<span>落后 {repoStatus?.behind ?? 0} 个提交</span>
					<span>未提交变更 {repoStatus?.dirtyCount ?? 0} 个</span>
				</div>
				<div class="flex items-center gap-2">
					<span class="text-muted w-16 shrink-0">上次同步</span>
					<span>{formatTime(binding.lastSyncAt)}</span>
				</div>
			</div>

			{#if repoStatus?.hasConflicts}
				<p class="preset-tonal-error rounded-base p-2.5 text-xs">
					检测到合并冲突！请打开「细粒度源代码管理」面板或编辑器解决冲突并标记完成后再同步。
				</p>
			{/if}

			<div class="border-surface-200-800 space-y-2 border-t pt-3">
				<input
					class="input w-full text-xs"
					placeholder="提交说明（用于提交并同步，可留空）"
					bind:value={commitMessage}
					disabled={syncBusy !== null}
				/>
				<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
					<button
						type="button"
						class="btn btn-sm preset-filled-primary-500 gap-1"
						disabled={syncBusy !== null}
						onclick={() => void doSync('sync')}
					>
						{#if syncBusy === 'sync'}<LoaderCircle class="size-3 animate-spin" />{/if}
						同步对齐
					</button>
					<button
						type="button"
						class="btn btn-sm preset-filled-primary-500 gap-1"
						disabled={syncBusy !== null}
						onclick={() => void doSync('commitAndSync')}
					>
						{#if syncBusy === 'commitAndSync'}<LoaderCircle class="size-3 animate-spin" />{/if}
						提交并同步
					</button>
					<button
						type="button"
						class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1"
						disabled={syncBusy !== null}
						onclick={() => void doSync('pull')}
					>
						{#if syncBusy === 'pull'}<LoaderCircle class="size-3 animate-spin" />{/if}
						仅拉取
					</button>
					<button
						type="button"
						class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1"
						disabled={syncBusy !== null}
						onclick={() => void doSync('push')}
					>
						{#if syncBusy === 'push'}<LoaderCircle class="size-3 animate-spin" />{/if}
						仅推送
					</button>
				</div>
				{#if syncBusy}
					<p class="text-muted flex items-center gap-1.5 text-xs">
						<LoaderCircle class="size-3 animate-spin" /> 正在执行 Git 网络/同步操作，请稍候…
					</p>
				{/if}
				{#if syncFeedback}
					<p class="rounded-base p-2.5 text-xs {syncFeedback.ok ? 'preset-tonal-success' : 'preset-tonal-error'}">{syncFeedback.text}</p>
				{/if}
				{#if manageError}
					<p class="preset-tonal-error rounded-base p-2.5 text-xs">{manageError}</p>
				{/if}
				{#if manageNotice}
					<p class="preset-tonal-success rounded-base p-2.5 text-xs">{manageNotice}</p>
				{/if}
			</div>

			<div class="border-surface-200-800 flex items-center justify-between border-t pt-3">
				{#if confirmUnbind}
					<span class="text-muted text-xs">仅解除绑定记录，不删除本地与远端仓库。确认解绑？</span>
					<div class="flex gap-2">
						<button type="button" class="btn btn-sm preset-outlined-surface-200-800 text-xs" onclick={() => (confirmUnbind = false)}
							>取消</button
						>
						<button type="button" class="btn btn-sm preset-tonal-error text-xs" disabled={unbindBusy} onclick={() => void doUnbind()}>
							{unbindBusy ? '解绑中…' : '确认解绑'}
						</button>
					</div>
				{:else}
					<span class="text-muted text-xs">解绑不会删除任何本地文件或远端仓库</span>
					<button
						type="button"
						class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1 text-xs"
						onclick={() => (confirmUnbind = true)}
					>
						<Unlink class="size-3" />
						解绑
					</button>
				{/if}
			</div>
		</div>
	{/if}
</section>
