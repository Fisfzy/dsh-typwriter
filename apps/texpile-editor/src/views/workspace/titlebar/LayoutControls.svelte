<script lang="ts">
	import { isDesktop } from '$lib/workspace/fileSystem';
	import { onWindowButtonsMoved, windowButtonsAtEnd } from '$lib/chrome/windowOverlay';
	import type { PaneLayout } from '$lib/workspace/paneLayout.svelte';
	import type { TerminalDockState } from '$lib/workspace/terminalDockState.svelte';
	import LayoutMenu from './LayoutMenu.svelte';
	import { Bot, PanelRightClose, PanelRightOpen } from '@lucide/svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import { acpBridge } from '$lib/ai/agentPanel/acpBridge';
	import { nativeSessionBridge } from '$lib/ai/agentPanel/nativeBridge';
	import { panelTabOff } from '$lib/ai/agentPanel/agentOffer.svelte';
	import { pendingAgentPrompt } from '$lib/ai/agentPanel/pendingPrompt.svelte';
	import { m } from '$lib/paraglide/messages';

	type Props = {
		panes: PaneLayout;
		termDock: TerminalDockState;
		/** a file opened on its own has nothing to arrange, so no menu */
		project: boolean;
		splittable: boolean;
		/** the open document is HTML: the pane previews the page, which the popout window cannot host */
		previewHtml: boolean;
	};
	const props: Props = $props();
	// the browser build ends the bar with its download link; the desktop app with whatever window buttons sit on the right
	let buttonsAtEnd = $state(windowButtonsAtEnd());
	$effect(() => onWindowButtonsMoved(() => (buttonsAtEnd = windowButtonsAtEnd())));
	const divided = $derived(!isDesktop() || buttonsAtEnd);
	// the AGENT pane can run here: the bridge exists and AI is not turned off (same gate as LayoutMenu's items)
	const agentOn = $derived(!panelTabOff() && (!!nativeSessionBridge() || !!acpBridge()));
	// 外部入口（文件菜单「导出 Word」等）注入预填指令时，面板没开就先开——注入的文本由
	// AgentPromptBox 自己消费；这里只负责把门打开
	$effect(() => {
		if (pendingAgentPrompt.current && agentOn && !props.panes.agentPaneOpen) props.panes.setAgentPane(true);
	});

	// 右侧栏一键收起/展开：右侧页面（PDF 审阅、AGENT 对话、代码修改）的总开关，与右缘活动栏同源。
	// 收起前记下开着哪些页，展开时原样恢复；没记过（或记下的页现在都开不了）就开 PDF 预览。
	// 左栏不碰——它有自己的开关（布局菜单 / Ctrl+B），右侧让出空间后它按原逻辑自己回来。
	const pdfDocked = $derived(props.panes.pdfPaneOpen && !props.panes.pdfPopout);
	const rightOpen = $derived(pdfDocked || props.panes.agentPaneOpen || props.panes.reviewOpen);
	const rightTip = $derived(rightOpen ? m.ws_right_sidebar_collapse() : m.ws_right_sidebar_expand());
	let rightMemory: { pdf: boolean; agent: boolean; review: boolean } | null = null;
	function openPdfDocked(): void {
		// 预览在独立窗口里时把它领回右栏，而不是对一个已经开着的页再开一次
		if (props.panes.pdfPopout) props.panes.setPdfPopout(false);
		else props.panes.setPdfPaneOpen(true);
	}
	function toggleRight(): void {
		if (rightOpen) {
			rightMemory = { pdf: pdfDocked, agent: props.panes.agentPaneOpen, review: props.panes.reviewOpen };
			if (pdfDocked) props.panes.setPdfPaneOpen(false);
			if (props.panes.agentPaneOpen) props.panes.setAgentPane(false);
			if (props.panes.reviewOpen) props.panes.setReviewPane(false);
			return;
		}
		const memory = rightMemory;
		rightMemory = null;
		let restored = false;
		if (memory?.pdf) {
			openPdfDocked();
			restored = true;
		}
		if (memory?.agent && agentOn) {
			props.panes.setAgentPane(true);
			restored = true;
		}
		if (memory?.review) {
			props.panes.setReviewPane(true);
			restored = true;
		}
		if (!restored) openPdfDocked();
	}
</script>

{#if props.project}
	<div class="app-no-drag flex items-center self-center {divided ? '' : 'mr-1.5'}">
		<!-- AGENT 对话：从布局菜单里独立出来，常驻在「布局」左边；tint = 面板开着 -->
		{#if agentOn}
			<button
				class="btn btn-sm preset-tonal mr-0.5 max-w-48 gap-1 overflow-hidden px-2 text-xs {props.panes.agentPaneOpen
					? 'preset-filled-primary-500'
					: ''}"
				use:tip={m.ws_agent_chat()}
				aria-label={m.ws_agent_chat()}
				aria-pressed={props.panes.agentPaneOpen}
				onclick={() => props.panes.setAgentPane(!props.panes.agentPaneOpen)}
			>
				<Bot class="size-3.5 shrink-0" />
				<span class="hidden min-w-0 truncate xl:inline">{m.ws_agent_chat()}</span>
			</button>
		{/if}
		<LayoutMenu panes={props.panes} termDock={props.termDock} splittable={props.splittable} previewHtml={props.previewHtml} />
		<!-- 右侧栏：一键收起全部右侧页面 / 展开；tint = 右侧有页面开着 -->
		<button
			class="btn-icon btn-icon-sm ml-0.5 {rightOpen ? 'preset-filled-primary-500' : 'hover:preset-tonal'}"
			use:tip={rightTip}
			aria-label={rightTip}
			aria-pressed={rightOpen}
			onclick={toggleRight}
		>
			{#if rightOpen}
				<PanelRightClose class="size-3.5" />
			{:else}
				<PanelRightOpen class="size-3.5" />
			{/if}
		</button>
	</div>
{/if}
{#if divided}
	<div class="border-surface-300-700 mx-2 h-4 w-px shrink-0 self-center border-l"></div>
{/if}
