<script lang="ts">
	import { Cloud, RefreshCw } from '@lucide/svelte';
	import { untrack } from 'svelte';
	import Modal from '$lib/modals/Modal.svelte';
	import ModalActions from '$lib/modals/ModalActions.svelte';
	import {
		paperError,
		paperVersions,
		type PaperBindingRequest,
		type PaperRemote,
		type PaperUpload,
		type PaperVisibility
	} from '$lib/workspace/paperVersions';

	let {
		root,
		branch,
		head,
		assistantRequest,
		onRequestConsumed,
		onClone,
		onBound
	}: {
		root: string;
		branch: string | null;
		head: string | null;
		assistantRequest: PaperBindingRequest | null;
		onRequestConsumed: () => void;
		onClone: (path: string) => void;
		onBound: () => void;
	} = $props();

	type Mode = 'bind' | 'clone' | 'create';
	let remote = $state<PaperRemote | null>(null);
	let checking = $state(false);
	let busy = $state(false);
	let error = $state('');
	let dialogError = $state('');
	let mode = $state<Mode | null>(null);
	let assistant = $state(false);
	let url = $state('');
	let name = $state('');
	let targetBranch = $state('');
	let plan = $state<PaperUpload | null>(null);
	let reviewed = $state(false);
	let declared = $state<Exclude<PaperVisibility, 'UNKNOWN'> | ''>('');
	let checkGeneration = 0;
	let previousHead: string | null | undefined;

	const visibilityLabel = { PRIVATE: '私有', INTERNAL: '组织内部', PUBLIC: '公开', UNKNOWN: '写作台无法核实' };
	const labels = { unbound: '尚未选择远程仓库', empty: '已连接 · 空仓库', connected: '已连接 · 版本未同步', synced: '本地最新版本已同步' };
	const formLabel = { bind: '绑定并验证', clone: '选择位置并克隆', create: '创建私有库并验证' };
	const frame = 'border-surface-200-800 shrink-0 space-y-1.5 border-t px-3 py-2.5';
	const secondary = 'btn btn-xs preset-outlined-surface-200-800 hover:preset-tonal';

	async function check() {
		const generation = ++checkGeneration;
		error = '';
		checking = true;
		remote = null;
		try {
			const result = await paperVersions('inspect', root, undefined);
			if (generation === checkGeneration) remote = result;
		} catch (e) {
			if (generation === checkGeneration) error = paperError(e);
		} finally {
			if (generation === checkGeneration) checking = false;
		}
	}

	$effect(() => {
		if (previousHead === head) return;
		previousHead = head;
		untrack(() => void check());
	});

	$effect(() => {
		if (assistantRequest && !checking && !busy && !plan) {
			untrack(() => {
				start(true, assistantRequest ?? undefined);
				onRequestConsumed();
			});
		}
	});

	function start(withAssistant = false, request?: PaperBindingRequest) {
		if (busy || plan) return;
		assistant = withAssistant;
		mode = 'bind';
		url = request?.url ?? '';
		name = '';
		targetBranch = branch ?? 'main';
		dialogError = request?.rejectedAddress ? '未采用这条地址。请填写不含密码或令牌的 HTTPS 或 SSH 仓库地址。' : '';
	}

	async function apply() {
		if (busy || !mode) return;
		const action = mode;
		busy = true;
		dialogError = '';
		try {
			if (action === 'clone') {
				const result = await paperVersions('clone', root, { url, name });
				mode = null;
				onClone(result.root);
				return;
			}
			++checkGeneration;
			checking = false;
			remote =
				action === 'create'
					? await paperVersions('create', root, { name, branch: targetBranch })
					: await paperVersions('bind', root, { url, branch: targetBranch });
			error = '';
			mode = null;
			onBound();
		} catch (e) {
			dialogError = paperError(e);
		} finally {
			busy = false;
		}
	}

	async function prepare() {
		if (busy || checking) return;
		busy = true;
		error = '';
		try {
			plan = await paperVersions('prepareUpload', root, undefined);
			reviewed = false;
			declared = plan.visibility === 'UNKNOWN' ? '' : plan.visibility;
			dialogError = '';
		} catch (e) {
			error = paperError(e);
		} finally {
			busy = false;
		}
	}

	async function upload() {
		if (!plan || busy || !reviewed || !declared) return;
		busy = true;
		dialogError = '';
		try {
			remote = await paperVersions('upload', root, { token: plan.token, visibility: declared });
			plan = null;
		} catch (e) {
			plan = null;
			remote = null;
			error = paperError(e);
		} finally {
			busy = false;
		}
	}
</script>

<section class={frame}>
	<div class="flex items-center gap-1.5">
		<Cloud class="size-4 shrink-0" />
		<h2 class="text-xs font-semibold">远程同步 <span class="text-muted font-normal">· 可选</span></h2>
		<button
			class="btn-icon btn-icon-xs hover:preset-tonal ml-auto"
			type="button"
			aria-label="重新验证远程"
			title="重新验证远程"
			disabled={checking || busy}
			onclick={check}
		>
			<RefreshCw class="size-3.5" />
		</button>
	</div>
	<p class="text-muted text-xs" role="status">{checking ? '正在实际读取远端…' : remote ? labels[remote.state] : '连接未验证'}</p>
	{#if remote && remote.state !== 'unbound'}
		<p class="text-muted truncate text-xs" title={remote.url}>{remote.url}</p>
		<p class="text-muted truncate text-xs" title={remote.targetBranch}>
			{remote.targetBranch}{remote.remoteHead ? ` · 远端 ${remote.remoteHead.slice(0, 7)}` : ' · 远端无此分支版本'}
		</p>
	{/if}
	{#if error}<p class="text-warning-ink text-xs break-words" role="alert">{error}</p>{/if}
	<div class="flex flex-wrap gap-1.5">
		<button class={secondary} type="button" disabled={busy} onclick={() => start()}>绑定仓库</button>
		{#if head && remote && (remote.state === 'connected' || remote.state === 'empty')}
			<button class={secondary} type="button" disabled={busy || checking} onclick={prepare}>核对并上传</button>
		{/if}
	</div>
	<button class="text-link text-xs hover:underline" type="button" disabled={busy} onclick={() => start(true)}>让助手帮我连接</button>
</section>

{#if mode}
	<Modal title={assistant ? '助手协助连接 Git 仓库' : '连接 Git 仓库'} icon={Cloud} dismissable={!busy} onClose={() => (mode = null)}>
		{#if assistant}
			<p class="text-muted mb-3 text-sm">
				若远端已有稿件，建议克隆到新目录。若只是备份本机稿，绑定空库或创建私有库。助手不会获取凭据，也不会替你确认上传。
			</p>
		{/if}
		<form
			class="space-y-3"
			onsubmit={(event) => {
				event.preventDefault();
				void apply();
			}}
		>
			<label class="block text-sm">
				<span>连接方式</span>
				<select
					class="select mt-1"
					bind:value={mode}
					disabled={busy}
					onchange={() => {
						name = '';
						dialogError = '';
					}}
				>
					<option value="bind">将当前稿绑定到已有远程</option>
					<option value="clone">克隆已有远程到新目录</option>
					{#if !remote || remote.state === 'unbound'}<option value="create">为当前稿创建 GitHub 私有库</option>{/if}
				</select>
			</label>
			{#if mode !== 'create'}
				<label class="block text-sm">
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
			{/if}
			{#if mode === 'clone' || mode === 'create'}
				<label class="block text-sm">
					<span>{mode === 'clone' ? '新文件夹名称' : 'GitHub 所有者 / 仓库名称'}</span>
					<input
						class="input mt-1"
						placeholder={mode === 'clone' ? '论文副本' : 'owner/paper'}
						type="text"
						autocomplete="off"
						spellcheck="false"
						bind:value={name}
						required
						disabled={busy}
					/>
				</label>
			{/if}
			{#if mode !== 'clone'}
				<label class="block text-sm">
					<span>目标分支</span>
					<input class="input mt-1" type="text" autocomplete="off" spellcheck="false" bind:value={targetBranch} required disabled={busy} />
				</label>
			{/if}
			<p class="text-muted text-xs">
				{mode === 'clone'
					? '只克隆到新目录，不覆盖当前稿。'
					: mode === 'create'
						? '需先在系统 GitHub CLI 登录。仅创建私有库，不上传稿件。'
						: '只验证并记录远程，不上传或合并稿件。'}
				凭据由系统 Git 或 SSH 提供，请勿填入地址或聊天。
			</p>
			{#if dialogError}<p class="text-warning-ink text-sm" role="alert">{dialogError}</p>{/if}
			<ModalActions
				buttons={[
					{ label: '取消', role: 'cancel', disabled: busy, onclick: () => (mode = null) },
					{
						label: formLabel[mode],
						role: 'primary',
						busy,
						disabled: (mode !== 'create' && !url.trim()) || (mode !== 'bind' && !name.trim()) || (mode !== 'clone' && !targetBranch.trim()),
						onclick: apply
					}
				]}
			/>
		</form>
	</Modal>
{/if}

{#if plan}
	<Modal title="核对目标和待上传文件" icon={Cloud} dismissable={!busy} onClose={() => (plan = null)}>
		<div class="space-y-3 text-sm">
			<dl class="space-y-1">
				<div>
					<dt class="inline font-semibold">目标：</dt>
					<dd class="inline break-all">{plan.url}</dd>
				</div>
				<div>
					<dt class="inline font-semibold">分支：</dt>
					<dd class="inline break-all">{plan.branch} · <code>{plan.commit.slice(0, 12)}</code></dd>
				</div>
				<div>
					<dt class="inline font-semibold">可见性：</dt>
					<dd class="inline">{visibilityLabel[plan.visibility]}</dd>
				</div>
			</dl>
			{#if plan.visibility === 'UNKNOWN'}
				<label class="block">
					<span>请先在托管平台核对并选择可见性</span>
					<select class="select mt-1" bind:value={declared} disabled={busy}>
						<option value="">选择可见性</option>
						<option value="PRIVATE">私有</option>
						<option value="INTERNAL">组织内部</option>
						<option value="PUBLIC">公开</option>
					</select>
				</label>
			{/if}
			<div>
				<h3 class="font-semibold">本次上传涉及 {plan.files.length} 个文件</h3>
				<p class="text-muted text-xs">包含此次上传的历史版本中曾出现的文件，不只是当前稿。未保存为版本的改动不会上传。</p>
				<ul class="border-surface-200-800 mt-2 max-h-40 overflow-auto rounded border px-2 py-1 font-mono text-xs">
					{#each plan.files as path (path)}<li class="py-0.5 break-all">{path}</li>{/each}
				</ul>
			</div>
			<label class="flex items-start gap-2"
				><input type="checkbox" class="checkbox mt-0.5" bind:checked={reviewed} disabled={busy} />
				<span>我已核对目标、可见性和文件，确认上传。</span></label
			>
			<ModalActions
				buttons={[
					{ label: '取消', role: 'cancel', disabled: busy, onclick: () => (plan = null) },
					{ label: '确认上传', role: 'primary', busy, disabled: !reviewed || !declared, onclick: upload }
				]}
			/>
		</div>
	</Modal>
{/if}
