<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { CircleUser, Copy, Check, LoaderCircle, ExternalLink, LogOut, KeyRound } from '@lucide/svelte';
	import { errorMessage, getGitBridge } from './gitBridge';
	import { modalData, refreshOverview } from './gitModalShared.svelte';

	let clientIdDraft = $state('');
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

	let tokenHost = $state<'gitee.com' | 'github.com'>('gitee.com');
	let tokenValue = $state('');
	let tokenBusy = $state(false);
	let tokenMsg = $state<{ ok: boolean; text: string } | null>(null);

	const clientIdConfigured = $derived(!!modalData.overview?.oauth?.clientIdConfigured || modalData.githubAvailableState);

	onMount(() => {
		void (async () => {
			try {
				clientIdDraft = (await getGitBridge()?.getGithubClientId()) || '';
			} catch {
				/* optional prefill */
			}
		})();
	});

	onDestroy(() => {
		if (deviceFlow) void cancelDeviceFlow(true);
	});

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
			modalData.githubAvailableState = true;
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
			} else if (!result?.cancelled && result?.failure !== 'cancelled') {
				signInNotice = { ok: false, text: result?.error || result?.failure || '登录未完成' };
			}
			await refreshOverview();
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
			modalData.githubUser = null;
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
				tokenMsg = {
					ok: true,
					text: `令牌登录成功：@${r.login || (tokenHost === 'gitee.com' ? modalData.giteeUser : modalData.githubUser) || tokenHost}`
				};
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

<section class="space-y-4">
	<div class="border-surface-200-800 bg-surface-100-900 rounded-base space-y-3 border p-4">
		<div class="flex items-center justify-between">
			<div class="flex items-center gap-2 font-medium">
				<CircleUser class="size-4" />
				GitHub 账号
			</div>
			{#if modalData.githubUser}
				<span class="preset-tonal-success rounded px-2 py-0.5 text-xs">已登录</span>
			{:else}
				<span class="text-muted text-xs">未登录</span>
			{/if}
		</div>

		{#if modalData.githubUser}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<div class="flex items-center gap-2.5">
					<div class="bg-surface-200-800 flex size-10 items-center justify-center rounded-full font-semibold">
						{modalData.githubUser.slice(0, 1).toUpperCase()}
					</div>
					<div>
						<div class="font-medium">@{modalData.githubUser}</div>
						<div class="text-muted text-xs">推送 / 拉取 HTTPS 仓库时将自动注入已存凭证</div>
					</div>
				</div>
				<button
					type="button"
					class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1.5"
					disabled={signOutBusy}
					onclick={() => void signOutGithub()}
				>
					<LogOut class="size-3.5" />
					{signOutBusy ? '退出中…' : '退出登录'}
				</button>
			</div>
		{:else}
			{#if !clientIdConfigured}
				<div class="preset-tonal-warning rounded-base space-y-2 p-3 text-xs">
					<p>使用网页登录需要先填写 dsh-typwriter 的 GitHub OAuth App Client ID（需在 GitHub 开启 Device Flow）。</p>
					<p class="text-muted">若宿主已通过环境变量 TYPWRITER_GITHUB_CLIENT_ID 配置，可直接点击下方「浏览器网页登录 GitHub」尝试。</p>
				</div>
				<div class="space-y-2">
					<label class="block text-xs font-medium" for="gl-client-id">GitHub OAuth Client ID</label>
					<div class="flex gap-2">
						<input
							id="gl-client-id"
							class="input flex-1 font-mono text-xs"
							placeholder="Ov23li..."
							bind:value={clientIdDraft}
							disabled={clientIdBusy}
						/>
						<button
							type="button"
							class="btn btn-sm preset-outlined-surface-200-800 shrink-0"
							disabled={clientIdBusy}
							onclick={() => void saveClientId()}
						>
							{clientIdBusy ? '保存中…' : '保存 Client ID'}
						</button>
					</div>
					{#if clientIdMsg}
						<p class="text-xs {clientIdMsg.ok ? 'text-success-ink' : 'text-error-ink'}">{clientIdMsg.text}</p>
					{/if}
				</div>
			{/if}

			{#if deviceFlow}
				<div class="border-surface-300-700 bg-surface-50-950 rounded-base space-y-3 border p-4 text-center">
					{#if deviceFlow.phase === 'starting' || !deviceFlow.userCode}
						<div class="text-muted flex items-center justify-center gap-2 text-xs">
							<LoaderCircle class="size-4 animate-spin" /> 正在请求 GitHub 设备码…
						</div>
					{:else}
						<p class="text-muted text-xs">在浏览器打开的 GitHub 授权页输入以下设备码：</p>
						<div class="font-mono text-2xl font-bold tracking-[0.25em] select-all">{deviceFlow.userCode}</div>
						<div class="flex flex-wrap justify-center gap-2">
							<button
								type="button"
								class="btn btn-sm preset-outlined-surface-200-800 hover:preset-tonal gap-1.5 text-xs"
								onclick={() => void copyUserCode()}
							>
								{#if deviceFlow.copied}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
								{deviceFlow.copied ? '已复制' : '复制设备码'}
							</button>
							<button
								type="button"
								class="btn btn-sm preset-filled-primary-500 gap-1.5 text-xs"
								onclick={() => void openVerificationPage()}
							>
								<ExternalLink class="size-3.5" />
								打开授权网页
							</button>
						</div>
						<div class="border-surface-200-800 border-t pt-3">
							<div class="text-muted mb-2 flex items-center justify-center gap-2 text-xs">
								<LoaderCircle class="size-3.5 animate-spin" /> 正在等待浏览器授权…
							</div>
							<button type="button" class="btn btn-sm preset-outlined-surface-200-800 text-xs" onclick={() => void cancelDeviceFlow()}
								>取消登录</button
							>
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

	<div class="border-surface-200-800 bg-surface-100-900 rounded-base space-y-3 border p-4">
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
		{#if tokenHost === 'gitee.com' && modalData.giteeUser}
			<p class="text-muted text-xs">Gitee 当前已登录：@{modalData.giteeUser}</p>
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
			<button
				type="button"
				class="btn btn-sm preset-filled-primary-500 shrink-0"
				disabled={tokenBusy || !tokenValue.trim()}
				onclick={() => void tokenSignIn()}
			>
				{tokenBusy ? '登录中…' : '令牌登录'}
			</button>
		</div>
		<p class="text-muted text-xs leading-relaxed">
			Gitee 私人令牌用于 HTTPS 推拉与建仓（需勾选 projects / user 等权限）；也可在「仓库库管理」中直接绑定任意 SSH
			地址的远端仓库，自动走本机 SSH key。
		</p>
		{#if tokenMsg}
			<p class="rounded-base p-2.5 text-xs {tokenMsg.ok ? 'preset-tonal-success' : 'preset-tonal-error'}">{tokenMsg.text}</p>
		{/if}
	</div>
</section>
