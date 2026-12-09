<script lang="ts">
	import { GitBranch, History, RefreshCw } from '@lucide/svelte';
	import Modal from '$lib/modals/Modal.svelte';
	import ModalActions from '$lib/modals/ModalActions.svelte';
	import { paperError, paperVersions, type PaperBindingRequest, type PaperStatus, type PaperVersion } from '$lib/workspace/paperVersions';
	import PaperRemotePanel from './PaperRemotePanel.svelte';
	import PaperExcerptModal from './PaperExcerptModal.svelte';

	let {
		root,
		assistantRequest,
		onRequestConsumed,
		flush,
		onClone,
		onChange
	}: {
		root: string;
		assistantRequest: PaperBindingRequest | null;
		onRequestConsumed: () => void;
		flush: () => Promise<boolean>;
		onClone: (path: string) => void;
		onChange: () => void;
	} = $props();

	let status = $state<PaperStatus>();
	let name = $state('');
	let selected = $state<string[]>([]);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	let version = $state<PaperVersion | null>(null);
	let files = $state<string[]>([]);
	let file = $state('');
	let diff = $state<string | null>(null);
	let confirm = $state(false);
	let excerpt = $state(false);
	let dialogError = $state('');

	const button = 'btn btn-xs preset-outlined-surface-200-800 hover:preset-tonal';
	function dateText(value: string) {
		return new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
	}

	function changeText(state: string) {
		return state === '??' || state.includes('A') ? '新增' : state.includes('D') ? '删除' : '修改';
	}

	async function flushEdits() {
		if (!(await flush())) throw new Error('unwritten');
	}

	async function readStatus(reset: boolean) {
		const previous = status?.changes.map(({ path }) => path) ?? [];
		await flushEdits();
		const result = await paperVersions('status', root, undefined);
		selected = result.changes.map(({ path }) => path).filter((path) => reset || selected.includes(path) || !previous.includes(path));
		status = result;
	}

	async function work(fn: () => Promise<void>) {
		if (busy) return;
		busy = true;
		error = '';
		dialogError = '';
		notice = '';
		try {
			await fn();
		} catch (e) {
			if (version) dialogError = paperError(e);
			else error = paperError(e);
		} finally {
			busy = false;
		}
	}

	$effect(() => {
		if (root) {
			// The parent keys the panel by root, so selections never survive a folder switch.
			queueMicrotask(() => void work(() => readStatus(true)));
		}
	});

	function save() {
		if (!name.trim() || !selected.length) return;
		return work(async () => {
			await flushEdits();
			await paperVersions('save', root, { name, paths: $state.snapshot(selected) });
			name = '';
			notice = '已保存本地版本，未上传。';
			await readStatus(false);
		});
	}

	function openVersion(entry: PaperVersion) {
		return work(async () => {
			version = entry;
			diff = null;
			file = '';
			files = [];
			confirm = false;
			await flushEdits();
			files = await paperVersions('files', root, { hash: entry.hash });
			file = files[0] ?? '';
			if (file) diff = await paperVersions('compare', root, { hash: entry.hash, path: file });
		});
	}

	function compare() {
		diff = null;
		confirm = false;
		return work(async () => {
			if (!version || !file) return;
			await flushEdits();
			diff = await paperVersions('compare', root, { hash: version.hash, path: file });
		});
	}

	function restore() {
		return work(async () => {
			if (!version || !file || !confirm) return;
			await flushEdits();
			await paperVersions('restore', root, { hash: version.hash, path: file });
			notice = `已取回 ${file}，未改动其他文件。`;
			version = null;
			onChange();
			await readStatus(false);
		});
	}

	function finishExcerpt() {
		excerpt = false;
		version = null;
		onChange();
		void work(async () => {
			notice = '已取回所选段落，未改动其他正文。';
			await readStatus(false);
		});
	}

	function undo(id: string) {
		return work(async () => {
			await flushEdits();
			await paperVersions('undo', root, { id });
			notice = '已撤销取回，恢复到操作前。';
			onChange();
			await readStatus(false);
		});
	}
</script>

<div class="flex h-full flex-col overflow-y-auto text-sm">
	<section class="flex min-h-44 flex-1 flex-col gap-2 px-3 py-3">
		<div class="flex items-center gap-1.5">
			<GitBranch class="size-4 shrink-0" />
			<h2 class="min-w-0 flex-1 truncate font-semibold">论文版本</h2>
			<button
				class="btn-icon btn-icon-xs hover:preset-tonal"
				title="刷新论文版本"
				aria-label="刷新论文版本"
				type="button"
				disabled={busy}
				onclick={() => work(() => readStatus(false))}
			>
				<RefreshCw class="size-3.5" />
			</button>
		</div>
		{#if status}<p class="text-muted truncate text-xs">
				{status.hasRepo ? `已有本地 Git 仓库${status.branch ? ` · ${status.branch}` : ''}` : '尚无本地 Git 仓库'}
			</p>{/if}
		{#if error}<p class="text-warning-ink text-xs break-words" role="alert">{error}</p>{/if}
		{#if notice}<p class="text-xs" role="status">{notice}</p>{/if}
		<h3 class="text-xs font-semibold">当前改动 {status?.changes.length ?? ''}</h3>
		{#if status?.changes.length}
			<ul class="scroll-inset-r min-h-9 flex-1 space-y-1 overflow-y-auto">
				{#each status.changes as item (item.path)}
					<li>
						<label class="flex items-center gap-1.5">
							<input class="checkbox size-3.5 shrink-0" type="checkbox" bind:group={selected} value={item.path} disabled={busy} />
							<span class="min-w-0 flex-1 truncate text-xs" title={item.path}>{item.path}</span>
							<span class="text-muted shrink-0 text-xs">{changeText(item.state)}</span>
						</label>
					</li>
				{/each}
			</ul>
		{:else if status}
			<p class="text-muted text-xs">没有可保存的改动。</p>
		{:else if busy}
			<p class="text-muted text-xs" role="status">正在读取当前稿…</p>
		{/if}
		{#if status?.excluded || status?.truncated}
			<p class="text-muted text-xs">
				{status.excluded ? `已排除 ${status.excluded} 个构建产物或不宜纳入的文件。` : ''}{status.truncated
					? '仅列出前 500 个可保存的改动。'
					: ''}
			</p>
		{/if}
		<form
			class="space-y-1.5"
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<input
				class="input text-xs"
				type="text"
				aria-label="版本说明"
				placeholder="版本说明，如：摘要初稿"
				maxlength="160"
				bind:value={name}
				disabled={busy || !selected.length}
			/>
			<button class="btn btn-xs preset-filled-primary-500 w-full" type="submit" disabled={busy || !name.trim() || !selected.length}
				>保存本地版本</button
			>
		</form>
	</section>

	<section class="border-surface-200-800 flex min-h-32 flex-1 flex-col gap-2 border-t px-3 py-2.5">
		<div class="flex items-center gap-1.5">
			<History class="size-4 shrink-0" />
			<h2 class="text-xs font-semibold">版本历史</h2>
		</div>
		{#if status?.history.length}
			<ol class="scroll-inset-r min-h-0 flex-1 space-y-1 overflow-y-auto">
				{#each status.history as entry (entry.hash)}
					<li>
						<button
							class="hover:preset-tonal flex w-full flex-col rounded px-1 py-1 text-left"
							type="button"
							disabled={busy}
							onclick={() => openVersion(entry)}
							title={entry.name}
						>
							<span class="max-w-full truncate text-xs font-medium">{entry.name}</span>
							<span class="text-muted text-xs">{dateText(entry.date)} · {entry.hash.slice(0, 7)}</span>
						</button>
					</li>
				{/each}
			</ol>
		{:else}
			<p class="text-muted text-xs">还没有版本。保存本地版本后，可以和当前稿比较，再按段落或文件取回。</p>
		{/if}
		{#if status?.recoveries[0]}
			{@const recovery = status.recoveries[0]}
			<button class={button} type="button" disabled={busy} onclick={() => undo(recovery.id)} title={recovery.path}>撤销上次取回</button>
		{/if}
	</section>

	<PaperRemotePanel
		{root}
		branch={status?.branch ?? null}
		head={status?.head ?? null}
		{assistantRequest}
		{onRequestConsumed}
		{onClone}
		onBound={() => work(() => readStatus(false))}
	/>
</div>

{#if version}
	<Modal
		title="和当前稿比较"
		icon={History}
		card="max-h-full max-w-2xl overflow-y-auto p-5"
		dismissable={!busy}
		onClose={() => (version = null)}
	>
		<p class="mb-2 text-sm font-medium break-words">{version.name} · <code>{version.hash.slice(0, 7)}</code></p>
		{#if files.length}
			<label class="block text-sm">
				<span>有差异的文件</span>
				<select class="select mt-1" bind:value={file} disabled={busy} onchange={compare}>
					{#each files as path (path)}<option value={path}>{path}</option>{/each}
				</select>
			</label>
			{#if diff !== null}
				<pre class="border-surface-200-800 my-3 max-h-[45vh] overflow-auto rounded border p-2 text-xs">{diff || '无差异'}</pre>
			{/if}
		{:else if !busy && !dialogError}
			<p class="text-muted text-sm">当前稿与此版本没有可比较的文件差异。</p>
		{/if}
		{#if dialogError}<p class="text-warning-ink my-2 text-sm" role="alert">{dialogError}</p>{/if}
		{#if confirm}
			<p class="my-2 text-sm break-words">只用历史内容替换 <strong>{file}</strong>。当前内容会保留用于撤销，不会改动其他文件。</p>
		{/if}
		<ModalActions
			class="mt-3"
			buttons={[
				{ label: '关闭', role: 'cancel', disabled: busy, onclick: () => (version = null) },
				...(file && diff && !confirm ? [{ label: '只取回选中段落', role: 'primary' as const, busy, onclick: () => (excerpt = true) }] : []),
				...(file && diff
					? [
							{
								label: confirm ? '确认取回此文件' : '取回此文件',
								role: (confirm ? 'primary' : 'secondary') as 'primary' | 'secondary',
								busy,
								onclick: () => (confirm ? void restore() : (confirm = true))
							}
						]
					: [])
			]}
		/>
	</Modal>
{/if}

{#if excerpt && version}
	<PaperExcerptModal {root} hash={version.hash} path={file} {flush} onClose={() => (excerpt = false)} onRestore={finishExcerpt} />
{/if}
