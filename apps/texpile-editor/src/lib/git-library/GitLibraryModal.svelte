<script lang="ts">
	import { onMount } from 'svelte';
	import {
		GitBranch,
		CircleUser,
		Copy,
		Check,
		LoaderCircle,
		RefreshCw,
		ExternalLink,
		Unlink,
		LogOut,
		KeyRound,
		PanelLeft,
		X
	} from '@lucide/svelte';
	import { commandPalette } from '$lib/workspace/commandPalette.svelte';
	import {
		errorMessage,
		getGitBridge,
		type GitHostRepo,
		type GitOverview,
		type GitSyncMode
	} from './gitBridge';

	let {
		open = $bindable(true),
		initialTab = 'manage',
		onClose
	}: {
		open?: boolean;
		initialTab?: 'manage' | 'account';
		onClose?: () => void;
	} = $props();

	let tab = $state<'manage' | 'account'>(initialTab);

	let overview = $state<GitOverview | null>(null);
	let bridgeError = $state('');
	let overviewError = $state('');
	let loadingOverview = $state(false);
	let overviewSeq = 0;
	let githubUser = $state<string | null>(null);
	let giteeUser = $state<string | null>(null);
	let githubAvailableState = $state(false);

	// manage tab
	let bindUrl = $state('');
	let bindBranch = $state('');
	let bindBusy = $state(false);
	let manageError = $state('');
	let manageNotice = $state('');
	let repos = $state<GitHostRepo[]>([]);
	let reposLoading = $state(false);
	let reposLoaded = $state(false);
	let reposError = $state('');
	let commitMessage = $state('');
	let syncBusy = $state<GitSyncMode | null>(null);
	let syncFeedback = $state<{ ok: boolean; text: string } | null>(null);
	let confirmUnbind = $state(false);
	let unbindBusy = $state(false);

	// account tab
	let clientIdDraft = $state('');
	let clientIdLoaded = $state(false);
	let clientIdBusy = $state(false);
	let clientIdMsg = $state<{ ok: boolean; text: string } | null>(null);
	let signOutBusy = $state(false);

	type DeviceFlowState = {
		userCode: string;
		verificationUri: string;
		phase: 'starting' | 'polling';
		copied: boolean;
		error: string;
	};
	let deviceFlow = $state<DeviceFlowState | null>(null);
	let signInNotice = $state<{ ok: boolean; text: string } | null>(null);
	let signInGen = 0;

	// token login
	let tokenHost = $state<'gitee.com' | 'github.com'>('gitee.com');
	let tokenValue = $state('');
	let tokenBusy = $state(false);
	let tokenMsg = $state<{ ok: boolean; text: string } | null>(null);

	const repoStatus = $derived(overview?.repo?.isRepo ? overview.repo : null);
	const binding = $derived(overview?.binding ?? null);
	const originRemote = $derived(repoStatus?.remotes?.find((r) => r.name === 'origin') ?? null);
	const clientIdConfigured = $derived(!!overview?.oauth?.clientIdConfigured || githubAvailableState);

	function formatTime(v: string | number | null | undefined): string {
		if (!v) return '从未同步';
		const d = new Date(v);
		return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN');
	}

	async function refreshOverview(): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge) {
			bridgeError = '未检测到 window.typwriterGit 桥接。请在 Typwriter 宿主环境中打开本页面（桥接尚未注入或版本过旧）。';
			return;
		}
		bridgeError = '';
		const seq = ++overviewSeq;
		loadingOverview = true;
		try {
			const [ov, hostLogin, avail] = await Promise.all([
				bridge.overview(),
				bridge.hostAccount('github.com').catch(() => null),
				bridge.githubAvailable().catch(() => false)
			]);
			if (seq !== overviewSeq) return;
			if (ov && ov.ok !== false) {
				overview = ov;
				overviewError = '';
			} else {
				overviewError = ov?.error || '读取 Git 概览失败';
			}
			githubUser = ov?.account?.github ?? hostLogin ?? null;
			giteeUser = ov?.account?.gitee ?? null;
			githubAvailableState = !!avail || !!ov?.oauth?.clientIdConfigured;
		} catch (e) {
			overviewError = errorMessage(e);
		} finally {
			if (seq === overviewSeq) loadingOverview = false;
		}
		if (!clientIdLoaded) {
			clientIdLoaded = true;
			try {
				clientIdDraft = (await bridge.getGithubClientId()) || '';
			} catch {
				/* optional prefill */
			}
		}
	}

	onMount(() => {
		void refreshOverview();
		const bridge = getGitBridge();
		let unA: (() => void) | undefined;
		let unR: (() => void) | undefined;
		try {
			unA = bridge?.onAuthChanged(() => void refreshOverview());
			unR = bridge?.onRepoChanged(() => void refreshOverview());
		} catch {
			/* subscriptions optional */
		}
		return () => {
			unA?.();
			unR?.();
			if (deviceFlow) {
				signInGen += 1;
				void getGitBridge()?.githubCancelSignIn().catch(() => undefined);
			}
		};
	});

	function requestClose(): void {
		if (deviceFlow) {
			void cancelDeviceFlow(true);
		}
		open = false;
		onClose?.();
	}

	function onWindowKeydown(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		requestClose();
	}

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

	function openScmPanel(): void {
		requestClose();
		setTimeout(() => {
			if (commandPalette.actions?.openSourceControl) {
				commandPalette.actions.openSourceControl();
			} else {
				window.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'g', code: 'KeyG', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
				);
			}
		}, 0);
	}

	async function saveClientId(): Promise<void> {
		const bridge = getGitBridge();
		const id = clientIdDraft.trim();
		if (!bridge || clientIdBusy) return;
		if (!id) {
			clientIdMsg = { ok: false, text: 'Client ID 不能为空' };
			return;
		}
		clientIdBusy = true;
		clientIdMsg = null;
		try {
			await bridge.setGithubClientId(id);
			githubAvailableState = true;
			await refreshOverview();
			clientIdMsg = { ok: true, text: 'Client ID 已保存，现在可以使用网页登录 GitHub' };
		} catch (e) {
			clientIdMsg = { ok: false, text: errorMessage(e) };
		} finally {
			clientIdBusy = false;
		}
	}

	async function startDeviceFlow(): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || deviceFlow) return;
		const gen = ++signInGen;
		signInNotice = null;
		deviceFlow = { userCode: '', verificationUri: '', phase: 'starting', copied: false, error: '' };
		try {
			const start = await bridge.githubStartSignIn();
			if (gen !== signInGen) return;
			if (!start?.ok || !start.userCode) {
				const msg = start?.error || '无法启动 GitHub 网页登录（请确认 Client ID 已配置并开启 Device Flow）';
				deviceFlow = null;
				signInNotice = { ok: false, text: msg };
				return;
			}
			const verificationUri = start.verificationUri || 'https://github.com/login/device';
			deviceFlow = { userCode: start.userCode, verificationUri, phase: 'polling', copied: false, error: '' };

			const result = await bridge.githubFinishSignIn();
			if (gen !== signInGen) return;
			deviceFlow = null;
			if (result?.ok) {
				signInNotice = { ok: true, text: `登录成功：@${result.login || (await bridge.hostAccount('github.com').catch(() => '')) || ''}` };
				await refreshOverview();
			} else if (!result?.cancelled && result?.failure !== 'cancelled') {
				signInNotice = { ok: false, text: result?.error || result?.failure || '登录未完成' };
				await refreshOverview();
			} else {
				await refreshOverview();
			}
		} catch (e) {
			if (gen !== signInGen) return;
			deviceFlow = null;
			signInNotice = { ok: false, text: errorMessage(e) };
		}
	}

	async function cancelDeviceFlow(silent = false): Promise<void> {
		const bridge = getGitBridge();
		const flow = deviceFlow;
		if (!flow && silent) return;
		signInGen += 1;
		deviceFlow = null;
		try {
			await bridge?.githubCancelSignIn();
		} catch {
			/* ignore */
		}
		if (!silent) signInNotice = null;
	}

	async function copyUserCode(): Promise<void> {
		if (!deviceFlow?.userCode) return;
		try {
			await navigator.clipboard.writeText(deviceFlow.userCode);
			deviceFlow.copied = true;
			setTimeout(() => {
				if (deviceFlow) deviceFlow.copied = false;
			}, 2000);
		} catch {
			signInNotice = { ok: false, text: '复制失败，请手动选中设备码复制' };
		}
	}

	async function openVerificationPage(): Promise<void> {
		const bridge = getGitBridge();
		const url = deviceFlow?.verificationUri;
		if (!url) return;
		try {
			const r = bridge ? await bridge.openExternal(url) : null;
			if (!bridge || !r || r.ok === false) window.open(url, '_blank', 'noopener');
		} catch {
			window.open(url, '_blank', 'noopener');
		}
	}

	async function signOutGithub(): Promise<void> {
		const bridge = getGitBridge();
		if (!bridge || signOutBusy) return;
		signOutBusy = true;
		try {
			await bridge.githubSignOut();
			githubUser = null;
			await refreshOverview();
		} catch (e) {
			signInNotice = { ok: false, text: errorMessage(e) };
		} finally {
			signOutBusy = false;
		}
	}

	async function tokenSignIn(): Promise<void> {
		const bridge = getGitBridge();
		const token = tokenValue.trim();
		if (!bridge || tokenBusy) return;
		if (!token) {
			tokenMsg = { ok: false, text: '请输入私人令牌（PAT）' };
			return;
		}
		tokenBusy = true;
		tokenMsg = null;
		try {
			const r = await bridge.hostSignIn({ host: tokenHost, token });
			if (r?.ok) {
				tokenValue = '';
				tokenMsg = { ok: true, text: `令牌登录成功：@${r.login || (tokenHost === 'gitee.com' ? giteeUser : githubUser) || tokenHost}` };
				await refreshOverview();
			} else {
				tokenMsg = { ok: false, text: r?.error || '令牌登录失败，请检查令牌权限与网络' };
			}
		} catch (e) {
			tokenMsg = { ok: false, text: errorMessage(e) };
		} finally {
			tokenBusy = false;
		}
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div
	class="app-no-drag fixed inset-0 z-[1300] flex items-center justify-center bg-black/40 p-4"
	role="presentation"
	onmousedown={(e) => e.target === e.currentTarget && requestClose()}
>
	<div
		class="card bg-surface-50-950 border-surface-300-700 flex flex-col overflow-hidden rounded-xl border shadow-2xl"
		style="width: min(680px, 92vw); max-height: 85vh;"
		role="dialog"
		aria-modal="true"
		aria-label="Git 管理与登录"
	>
		<div class="border-surface-200-800 flex shrink-0 items-center justify-between border-b px-5 pt-3">
			<div class="flex items-center gap-2">
				<button
					type="button"
					class="border-b-2 px-3 pb-2.5 text-sm font-medium transition-colors {tab === 'manage'
						? 'border-primary-500 text-surface-950-50'
						: 'text-muted border-transparent hover:text-surface-950-50'}"
					onclick={() => (tab = 'manage')}
				>
					仓库库管理
				</button>
				<button
					type="button"
					class="border-b-2 px-3 pb-2.5 text-sm font-medium transition-colors {tab === 'account'
						? 'border-primary-500 text-surface-950-50'
						: 'text-muted border-transparent hover:text-surface-950-50'}"
					onclick={() => (tab = 'account')}
				>
					账号与登录
				</button>
			</div>
			<div class="flex items-center gap-2 pb-2">
				<button
					type="button"
					class="text-muted hover:text-surface-950-50 rounded-base p-1"
					title="刷新状态"
					aria-label="刷新状态"
					disabled={loadingOverview}
					onclick={() => void refreshOverview()}
				>
					<RefreshCw class="size-4 {loadingOverview ? 'animate-spin' : ''}" />
				</button>
				<button
					type="button"
					class="text-muted hover:text-surface-950-50 rounded-base p-1"
					aria-label="关闭"
					onclick={requestClose}
				>
					<X class="size-4" />
				</button>
			</div>
		</div>

		<div class="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
			{#if bridgeError}
				<div class="preset-tonal-warning rounded-base p-3 text-xs">{bridgeError}</div>
			{/if}
			{#if overviewError}
				<div class="preset-tonal-error rounded-base p-3 text-xs">{overviewError}</div>
			{/if}

			{#if tab === 'manage'}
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
								<div class="bg-surface-100-900 border-surface-200-800 flex flex-wrap items-center justify-between gap-2 rounded-base border p-3 text-xs">
									<div class="min-w-0 flex-1 break-all">
										检测到本地已有 origin：<span class="font-mono">{originRemote.url}</span>
									</div>
									<button type="button" class="btn btn-sm preset-tonal-primary shrink-0" disabled={bindBusy} onclick={() => void bindExistingOrigin()}>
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

							{#if githubUser}
								<div class="border-surface-200-800 space-y-2 border-t pt-3">
									<div class="flex items-center justify-between">
										<span class="text-xs font-medium">从我的 GitHub 仓库选择（@{githubUser}）</span>
										<button type="button" class="btn btn-sm preset-outlined-surface-200-800 gap-1 text-xs" disabled={reposLoading} onclick={() => void loadHostRepos()}>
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
										<ul class="border-surface-200-800 max-h-56 space-y-1 overflow-y-auto rounded-base border p-1.5">
											{#each repos as r (r.fullName || r.name)}
												<li class="hover:bg-surface-200-800 flex items-center justify-between gap-2 rounded-base px-2 py-1.5">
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
															onclick={() => {
																bindUrl = r.cloneUrl;
																manageError = '';
															}}>填入</button
														>
														<button
															type="button"
															class="btn btn-sm preset-tonal-primary px-2 py-0.5 text-xs"
															disabled={bindBusy}
															onclick={() => {
																bindUrl = r.cloneUrl;
																if (r.defaultBranch && !bindBranch) bindBranch = r.defaultBranch;
																void doBind(r.cloneUrl);
															}}>绑定</button
														>
													</div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}
						</div>
					{:else}
						<div class="border-surface-200-800 bg-surface-100-900 space-y-3 rounded-base border p-3.5">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div class="flex items-center gap-1.5 font-medium text-emerald-600">
									<span class="size-2 rounded-full bg-emerald-500"></span>
									已绑定远端仓库
								</div>
								<button type="button" class="text-muted hover:text-surface-950-50 flex items-center gap-1 text-xs" onclick={openScmPanel}>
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

							<div class="space-y-2 border-t border-surface-200-800 pt-3">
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
										<button type="button" class="btn btn-sm preset-outlined-surface-200-800 text-xs" onclick={() => (confirmUnbind = false)}>取消</button>
										<button type="button" class="btn btn-sm preset-tonal-error text-xs" disabled={unbindBusy} onclick={() => void doUnbind()}>
											{unbindBusy ? '解绑中…' : '确认解绑'}
										</button>
									</div>
								{:else}
									<span class="text-muted text-xs">解绑不会删除任何本地文件或远端仓库</span>
									<button type="button" class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal text-xs gap-1" onclick={() => (confirmUnbind = true)}>
										<Unlink class="size-3" />
										解绑
									</button>
								{/if}
							</div>
						</div>
					{/if}
				</section>
			{:else}
				<section class="space-y-4">
					<div class="border-surface-200-800 bg-surface-100-900 space-y-3 rounded-base border p-4">
						<div class="flex items-center justify-between">
							<div class="flex items-center gap-2 font-medium">
								<CircleUser class="size-4" />
								GitHub 账号
							</div>
							{#if githubUser}
								<span class="preset-tonal-success rounded px-2 py-0.5 text-xs">已登录</span>
							{:else}
								<span class="text-muted text-xs">未登录</span>
							{/if}
						</div>

						{#if githubUser}
							<div class="flex flex-wrap items-center justify-between gap-3">
								<div class="flex items-center gap-2.5">
									<div class="bg-surface-200-800 flex size-10 items-center justify-center rounded-full font-semibold">
										{githubUser.slice(0, 1).toUpperCase()}
									</div>
									<div>
										<div class="font-medium">@{githubUser}</div>
										<div class="text-muted text-xs">推送 / 拉取 HTTPS 仓库时将自动注入已存凭证</div>
									</div>
								</div>
								<button type="button" class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1.5" disabled={signOutBusy} onclick={() => void signOutGithub()}>
									<LogOut class="size-3.5" />
									{signOutBusy ? '退出中…' : '退出登录'}
								</button>
							</div>
						{:else}
							{#if !clientIdConfigured}
								<div class="preset-tonal-warning space-y-2 rounded-base p-3 text-xs">
									<p>使用网页登录需要先填写 dsh-typwriter 的 GitHub OAuth App Client ID（需在 GitHub 开启 Device Flow）。</p>
									<p class="text-muted">若宿主已通过环境变量 TYPWRITER_GITHUB_CLIENT_ID 配置，可直接点击下方「浏览器网页登录 GitHub」尝试。</p>
								</div>
								<div class="space-y-2">
									<label class="block text-xs font-medium" for="gl-client-id">GitHub OAuth Client ID</label>
									<div class="flex gap-2">
										<input id="gl-client-id" class="input flex-1 text-xs font-mono" placeholder="Ov23li..." bind:value={clientIdDraft} disabled={clientIdBusy} />
										<button type="button" class="btn btn-sm preset-outlined-surface-200-800 shrink-0" disabled={clientIdBusy} onclick={() => void saveClientId()}>
											{clientIdBusy ? '保存中…' : '保存 Client ID'}
										</button>
									</div>
									{#if clientIdMsg}
										<p class="text-xs {clientIdMsg.ok ? 'text-success-ink' : 'text-error-ink'}">{clientIdMsg.text}</p>
									{/if}
								</div>
							{/if}

							{#if deviceFlow}
								<div class="border-surface-300-700 bg-surface-50-950 space-y-3 rounded-base border p-4 text-center">
									{#if deviceFlow.phase === 'starting' || !deviceFlow.userCode}
										<div class="text-muted flex items-center justify-center gap-2 text-xs">
											<LoaderCircle class="size-4 animate-spin" /> 正在请求 GitHub 设备码…
										</div>
									{:else}
										<p class="text-muted text-xs">在浏览器打开的 GitHub 授权页输入以下设备码：</p>
										<div class="font-mono text-2xl font-bold tracking-[0.25em] select-all">{deviceFlow.userCode}</div>
										<div class="flex flex-wrap justify-center gap-2">
											<button type="button" class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1.5 text-xs" onclick={() => void copyUserCode()}>
												{#if deviceFlow.copied}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
												{deviceFlow.copied ? '已复制' : '复制设备码'}
											</button>
											<button type="button" class="btn btn-sm preset-filled-primary-500 gap-1.5 text-xs" onclick={() => void openVerificationPage()}>
												<ExternalLink class="size-3.5" />
												打开授权网页
											</button>
										</div>
										<div class="border-surface-200-800 border-t pt-3">
											<div class="text-muted mb-2 flex items-center justify-center gap-2 text-xs">
												<LoaderCircle class="size-3.5 animate-spin" /> 正在等待浏览器授权…
											</div>
											<button type="button" class="btn btn-sm preset-outlined-surface-200-800 text-xs" onclick={() => void cancelDeviceFlow()}>取消登录</button>
										</div>
									{/if}
									{#if deviceFlow.error}
										<p class="text-error-ink text-xs">{deviceFlow.error}</p>
									{/if}
								</div>
							{:else}
								<button type="button" class="btn btn-sm preset-filled-primary-500 gap-1.5" onclick={() => void startDeviceFlow()}>
									<KeyRound class="size-3.5" />
									浏览器网页登录 GitHub
								</button>
							{/if}

							{#if signInNotice}
								<p class="rounded-base p-2.5 text-xs {signInNotice.ok ? 'preset-tonal-success' : 'preset-tonal-error'}">{signInNotice.text}</p>
							{/if}
						{/if}
					</div>

					<div class="border-surface-200-800 bg-surface-100-900 space-y-3 rounded-base border p-4">
						<div class="font-medium">其它平台 / 令牌登录</div>
						<div class="flex flex-wrap gap-2">
							<button
								type="button"
								class="btn btn-sm text-xs {tokenHost === 'gitee.com' ? 'preset-tonal-primary' : 'preset-outlined-surface-200-800'}"
								onclick={() => (tokenHost = 'gitee.com')}
							>
								Gitee (gitee.com)
							</button>
							<button
								type="button"
								class="btn btn-sm text-xs {tokenHost === 'github.com' ? 'preset-tonal-primary' : 'preset-outlined-surface-200-800'}"
								onclick={() => (tokenHost = 'github.com')}
							>
								GitHub 令牌 (github.com)
							</button>
						</div>
						{#if tokenHost === 'gitee.com' && giteeUser}
							<p class="text-muted text-xs">Gitee 当前已登录：@{giteeUser}</p>
						{/if}
						<div class="flex gap-2">
							<input
								class="input flex-1 text-xs"
								type="password"
								autocomplete="off"
								placeholder="输入私人令牌（PAT）"
								bind:value={tokenValue}
								disabled={tokenBusy}
							/>
							<button type="button" class="btn btn-sm preset-filled-primary-500 shrink-0" disabled={tokenBusy || !tokenValue.trim()} onclick={() => void tokenSignIn()}>
								{tokenBusy ? '登录中…' : '令牌登录'}
							</button>
						</div>
						<p class="text-muted text-xs leading-relaxed">
							Gitee 私人令牌用于 HTTPS 推拉与建仓（需勾选 projects / user 等权限）；也可在「仓库库管理」中直接绑定任意 SSH 地址的远端仓库，自动走本机 SSH key。
						</p>
						{#if tokenMsg}
							<p class="rounded-base p-2.5 text-xs {tokenMsg.ok ? 'preset-tonal-success' : 'preset-tonal-error'}">{tokenMsg.text}</p>
						{/if}
					</div>
				</section>
			{/if}
		</div>
	</div>
</div>
