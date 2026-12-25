<script lang="ts">
	import { onMount } from 'svelte';
	import { GitBranch, CircleUser } from '@lucide/svelte';
	import GitLibraryModal from './GitLibraryModal.svelte';
	import { errorMessage, getGitBridge, type GitOverview } from './gitBridge';

	let overview = $state<GitOverview | null>(null);
	let githubUser = $state<string | null>(null);
	let bridgeMissing = $state(false);
	let modalOpen = $state(false);
	let modalTab = $state<'manage' | 'account'>('manage');
	let refreshing = false;

	const dot = $derived.by(() => {
		if (!overview) {
			return {
				cls: 'bg-gray-400',
				label: bridgeMissing ? 'Git 桥接未就绪（未绑定或状态不可用）' : '正在读取 Git 状态…'
			};
		}
		const b = overview.binding;
		const repo = overview.repo;
		if (!b) {
			return {
				cls: 'bg-gray-400',
				label: repo?.isRepo ? '未绑定远端仓库' : '未初始化 Git 或未绑定远端仓库'
			};
		}
		if (repo?.isRepo) {
			if (repo.hasConflicts) return { cls: 'bg-amber-500', label: '存在合并冲突，需处理' };
			if ((repo.dirtyCount ?? 0) > 0) return { cls: 'bg-amber-500', label: `有 ${repo.dirtyCount} 个未提交变更` };
			if ((repo.ahead ?? 0) > 0 || (repo.behind ?? 0) > 0)
				return { cls: 'bg-amber-500', label: `与远端不同步：领先 ${repo.ahead ?? 0} / 落后 ${repo.behind ?? 0}` };
			return { cls: 'bg-emerald-500', label: '已绑定远端，工作区干净且已同步' };
		}
		return { cls: 'bg-amber-500', label: '已绑定远端，但本地目录尚未初始化 Git' };
	});

	async function refresh(silent = true): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge) {
			bridgeMissing = true;
			return;
		}
		bridgeMissing = false;
		if (refreshing) return;
		refreshing = true;
		try {
			const [ov, hostLogin] = await Promise.all([
				bridge.overview(),
				bridge.hostAccount('github.com').catch(() => null)
			]);
			if (ov && ov.ok !== false) overview = ov;
			else if (!silent && ov?.error) overview = ov;
			githubUser = ov?.account?.github ?? hostLogin ?? null;
		} catch (e) {
			if (!silent) console.warn('[GitLibraryBar] overview failed', errorMessage(e));
		} finally {
			refreshing = false;
		}
	}

	function openModal(tab: 'manage' | 'account'): void {
		modalTab = tab;
		modalOpen = true;
	}

	onMount(() => {
		let disposed = false;
		let attempts = 0;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		let unsubAuth: (() => void) | undefined;
		let unsubRepo: (() => void) | undefined;

		function connect(): void {
			if (disposed) return;
			const bridge = getGitBridge();
			if (!bridge) {
				bridgeMissing = true;
				attempts += 1;
				if (attempts <= 20) retryTimer = setTimeout(connect, 500);
				return;
			}
			bridgeMissing = false;
			try {
				unsubAuth = bridge.onAuthChanged(() => void refresh());
			} catch {
				/* optional subscription */
			}
			try {
				unsubRepo = bridge.onRepoChanged(() => void refresh());
			} catch {
				/* optional subscription */
			}
			void refresh();
		}

		connect();
		const timer = setInterval(() => {
			void refresh(true);
		}, 20000);

		return () => {
			disposed = true;
			clearInterval(timer);
			if (retryTimer) clearTimeout(retryTimer);
			try {
				unsubAuth?.();
				unsubRepo?.();
			} catch {
				/* ignore */
			}
		};
	});
</script>

<div class="app-no-drag flex items-center gap-0.5 self-center text-xs">
	<button
		type="button"
		class="text-muted hover:text-surface-950-50 hover:bg-surface-200-800 rounded-base flex h-6 items-center gap-1 px-2 text-xs whitespace-nowrap"
		title="Git 库管理与同步（{dot.label}）"
		aria-label="Git 管理：{dot.label}"
		onclick={() => openModal('manage')}
	>
		<GitBranch class="size-3.5 shrink-0" />
		<span class="cap-center">Git 管理</span>
		<span class="size-2 shrink-0 rounded-full {dot.cls}" role="status" aria-label={dot.label} title={dot.label}></span>
	</button>
	<button
		type="button"
		class="text-muted hover:text-surface-950-50 hover:bg-surface-200-800 rounded-base flex h-6 max-w-40 items-center gap-1 px-2 text-xs whitespace-nowrap"
		title={githubUser ? `GitHub 已登录：@${githubUser}（点击管理账号）` : '登录 GitHub 或管理账号'}
		onclick={() => openModal('account')}
	>
		<CircleUser class="size-3.5 shrink-0" />
		<span class="truncate">
			{#if githubUser}@{githubUser}{:else}登录 GitHub{/if}
		</span>
	</button>
</div>

{#if modalOpen}
	<GitLibraryModal bind:open={modalOpen} initialTab={modalTab} onClose={() => void refresh(true)} />
{/if}
