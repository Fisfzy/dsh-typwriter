<script lang="ts">
	import PaperBindReview from '$lib/workspace/PaperBindReview.svelte';
	import { type BoundPaper, type PaperBindingRequest, paperBindingChanged } from '$lib/workspace/paperVersions';

	let { root, request, onClose }: { root: string; request: PaperBindingRequest; onClose: () => void } = $props();
	let remote = $state<BoundPaper>();
	let busy = $state(false);

	function report(result: BoundPaper) {
		remote = result;
		window.dispatchEvent(new CustomEvent(paperBindingChanged, { detail: root }));
	}
</script>

<section class="border-surface-200-800 max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b px-3 py-2.5" aria-label="助手连接仓库">
	<div class="flex items-center justify-between gap-2">
		<h3 class="text-sm font-semibold">助手连接仓库</h3>
		<button type="button" class="text-link text-xs hover:underline" disabled={busy} onclick={onClose}
			>{remote ? '关闭结果' : '取消连接'}</button
		>
	</div>
	{#if remote}
		<div class="space-y-1 text-xs" role="status">
			<p class="font-medium">
				{remote.state === 'empty'
					? '已绑定 · Git 已读到空仓库'
					: remote.state === 'synced'
						? '已绑定 · 远端分支与本地提交一致'
						: '已绑定 · Git 已读到远端，版本未同步'}
			</p>
			<p class="break-all">{remote.url}</p>
			<p class="break-all">{remote.targetBranch} · {remote.remoteHead ? remote.remoteHead.slice(0, 12) : '远端无此分支版本'}</p>
			<p class="text-muted">本次未上传文件。上传仍需作者单独核对并确认。</p>
		</div>
	{:else}
		<PaperBindReview {root} {request} autoProbe bind:busy onBound={report} />
	{/if}
</section>
