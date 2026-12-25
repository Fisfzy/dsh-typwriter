<script lang="ts">
	import { onMount } from 'svelte';
	import { RefreshCw, X } from '@lucide/svelte';
	import { commandPalette } from '$lib/workspace/commandPalette.svelte';
	import { getGitBridge } from './gitBridge';
	import { modalData, refreshOverview } from './gitModalShared.svelte';
	import GitLibraryManagePanel from './GitLibraryManagePanel.svelte';
	import GitLibraryAccountPanel from './GitLibraryAccountPanel.svelte';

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
		};
	});

	function requestClose(): void {
		open = false;
		onClose?.();
	}

	function onWindowKeydown(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		requestClose();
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
						: 'text-muted hover:text-surface-950-50 border-transparent'}"
					onclick={() => (tab = 'manage')}
				>
					仓库库管理
				</button>
				<button
					type="button"
					class="border-b-2 px-3 pb-2.5 text-sm font-medium transition-colors {tab === 'account'
						? 'border-primary-500 text-surface-950-50'
						: 'text-muted hover:text-surface-950-50 border-transparent'}"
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
					disabled={modalData.loadingOverview}
					onclick={() => void refreshOverview()}
				>
					<RefreshCw class="size-4 {modalData.loadingOverview ? 'animate-spin' : ''}" />
				</button>
				<button type="button" class="text-muted hover:text-surface-950-50 rounded-base p-1" aria-label="关闭" onclick={requestClose}>
					<X class="size-4" />
				</button>
			</div>
		</div>

		<div class="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
			{#if modalData.bridgeError}
				<div class="preset-tonal-warning rounded-base p-3 text-xs">{modalData.bridgeError}</div>
			{/if}
			{#if modalData.overviewError}
				<div class="preset-tonal-error rounded-base p-3 text-xs">{modalData.overviewError}</div>
			{/if}

			{#if tab === 'manage'}
				<GitLibraryManagePanel onOpenScm={openScmPanel} />
			{:else}
				<GitLibraryAccountPanel />
			{/if}
		</div>
	</div>
</div>
