<script lang="ts">
	import { pendingPaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
	import { toaster } from '$lib/modals/toaster-svelte';

	let edit = $derived(pendingPaperEdit.current);
	let applying = $state(false);
	let refused = $state.raw<typeof pendingPaperEdit.current>(null);
	let stale = $derived(refused !== null && refused === edit);

	$effect(() => {
		if (edit !== null && !edit.isCurrent()) pendingPaperEdit.current = null;
	});

	function discard(): void {
		pendingPaperEdit.current = null;
		refused = null;
	}

	async function accept(): Promise<void> {
		const proposal = edit;
		if (!proposal || applying || stale) return;
		applying = true;
		try {
			if (!(await proposal.accept())) {
				if (edit === proposal) refused = proposal;
				return;
			}
			if (edit === proposal) discard();
			toaster.success({ title: '已应用修改建议' });
		} catch (e) {
			toaster.error({ title: '无法应用修改建议', description: e instanceof Error ? e.message : String(e) });
		} finally {
			applying = false;
		}
	}
</script>

{#if edit}
	<section
		aria-labelledby="paper-proposal-title"
		class="bg-surface-100-900 border-surface-300-700 rounded-container fixed right-3 bottom-4 left-3 z-[90] ml-auto flex max-h-[75dvh] max-w-2xl flex-col gap-3 overflow-auto border p-4 text-sm shadow-xl"
	>
		<div class="min-w-0">
			<h2 id="paper-proposal-title" class="font-semibold">审阅 AGENT 修改建议</h2>
			<p class="text-muted truncate font-mono text-xs" title={edit.file}>{edit.file}:{edit.fromLine}–{edit.toLine}</p>
			<p class="text-muted mt-1 [overflow-wrap:anywhere]">{edit.intent}</p>
		</div>
		<div class="grid min-w-0 gap-2 sm:grid-cols-2">
			<div class="min-w-0">
				<h3 class="text-error-ink mb-1 text-xs font-semibold">原文</h3>
				<pre
					class="preset-tonal-error rounded-base max-h-[34dvh] overflow-auto p-2 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">{edit.before}</pre>
			</div>
			<div class="min-w-0">
				<h3 class="text-success-ink mb-1 text-xs font-semibold">建议修改</h3>
				<pre
					class="preset-tonal-success rounded-base max-h-[34dvh] overflow-auto p-2 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">{edit.after ||
						'（删除选区）'}</pre>
			</div>
		</div>
		<p class="text-muted text-xs" role="status">
			{stale ? '文件已变化，无法应用这条建议。请拒绝后重新选择。' : '接受前不会修改论文。'}
		</p>
		<div class="flex justify-end gap-2">
			<button type="button" class="btn btn-sm preset-tonal" disabled={applying} onclick={discard}>拒绝</button>
			<button type="button" class="btn btn-sm preset-filled-primary-500" disabled={applying || stale} onclick={accept}>
				{applying ? '正在检查文件…' : '接受修改'}
			</button>
		</div>
	</section>
{/if}
