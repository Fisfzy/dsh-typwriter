<script lang="ts">
	// tinymist's preview, framed.
	//
	// The document is rendered by tinymist's own viewer page - incremental SVG patching, ctrl+wheel
	// zoom, its keybindings, click-to-jump - which we fetch, theme and re-serve on loopback (see
	// electron/src/typstPreviewPage.ts). This component is the frame around it.
	//
	// The frame is a SEPARATE ORIGIN, so the page cannot reach this window's bridges. The only
	// channel between us is postMessage, and the bridge on the far side is one we injected. That is
	// what lets the zoom control below drive a viewer we cannot otherwise touch.
	import { tip } from '$lib/components/tooltip.svelte';
	import {
		ZoomIn,
		ZoomOut,
		Crosshair,
		FileOutput,
		PictureInPicture2,
		RefreshCw,
		SquareDashedMousePointer,
		ClipboardCopy
	} from '@lucide/svelte';
	import { typstExport } from '../export/dialog/typstExportState.svelte';
	import type { Snippet } from 'svelte';
	import PreviewToolbar, { type PreviewToolbarPlace } from '$lib/preview/PreviewToolbar.svelte';
	import ColorVisionMenu from '$lib/preview/colorVision/ColorVisionMenu.svelte';
	import ColorVisionFilter from '$lib/preview/colorVision/ColorVisionFilter.svelte';
	import InvertColorsItem from '$lib/preview/invertColors/InvertColorsItem.svelte';
	import { pagesInverted } from '$lib/preview/invertColors/pagesInverted';
	import AgentCanvas from './agentCanvas/AgentCanvas.svelte';
	import { canProposePaperEdit } from './agentCanvas/agentCanvasTurn';
	import { paperProposalActionLabel, paperProposalTooltip } from './agentCanvas/paperProposalCapability.svelte';
	import PaperProposalStatusNote from './agentCanvas/PaperProposalStatusNote.svelte';
	import { agentCanvas } from './agentCanvas/agentCanvasState.svelte';
	import { resolvedMode, themeEpoch } from '$lib/theme';
	import { settings, updateSettings } from '$lib/settings';
	import { followScrollTick, guestJumpFreezeTick } from './followSignal';
	import { scrollbarRadius, textColour, themeColour } from './themeColour';
	import { askForProgram, tinymistMissing } from '$lib/modals/window/missingProgram/missingProgram.svelte';
	import { m } from '$lib/paraglide/messages';
	import { addTypstDiagnosticsListener } from '../intellisense/lspClient';
	import { fileService } from '$lib/files/service/fileService';
	import { toaster } from '$lib/modals/toaster-svelte';
	import { startCopyCollection, cancelCopyCollection, type JumpCorner } from './agentCanvas/regionResolve';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	type Props = {
		/** `host:port` of the running preview server, or null while it is still starting */
		host: string | null;
		/** a splitter is being dragged; hold the frame's size instead of reflowing it every frame */
		paneDragging: boolean;
		/** move the preview into its own OS window; null (already popped out) hides the button */
		onPopout?: (() => void) | null;
		/** docked in the pane, where this row stands in for a tab strip; false in the popped-out window */
		asTabStrip?: boolean;
		/** the project's controls, at the start of the bar as on the PDF's; the status then gives way first */
		controls?: Snippet;
	};
	let { host, paneDragging, onPopout = null, asTabStrip = true, controls }: Props = $props();

	let frameBox = $state<HTMLDivElement | null>(null);
	/**
	 * The frame's width, frozen for the duration of a splitter drag.
	 *
	 * An iframe re-lays out its whole document on every width change, and this one re-renders a
	 * typeset document, so following the pointer costs a full reflow per frame. Holding the old
	 * width and taking the cost once on release is what keeps the drag smooth; the frame is blurred
	 * meanwhile so the stale size reads as deliberate rather than broken.
	 */
	let frozenWidth = $state<number | null>(null);
	$effect(() => {
		if (paneDragging) {
			if (frozenWidth === null && frameBox) frozenWidth = frameBox.clientWidth;
		} else {
			frozenWidth = null;
		}
	});

	const CHANNEL = 'texpile-preview';

	let frameUrl = $state<string | null>(null);
	/** 预览页是否同源提供（web 宿主）——画布框选据此选择合成角点/点击定位 */
	let sameOriginPreview = $state(false);
	let error = $state<string | null>(null);
	let zoom = $state<number | null>(null);
	let frame = $state<HTMLIFrameElement | null>(null);

	const dark = $derived(resolvedMode.current === 'dark');

	// tracked on the theme epoch too: the probe reads computed colours, which change once a chosen
	// theme's stylesheet has loaded, not when its name does
	const background = $derived.by(() => {
		void themeEpoch.current;
		return themeColour('--solid-pdf-page-area-bg', dark ? '#09090b' : '#f4f4f5');
	});
	const scrollbarThumb = $derived.by(() => {
		void themeEpoch.current;
		void dark;
		return textColour(dark ? '#fafafa' : '#18181b');
	});
	const cornerRadius = $derived.by(() => {
		void themeEpoch.current;
		return scrollbarRadius();
	});
	const foreground = $derived.by(() => {
		void themeEpoch.current;
		return dark ? themeColour('--color-surface-200', '#e4e4e7') : themeColour('--color-surface-700', '#3f3f46');
	});

	$effect(() => {
		// tracked: the host, and the theme colours baked into the page at prepare time
		const h = host;
		// A hidden pane keeps its host. Losing it means the task was actually detached.
		frameUrl = null;
		status = null;
		error = null;
		zoom = null;
		if (!h) return;
		const bg = background;
		const fg = foreground;
		const thumb = scrollbarThumb;
		const radius = cornerRadius;
		const isDark = dark;
		let cancelled = false;

		// Checked as a FUNCTION, not just for the bridge object. `?.` guards a missing bridge (the
		// browser dev server has none) but not a bridge missing this method, which is what a stale
		// electron/dist/preload.js looks like - and that threw inside the effect and took the pane
		// down with it. A preview we cannot start is an error to report, not a crash.
		const bridge = window.texpileTypst;
		if (typeof bridge?.preparePreview !== 'function') {
			error = m.typst_preview_unavailable();
			return;
		}

		bridge.preparePreview(h, bg, fg, thumb, radius, isDark).then(
			(res) => {
				if (cancelled) return;
				if (res?.ok && res.url) frameUrl = res.url;
				else error = res?.error ?? m.typst_preview_failed();
			},
			(e) => {
				if (!cancelled) error = e instanceof Error ? e.message : String(e);
			}
		);

		return () => {
			cancelled = true;
			if (typeof bridge.releasePreview === 'function') bridge.releasePreview();
		};
	});

	/** what the framed page reports about itself; see the bridge in electron/src/typstPreviewPage.ts */
	type FrameStatus = {
		pages: number;
		/** WebSocket.readyState, or -1 when the page never constructed a socket at all */
		socket: number;
		socketUrl: string | null;
		/** set when the WebSocket constructor threw, which is how a mixed-content block presents */
		socketThrew: string | null;
		closeCode: number | null;
		closeReason: string | null;
		origin: string;
		secureContext: boolean;
		viewer: boolean;
		initialized: boolean;
		zoom: number | null;
	};
	let status = $state<FrameStatus | null>(null);
	/** 复制为源码时，预览页回传的纯文本选区（源码映射失败时兜底用） */
	let copySelectionText = '';
	// 模板里的 `status` 是同名 snippet，脚本里另起别名给画布判断"页面已渲染"
	const pageRendered = $derived(!!status && status.pages > 0);

	// A framed page is a different origin with its own console, so a failure in there is invisible
	// from out here. The bridge reports back instead, and the pane says what is wrong rather than
	// sitting blank.
	$effect(() => {
		// listen where the frame lives: the page posts to ITS parent window, which is the popup's
		// rather than this module's global whenever the pane is in the popped-out preview window
		const win = frameBox?.ownerDocument.defaultView;
		if (!win) return;
		function onMessage(e: MessageEvent) {
			const d = e.data;
			if (!d || typeof d !== 'object' || d.channel !== CHANNEL) return;
			if (d.type === 'zoom' && typeof d.value === 'number') zoom = d.value;
			else if (d.type === 'status' && d.value) {
				status = d.value as FrameStatus;
				if (typeof status.zoom === 'number') zoom = status.zoom;
			} else if (d.type === 'error' && typeof d.value === 'string') error = d.value;
			else if (d.type === 'copy-source-error') {
				cancelCopyCollection();
				toaster.error({ title: typeof d.value === 'string' ? d.value : m.typst_preview_copy_source_failed(), duration: 5000 });
			} else if (d.type === 'copy-source-sent' && d.value && typeof d.value === 'object') {
				copySelectionText = typeof d.value.text === 'string' ? d.value.text : '';
			} else if (d.type === 'copy-request' && d.value && typeof d.value === 'object') {
				// Ctrl+C：预览页已经用 ClipboardItem(promise) 占住剪贴板，这里解析源码后回填
				const id = typeof d.value.id === 'string' ? d.value.id : '';
				copySelectionText = typeof d.value.text === 'string' ? d.value.text : '';
				startCopyCollection(
					async (a, b) => {
						let source: string;
						try {
							source = await copySourceText(a, b);
						} catch {
							source = copySelectionText.trim() ? `$${copySelectionText.trim()}$` : '';
						}
						frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'copy-result', value: { id, text: source } }, '*');
					},
					() => frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'copy-result', value: { id, text: '' } }, '*'),
					6000
				);
			}
		}
		win.addEventListener('message', onMessage);
		return () => win.removeEventListener('message', onMessage);
	});

	// Typst 编译错误：tinymist 只推送成功的渲染，编译失败时预览页会保持旧内容或空白，
	// 用户会以为"没刷新/编译不出来"。这里把 LSP 诊断里的 error 直接提到预览上。
	let compileErrors = $state<{ path: string; line: number; message: string }[]>([]);
	$effect(() => {
		const perFile = new Map<string, { path: string; line: number; message: string }[]>();
		return addTypstDiagnosticsListener((path, diags) => {
			const errors = (diags ?? [])
				.filter((d) => d.severity === 1)
				.map((d) => ({ path, line: (d.range?.start?.line ?? 0) + 1, message: d.message }));
			if (errors.length) perFile.set(path, errors);
			else perFile.delete(path);
			const all: { path: string; line: number; message: string }[] = [];
			for (const list of perFile.values()) all.push(...list);
			compileErrors = all;
		});
	});
	const compileErrorText = $derived.by(() => {
		if (!compileErrors.length) return null;
		const first = compileErrors[0];
		const name = first.path.split(/[\\/]/).pop() ?? first.path;
		const more = compileErrors.length > 1 ? m.typst_preview_compile_error_count({ count: compileErrors.length }) : '';
		return `${m.typst_preview_compile_failed_at({ location: `${name}:${first.line}`, message: first.message })}${more}`;
	});

	// 越界修改横幅：agent 改到圈选范围外时由画布发窗口事件，预览上方常驻提示 + 一键回退。
	// 不走 toast（toast 在不同窗口/布局下可能不可见），组件自己维护状态最可靠。
	let scopeWarning = $state<{ message: string; revert: () => void | Promise<void> } | null>(null);
	$effect(() => {
		function onScopeViolation(event: Event): void {
			const detail = (event as CustomEvent<{ message?: string; revert?: () => void | Promise<void> }>).detail;
			if (!detail?.message) return;
			scopeWarning = { message: detail.message, revert: detail.revert ?? (() => {}) };
		}
		window.addEventListener('typwriter:scope-violation', onScopeViolation);
		return () => window.removeEventListener('typwriter:scope-violation', onScopeViolation);
	});

	/** null once it is rendering; otherwise the reason it is not. */
	const stall = $derived.by(() => {
		if (!frameUrl || error || !status || status.pages > 0) return null;
		if (!status.viewer) return m.typst_preview_stall_no_viewer();
		if (status.socket !== 1) return m.typst_preview_stall_no_socket();
		if (!status.initialized) return m.typst_preview_stall_no_document();
		return null;
	});

	// Everything is connected and still no document: that is what a failed compile looks like from
	// here (tinymist only pushes renders that succeeded), so the blank frame says where the errors
	// went instead of just sitting white.
	const noDocument = $derived(
		!!frameUrl && !error && !!status && status.pages === 0 && status.viewer && status.socket === 1 && !status.initialized
	);

	/** the raw numbers behind `stall`, for the tooltip - enough to tell the faults apart */
	const stallDetail = $derived(
		status
			? [
					`socket=${status.socket}`,
					`url=${status.socketUrl ?? 'none'}`,
					status.socketThrew ? `threw=${status.socketThrew}` : null,
					status.closeCode !== null ? `close=${status.closeCode}${status.closeReason ? ` (${status.closeReason})` : ''}` : null,
					`origin=${status.origin}`,
					`secure=${status.secureContext}`
				]
					.filter(Boolean)
					.join(' ')
			: ''
	);

	$effect(() => {
		const on = pagesInverted();
		void status;
		frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'invert', value: on }, '*');
	});

	/** `dir` is +1 to zoom in, -1 out; the far side steps through tinymist's own zoom ladder. */
	function stepZoom(dir: 1 | -1): void {
		frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'zoom', value: dir }, '*');
	}

	// A follow scroll was just sent: tell the framed viewer to swallow the jump ripple it is
	// about to draw. Follow jumps are ambient - the "here is where you landed" circle belongs to
	// deliberate jumps (the sync button, Show in preview), whose sends do not bump this tick.
	// 500ms comfortably covers the LSP round trip and data-plane push that follow the tick.
	$effect(() => {
		if (followScrollTick.current === 0) return;
		frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'quiet', value: 500 }, '*');
	});

	// A guest's forward-sync is about to make tinymist broadcast a jump aimed at that guest; this
	// pane's direct socket would receive it too, so the bridge swallows jump/cursor frames briefly.
	$effect(() => {
		if (guestJumpFreezeTick.current === 0) return;
		frame?.contentWindow?.postMessage({ channel: CHANNEL, type: 'freeze', value: 1500 }, '*');
	});

	/** LSP 0 基 line/character -> 文本偏移 */
	function copyOffset(text: string, pos: { line: number; character: number }): number {
		let offset = 0;
		for (let line = 0; line < pos.line; line++) {
			const nl = text.indexOf('\n', offset);
			if (nl < 0) return text.length;
			offset = nl + 1;
		}
		return Math.min(text.length, offset + pos.character);
	}

	/** 选区起点是否落在 `$…$` 数学里（数前面未转义的 $，奇数即在数学内） */
	function insideMath(text: string, offset: number): boolean {
		let count = 0;
		for (let i = 0; i < offset; i++) {
			if (text[i] === '$' && text[i - 1] !== '\\') count++;
		}
		return count % 2 === 1;
	}

	async function writeClipboardText(text: string): Promise<boolean> {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			return false;
		}
	}

	/** 两个源码端点夹出的源码片段：公式自动补 `$…$`，粘贴回可视编辑器就会变成公式节点 */
	async function copySourceText(a: JumpCorner, b: JumpCorner): Promise<string> {
		if (a.filepath !== b.filepath) throw new Error(m.typst_preview_copy_cross_file());
		const text = await fileService.readText(a.filepath);
		const start = Math.min(copyOffset(text, a), copyOffset(text, b));
		const end = Math.max(copyOffset(text, a), copyOffset(text, b));
		let clip = text.slice(start, end);
		if (!clip.trim() || clip.length > 2000) clip = copySelectionText.trim();
		if (!clip) throw new Error(m.typst_preview_copy_empty_selection());
		if (insideMath(text, start) && !clip.trim().startsWith('$')) clip = `$${clip}$`;
		return clip;
	}

	async function copySourceRange(a: JumpCorner, b: JumpCorner): Promise<void> {
		try {
			const clip = await copySourceText(a, b);
			if (!(await writeClipboardText(clip))) throw new Error(m.typst_preview_clipboard_unwritable());
			toaster.info({
				title: m.typst_preview_copy_source_copied(),
				description: clip.slice(0, 120),
				duration: 7000
			});
		} catch (e) {
			const fallback = copySelectionText.trim();
			if (fallback && (await writeClipboardText(`$${fallback}$`))) {
				toaster.warning({ title: m.typst_preview_copy_math_fallback(), duration: 7000 });
				return;
			}
			const detail = localizeMainError(e instanceof Error ? e.message : String(e));
			toaster.error({ title: m.typst_preview_copy_source_failed_detail({ error: detail }), duration: 6000 });
		}
	}

	function copySource(): void {
		if (!frame) return;
		copySelectionText = '';
		startCopyCollection(
			(a, b) => void copySourceRange(a, b),
			() => toaster.warning({ title: m.typst_preview_copy_no_source_pos(), duration: 6000 }),
			8000
		);
		frame.contentWindow?.postMessage({ channel: CHANNEL, type: 'copy-source' }, '*');
	}
</script>

<div class="flex h-full w-full flex-col bg-(--pdf-page-area-bg)">
	<!-- in the "..." it would be a line of text among actions: it gives way instead, unless it is a problem -->
	{#snippet status(place: PreviewToolbarPlace = 'bar')}
		{#if place === 'bar'}
			{#if error}
				<span class="text-error-ink truncate text-sm" use:tip={error}>{error}</span>
			{:else if stall && !noDocument}
				<!-- the no-document stall is NOT repeated here: the frame overlay below already says it -->
				<span class="text-warning-ink truncate text-sm" use:tip={`${stall}\n${stallDetail}`}>{stall}</span>
				<span class="text-muted truncate font-mono text-[10px]">{stallDetail}</span>
			{:else}
				<span class="truncate text-sm"
					>{frameUrl
						? m.typst_preview_live()
						: tinymistMissing.current
							? m.typst_preview_not_running()
							: m.typst_preview_connecting()}</span
				>
			{/if}
		{/if}
	{/snippet}
	<!-- zoom is the only viewer control: tinymist's viewer ships no toolbar and its users scroll, so
	     zoom is the one thing with no keyboard-free equivalent -->
	{#snippet zoomGroup()}
		<button onclick={() => stepZoom(-1)} disabled={!frameUrl} use:tip={m.draft_toolbar_zoom_out()} aria-label={m.draft_toolbar_zoom_out()}>
			<ZoomOut size={16} />
		</button>
		<span class="preview-toolbar-readout">{zoom !== null ? `${zoom}%` : '—'}</span>
		<button onclick={() => stepZoom(1)} disabled={!frameUrl} use:tip={m.draft_toolbar_zoom_in()} aria-label={m.draft_toolbar_zoom_in()}>
			<ZoomIn size={16} />
		</button>
	{/snippet}
	<!-- follow-always lives here; its one-shot sibling rides the pane splitter (PreviewPane) -->
	{#snippet follow()}
		<button
			aria-pressed={settings.current.typstPreviewFollow === true}
			onclick={() => updateSettings({ typstPreviewFollow: settings.current.typstPreviewFollow !== true })}
			disabled={!frameUrl}
			use:tip={settings.current.typstPreviewFollow === true ? m.typst_preview_follow_on() : m.typst_preview_follow_off()}
			aria-label={m.typst_preview_follow_aria()}
		>
			<Crosshair size={16} />
		</button>
	{/snippet}
	<!-- the preview never writes a file: Export does, through the same server, so it waits for the preview to be live.
	     The one way out of a Typst preview, so the PDF options set there apply to every PDF -->
	{#snippet exportPdf(place: PreviewToolbarPlace)}
		<button
			class:menu-item={place === 'menu'}
			onclick={() => typstExport.show()}
			disabled={!frameUrl || !typstExport.available}
			use:tip={m.typst_export_toolbar()}
			aria-label={m.typst_export_toolbar()}
		>
			<FileOutput size={16} />
			{#if place === 'menu'}{m.typst_export_toolbar()}{/if}
		</button>
	{/snippet}
	{#snippet invert(place: PreviewToolbarPlace)}
		<InvertColorsItem {place} />
	{/snippet}
	{#snippet vision(place: PreviewToolbarPlace)}
		<ColorVisionMenu {place} />
	{/snippet}
	<!-- no close button: Layout closes it docked, the OS window popped out, the Live button either way -->
	<!-- 刷新编译：杀掉当前 preview task 重起一个（预览硬重启，由 WorkspaceView 转发到 controller） -->
	{#snippet refreshCompile(place: PreviewToolbarPlace)}
		<button
			class:menu-item={place === 'menu'}
			onclick={() => window.dispatchEvent(new CustomEvent('typwriter:restart-preview'))}
			use:tip={m.typst_preview_refresh_compile()}
			aria-label={m.typst_preview_refresh_compile()}
		>
			<RefreshCw size={16} />
			{#if place === 'menu'}{m.typst_preview_refresh_compile()}{/if}
		</button>
	{/snippet}
	<!-- 圈选生成修改建议：画布覆盖层的主开关（AgentCanvas 详见 agentCanvas/），与顶栏入口共享探测状态 -->
	{#snippet agentEditToggle()}
		<span class="flex items-center gap-1">
			<button
				aria-pressed={agentCanvas.armed}
				onclick={() => (agentCanvas.armed = !agentCanvas.armed)}
				disabled={!frameUrl || !pageRendered || !canProposePaperEdit()}
				use:tip={paperProposalTooltip()}
				aria-label={paperProposalActionLabel()}
			>
				<SquareDashedMousePointer size={16} />
			</button>
			<PaperProposalStatusNote />
		</span>
	{/snippet}
	{#snippet copySourceButton(place: PreviewToolbarPlace)}
		<button
			class:menu-item={place === 'menu'}
			onclick={() => copySource()}
			disabled={!frameUrl || !pageRendered}
			use:tip={m.typst_preview_copy_source_tip()}
			aria-label={m.typst_preview_copy_source_menu()}
		>
			<ClipboardCopy size={16} />
			{#if place === 'menu'}{m.typst_preview_copy_source_menu()}{/if}
		</button>
	{/snippet}
	{#snippet popout()}
		<button onclick={() => onPopout?.()} use:tip={m.wsview_popout_preview()} aria-label={m.wsview_popout_preview()}>
			<PictureInPicture2 size={16} />
		</button>
	{/snippet}
	<PreviewToolbar
		leading={controls ?? status}
		leadIsControls={!!controls}
		{asTabStrip}
		groups={[
			...(controls ? [{ id: 'status', pinned: !!error || !!stall, foldsFirst: true, render: status }] : []),
			{ id: 'zoom', render: zoomGroup },
			{ id: 'refresh', render: refreshCompile },
			{ id: 'copySource', render: copySourceButton },
			{ id: 'follow', render: follow },
			{ id: 'agentEdit', render: agentEditToggle },
			{ id: 'invert', inMenu: true, render: invert },
			{ id: 'vision', inMenu: true, render: vision },
			{ id: 'export', inMenu: true, render: exportPdf },
			// 「在独立窗口中打开预览」收进「更多选项」
			...(onPopout ? [{ id: 'popout', inMenu: true, render: popout }] : [])
		]}
	/>

	<div bind:this={frameBox} class="relative min-h-0 flex-1 overflow-hidden">
		{#if frameUrl}
			<!-- sandboxed by origin, not by the sandbox attribute: the page needs scripts and its own
			     wasm, and its CSP (set where it is served) is what actually bounds it -->
			<ColorVisionFilter class="h-full">
				<iframe
					bind:this={frame}
					src={frameUrl}
					title={m.typst_preview_label()}
					class="h-full border-0 transition-[filter] duration-100"
					class:blur-[1.5px]={frozenWidth !== null}
					class:pointer-events-none={frozenWidth !== null}
					style:width={frozenWidth !== null ? `${frozenWidth}px` : '100%'}
					onerror={() => (error = m.typst_preview_frame_failed())}
				></iframe>
			</ColorVisionFilter>
			{#if scopeWarning}
				<div class="pointer-events-auto absolute inset-x-2 top-2 z-30">
					<div
						class="bg-surface-100-900 border-surface-300-700 rounded-container flex items-start gap-2 border px-3 py-2 text-xs shadow-sm"
					>
						<span class="text-error-ink min-w-0 flex-1 leading-relaxed">{scopeWarning.message}</span>
						<button
							type="button"
							class="btn btn-xs preset-filled-primary-500 shrink-0 px-2"
							onclick={async () => {
								await scopeWarning?.revert();
								scopeWarning = null;
							}}>{m.typst_preview_revert_turn()}</button
						>
						<button
							type="button"
							class="btn-icon btn-icon-xs shrink-0"
							aria-label={m.typst_preview_close_scope_warning()}
							onclick={() => (scopeWarning = null)}>×</button
						>
					</div>
				</div>
			{/if}
			{#if compileErrorText}
				<div class="pointer-events-none absolute inset-x-2 bottom-2 z-20">
					<div
						class="bg-surface-100-900 border-surface-300-700 text-error-ink rounded-container max-h-24 overflow-auto border px-3 py-2 text-xs shadow-sm"
					>
						{compileErrorText}
					</div>
				</div>
			{/if}
			{#if agentCanvas.armed}
				<!-- 圈选画布：接管指针（iframe 随之 pointer-events-none，点击都归画布） -->
				<AgentCanvas
					pageReady={pageRendered}
					sameOrigin={sameOriginPreview}
					sendToFrame={(msg) => frame?.contentWindow?.postMessage({ channel: CHANNEL, ...msg }, '*')}
					onDone={() => (agentCanvas.armed = false)}
					onDismiss={() => (agentCanvas.armed = false)}
				/>
			{/if}
			{#if noDocument}
				<!-- a card, not bare text: the surround behind it is mid-grey in both themes, so bare
				     muted text was barely legible on it -->
				<div class="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
					<div
						class="bg-surface-100-900 text-surface-700-200 border-surface-300-700 rounded-container max-w-sm border px-4 py-3 text-center text-sm shadow-sm"
					>
						{m.typst_preview_no_document_hint()}
					</div>
				</div>
			{/if}
		{:else if tinymistMissing.current}
			<!-- not "waiting": with nothing to render it, the first render never comes -->
			<div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
				<p class="text-muted max-w-xs text-sm">{m.typst_preview_needs_tinymist()}</p>
				<button type="button" class="btn btn-sm preset-filled-primary-500" onclick={() => askForProgram('tinymist')}
					>{m.typst_set_up()}</button
				>
			</div>
		{:else if !error}
			<div class="text-muted flex h-full items-center justify-center text-center text-sm">
				{m.typst_preview_waiting()}
			</div>
		{/if}
	</div>
</div>
