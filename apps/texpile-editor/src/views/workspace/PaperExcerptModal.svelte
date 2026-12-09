<script lang="ts">
	import Modal from '$lib/modals/Modal.svelte';
	import ModalActions from '$lib/modals/ModalActions.svelte';
	import { paperError, paperVersions, type PaperExcerpts, type PaperTextRange } from '$lib/workspace/paperVersions';

	let {
		root,
		hash,
		path,
		flush,
		onClose,
		onRestore
	}: {
		root: string;
		hash: string;
		path: string;
		flush: () => Promise<boolean>;
		onClose: () => void;
		onRestore: () => void;
	} = $props();

	let busy = $state(true);
	let error = $state('');
	let documents = $state<PaperExcerpts>();
	let oldRange = $state<PaperTextRange>();
	let currentRange = $state<PaperTextRange>();
	const oldExcerpt = $derived(oldRange && documents ? documents.historical.slice(...oldRange) : '');
	const currentExcerpt = $derived(currentRange && documents ? documents.current.slice(...currentRange) : '');

	function selectedRange(field: HTMLTextAreaElement): PaperTextRange | undefined {
		return field.selectionStart < field.selectionEnd ? [field.selectionStart, field.selectionEnd] : undefined;
	}

	async function load() {
		try {
			if (!(await flush())) throw new Error('unwritten');
			documents = await paperVersions('readExcerpts', root, { hash, path });
		} catch (e) {
			error = paperError(e);
		} finally {
			busy = false;
		}
	}

	$effect(() => {
		void load();
	});

	async function restore() {
		if (!documents || !oldRange || !currentRange || busy || error) return;
		busy = true;
		try {
			if (!(await flush())) throw new Error('unwritten');
			await paperVersions('restoreExcerpt', root, {
				hash,
				path,
				revision: documents.revision,
				oldRange: $state.snapshot(oldRange),
				currentRange: $state.snapshot(currentRange)
			});
			onRestore();
		} catch (e) {
			error = paperError(e);
		} finally {
			busy = false;
		}
	}
</script>

<Modal title="只取回选中段落" card="max-h-full max-w-4xl overflow-y-auto p-5" z="z-1400" dismissable={!busy} {onClose}>
	<p class="mb-2 text-sm break-words"><strong>{path}</strong> · 在左边选中要取回的旧文字，在右边选中要替换的当前文字。</p>
	{#if documents}
		<div class="grid gap-3 sm:grid-cols-2">
			{#snippet side(label: string, text: string, excerpt: string, select: (field: HTMLTextAreaElement) => void)}
				<label class="block min-w-0 text-xs font-medium">
					{label}
					<textarea
						class="textarea mt-1 h-40 resize-y font-mono text-xs"
						readonly
						value={text}
						onselect={(event) => select(event.currentTarget)}></textarea>
				</label>
				<div class="mt-2 text-xs">
					<p class="text-muted mb-1">{excerpt ? '所选文字' : '尚未选中任何文字'}</p>
					{#if excerpt}<pre
							class="border-surface-200-800 max-h-28 overflow-auto rounded border p-2 whitespace-pre-wrap">{excerpt}</pre>{/if}
				</div>
			{/snippet}
			<div>{@render side('历史版本 · 要取回的文字', documents.historical, oldExcerpt, (field) => (oldRange = selectedRange(field)))}</div>
			<div>
				{@render side('当前稿 · 要替换的文字', documents.current, currentExcerpt, (field) => (currentRange = selectedRange(field)))}
			</div>
		</div>
		<p class="text-muted mt-3 text-xs">只替换右侧选区，文件中其余内容不变。可在版本历史里撤销。</p>
	{:else if busy}
		<p class="text-muted text-xs" role="status">正在读取两版文字…</p>
	{/if}
	{#if error}<p class="text-warning-ink mt-2 text-sm" role="alert">{error}</p>{/if}
	<ModalActions
		class="mt-3"
		buttons={[
			{ label: '返回比较', role: 'cancel', disabled: busy, onclick: onClose },
			{
				label: '确认只取回所选段落',
				role: 'primary',
				busy,
				disabled: !!error || !oldExcerpt || !currentExcerpt || oldExcerpt === currentExcerpt,
				onclick: restore
			}
		]}
	/>
</Modal>
