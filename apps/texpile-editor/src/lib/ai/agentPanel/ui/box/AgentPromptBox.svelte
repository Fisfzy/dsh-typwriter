<script lang="ts">
	// Where the reader writes to the agent. The open file, or the lines selected in it, goes with each message unless
	// taken off, and so do images pasted, dropped or picked from the +; the agent's own settings (its permission mode,
	// its model) sit beside the + as it offers them
	import { ArrowUp, ArrowUpRight, ChevronDown, Square } from '@lucide/svelte';
	import type { MenuTriggerProps } from '@skeletonlabs/skeleton-svelte';
	import MenuDropdown from '$lib/menus/MenuDropdown.svelte';
	import AgentFilePill from '../AgentFilePill.svelte';
	import AgentImagePill from '../AgentImagePill.svelte';
	import { configOptionButton, configOptionMenu } from './configOptionMenu';
	import { ModelMenuState } from './modelMenuState.svelte';
	import { SlashMenu } from './slashMenu.svelte';
	import AgentCommandMenu from './AgentCommandMenu.svelte';
	import AgentAddMenu from './AgentAddMenu.svelte';
	import AgentContextUsage from './AgentContextUsage.svelte';
	import { COMPACT_CHAT_MESSAGE } from './contextUsageMeter';
	import { runsCommand } from '../../slashMatch';
	import { attachedKey } from '../../attach/attached';
	import { EditorSelection } from '../../attach/editorSelection.svelte';
	import { ImageAttachments } from '../../attach/imageAttachments.svelte';
	import { droppedPaths } from '../../attach/dropPaths';
	import { consumeAgentPrompt } from '../../pendingPrompt.svelte';
	import { permissionState, permLabel, permissionOptions, loadPermission, selectPermission } from '../../permissionState.svelte';
	import PermissionConfirm from './PermissionConfirm.svelte';
	import PanelExpandToggle from './PanelExpandToggle.svelte';
	import { presetPrompts } from '../../presetPrompts';
	import { tip } from '$lib/components/tooltip.svelte';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';
	import { agentSession } from '../../agentSession.svelte';
	import { inOrca } from '../../orcaAgent';
	import type { NativeSessionApi } from '../../sessionModel';
	import type { AgentCommand, Attached, ConfigOption, ContextUsage, PastedImage } from '../../agentPanel.types';

	type Props = {
		agent: string;
		working: boolean;
		file: string | null;
		config: ConfigOption[];
		/** the agent's slash commands, offered when the text starts with / */
		commands: AgentCommand[];
		/** the agent takes the selected lines' text; without it only the file goes */
		takesSelection: boolean;
		/** the agent takes images, so a pasted, dropped or picked one goes with the message */
		takesImages: boolean;
		usage: ContextUsage | null;
		loading?: boolean;
		onSend: (text: string, attached: Attached[], images: PastedImage[]) => void;
		onStop: () => void;
		onConfig: (id: string, value: string) => void;
	};
	const props: Props = $props();
	let text = $state('');
	let input = $state<HTMLTextAreaElement>();
	// 外部入口（文件菜单的导出 Word 等）注入的预填指令：落到输入框让用户改完自己发
	$effect(() => {
		const injected = consumeAgentPrompt();
		if (injected) text = injected;
	});
	const images = new ImageAttachments(() => props.takesImages);
	const slash = new SlashMenu(
		() => text,
		() => props.commands
	);
	const menuId = $props.id();
	const selected = new EditorSelection();
	$effect(() => selected.watch());
	// what the x took off, which stays off until the file or the selected lines change
	let detached = $state<string | null>(null);
	const attached = $derived.by((): Attached | null => {
		// a command goes alone: the agent runs one only when its text comes by itself
		if (!props.file || runsCommand(text, props.commands)) return null;
		const lines = props.takesSelection && selected.current?.path === props.file ? selected.current.lines : null;
		const a = { path: props.file, lines };
		return attachedKey(a) === detached ? null : a;
	});
	// files and folders dragged in from the tree (or another window); they ride the message as links
	let extras = $state<Attached[]>([]);
	const allAttached = $derived(attached ? [attached, ...extras] : extras);

	const empty = $derived(!text.trim() && !images.list.length && !extras.length);

	function send(): void {
		if (props.working || props.loading || empty) return;
		props.onSend(text, allAttached, images.list);
		text = '';
		images.clear();
		extras = [];
	}

	// text on the clipboard beside an image still pastes for an agent that takes no images
	function onPaste(e: ClipboardEvent): void {
		if (images.add(e.clipboardData?.files)) e.preventDefault();
	}

	// a file let go anywhere on the box stays in it: left to the window, it would replace the app with the file.
	// Tree drags carry paths (a file AND a folder both count); OS drags carry Files, which stay images.
	function onDrop(e: DragEvent): void {
		const paths = droppedPaths(e);
		if (paths) {
			e.preventDefault();
			e.stopPropagation();
			const seen = new Set(allAttached.map(attachedKey));
			for (const path of paths) {
				const a: Attached = { path, lines: null };
				if (!seen.has(attachedKey(a))) extras = [...extras, a];
			}
			return;
		}
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		e.stopPropagation();
		images.add(e.dataTransfer.files);
	}

	function takeCommand(command: AgentCommand): void {
		text = slash.completion(command);
	}

	// 模型 / 思考强度目录与切换逻辑在 ModelMenuState（按实际运行 agent 判断原生 DSH / DSH ACP fallback / 非 DSH ACP）
	const nativeSession = $derived((window as unknown as { texpileSession?: NativeSessionApi }).texpileSession);
	const modelMenu = new ModelMenuState({
		nativeSession: () => nativeSession,
		currentChat: () => agentSession.chats.find((chat) => chat.id === agentSession.chat),
		sessionId: () => agentSession.chat,
		config: () => props.config,
		agent: () => agentSession.agent,
		native: () => agentSession.isNative,
		// Orca: another agent on a live conversation continues in a new one, which the panel then opens
		openChat: (id) => agentSession.openChat(id)
	});
	$effect(() => {
		modelMenu.watch();
	});
	// Orca's agent-switch pill hands the switch to the panel first; it marks the event handled when it takes it
	$effect(() => modelMenu.listenExternalSelect());

	const switchingLabels = $derived(
		Object.entries(agentSession.configSwitching).map(([id, value]) => {
			const option = props.config.find((o) => o.id === id);
			const choice = option?.choices.find((c) => c.value === value)?.name ?? value;
			return m.agent_box_switching_to({ name: option?.name ?? id, choice });
		})
	);

	// ---- 权限预设（仅可查看 / 工作区内修改 / 完全权限，仅 DSH 会话显示；ACP 模式切换走 configOptions）----
	// Orca 里代理的权限归 Orca 管：输入框下不给权限下拉，也不去读 DSH 的权限
	const orca = inOrca();
	const currentPermLabel = $derived(permLabel(permissionState.current.preset));
	const permGroups = $derived.by(() => [{ label: m.agent_box_permission_label(), options: permissionOptions() }]);
	const permMenuOn = $derived(!orca && permissionState.current.available && (agentSession.isNative || agentSession.agent === 'dsh'));
	const permError = $derived(orca ? '' : permissionState.current.error);
	$effect(() => {
		if (!orca) loadPermission();
	});

	// while the / menu is open the arrows, Enter, Tab and Escape are its; Enter only completes, a second one sends
	function slashKey(e: KeyboardEvent): boolean {
		if (!slash.open || e.isComposing) return false;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') slash.move(e.key === 'ArrowDown' ? 1 : -1);
		else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
			if (!slash.picked) return false;
			takeCommand(slash.picked);
		} else if (e.key === 'Escape') {
			e.stopPropagation();
			slash.dismiss();
		} else return false;
		e.preventDefault();
		return true;
	}

	function onKeydown(e: KeyboardEvent): void {
		images.refused = false;
		if (slashKey(e)) return;
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			send();
		}
	}
</script>

{#snippet settingTrigger(
	attrs: Parameters<NonNullable<MenuTriggerProps['element']>>[0],
	label: string,
	hint: string,
	name?: string,
	busy = false,
	disabled = false
)}
	<button
		{...attrs}
		{disabled}
		aria-busy={busy || undefined}
		class="text-muted hover:bg-surface-200-800 rounded-base flex h-6 shrink-0 items-center gap-0.5 px-1.5 text-xs whitespace-nowrap transition-colors"
		aria-label={name}
		use:tip={hint}
	>
		<span class="max-w-28 truncate">{label}</span>
		<ChevronDown class="size-3 shrink-0" />
	</button>
{/snippet}

<div class="@container px-3 pb-3">
	{#if !text.trim() && !slash.open}
		<!-- 预设快捷指令：空输入才出现，点一下填入，仍可编辑再发送 -->
		<div class="mb-2 grid grid-cols-2 gap-1.5 @min-[34rem]:grid-cols-4">
			{#each presetPrompts() as p (p.id)}
				<button
					type="button"
					class="border-surface-200-800 bg-surface-50-950 hover:border-primary-wash hover:bg-primary-tonal flex min-w-0 items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-start text-xs transition-colors"
					onclick={() => {
						text = p.prompt;
						input?.focus();
					}}
				>
					<span>{p.label}</span>
					<ArrowUpRight class="text-muted size-3 shrink-0" />
				</button>
			{/each}
		</div>
	{/if}
	<!-- Skeleton's textarea on the frame, so it reads as the app's other text boxes and lights up while one types in it.
	     What goes with the message above the text, the + and the agent's settings under it, as chat boxes lay it out -->
	<div
		class="textarea bg-surface-100-900 relative rounded-xl p-2.5 [--field-size:var(--text-sm)]"
		role="group"
		ondragover={(e) =>
			(e.dataTransfer?.types.includes('Files') || e.dataTransfer?.types.includes('application/x-texpile-paths')) && e.preventDefault()}
		ondrop={onDrop}
	>
		{#if slash.open}
			<AgentCommandMenu id={menuId} commands={slash.matches} picked={slash.picked} onPick={takeCommand} />
		{/if}
		{#if attached || images.list.length || extras.length}
			<div class="border-surface-200-800 mb-1.5 flex flex-wrap items-center gap-1 border-b pb-1.5">
				{#if attached}<AgentFilePill {attached} onDetach={() => (detached = attachedKey(attached))} />{/if}
				{#each extras as a, i (a.path)}
					<AgentFilePill attached={a} onDetach={() => (extras = extras.filter((_, j) => j !== i))} />
				{/each}
				{#each images.list as image, i (i)}
					<AgentImagePill {image} onDetach={() => images.remove(i)} />
				{/each}
			</div>
		{/if}
		<textarea
			class="block field-sizing-content max-h-32 min-h-12 w-full resize-none bg-transparent px-0.5 text-sm leading-5 outline-none placeholder:text-[var(--field-placeholder)]"
			rows="2"
			placeholder={m.agent_panel_placeholder({ agent: props.agent })}
			aria-label={m.agent_panel_placeholder({ agent: props.agent })}
			aria-autocomplete="list"
			aria-controls={slash.open ? menuId : undefined}
			aria-activedescendant={slash.open && slash.picked ? `${menuId}-${slash.picked.name}` : undefined}
			bind:value={text}
			bind:this={input}
			disabled={props.loading}
			onkeydown={onKeydown}
			onpaste={(e) => void onPaste(e)}
			onfocus={() => selected.read()}></textarea>
		{#if props.loading}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug" role="status">{m.agent_hist_restoring()}</p>
		{/if}
		{#if modelMenu.loading}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug" role="status">{m.agent_box_models_loading()}</p>
		{/if}
		{#if modelMenu.switching}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug" role="status">{m.agent_box_model_switching()}</p>
		{/if}
		{#if switchingLabels.length}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug" role="status">{switchingLabels.join('; ')}</p>
		{/if}
		{#if modelMenu.chatRunsOn}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug">{modelMenu.chatRunsOn}</p>
		{/if}
		{#if !modelMenu.acpModelOwns && !modelMenu.showModelMenu}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug">
				{modelMenu.capability.kind === 'unknown' ? m.agent_box_model_capability_checking() : m.agent_box_model_capability_none()}
			</p>
		{:else if modelMenu.showModelMenu && modelMenu.modelData && !modelMenu.loading && !modelMenu.modelError && !modelMenu.modelGroups.length}
			<p class="text-muted px-1 pt-1 text-[11px] leading-snug">{m.agent_box_models_empty()}</p>
		{/if}
		{#if modelMenu.modelError}
			<p class="text-error-ink px-1 pt-1 text-[11px] leading-snug" role="alert">
				{localizeMainError(modelMenu.modelError)}
				{#if modelMenu.catalogFailed}
					<button type="button" class="btn btn-xs preset-tonal ml-1" onclick={() => modelMenu.reload()}>{m.agent_panel_try_again()}</button>
				{/if}
			</p>
		{/if}
		{#if permError}
			<p class="text-error-ink px-1 pt-1 text-[11px] leading-snug" role="alert">{localizeMainError(permError)}</p>
		{/if}
		<div class="border-surface-200-800 mt-1.5 flex items-end gap-1.5 border-t pt-1.5">
			<div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
				<AgentAddMenu
					agent={props.agent}
					takesImages={props.takesImages}
					canAttachFile={!!props.file && !attached && !runsCommand(text, props.commands)}
					onImages={(files) => images.add(files)}
					onAttachFile={() => (detached = null)}
				/>
				{#if modelMenu.showModelMenu && modelMenu.modelGroups.length}
					<!-- 空白会话可以选启动模型；启动后保持原模型，其他会话使用新默认值 -->
					<MenuDropdown
						groups={modelMenu.modelGroups}
						placement="bottom-start"
						onSelect={(v) => {
							const [provider, ...rest] = String(v).split('::');
							void modelMenu.applyModel({ provider, model: rest.join('::') });
						}}
					>
						{#snippet trigger(attrs)}
							{@render settingTrigger(
								attrs,
								modelMenu.currentModelLabel,
								m.agent_box_switch_model_tip(),
								undefined,
								modelMenu.switching,
								props.loading
							)}
						{/snippet}
					</MenuDropdown>
				{/if}
				{#if modelMenu.showEffortMenu && modelMenu.currentEfforts.length}
					<MenuDropdown
						groups={modelMenu.effortGroups}
						placement="bottom-start"
						onSelect={(value) => void modelMenu.applyModel({ reasoningEffort: value || null })}
					>
						{#snippet trigger(attrs)}
							{@render settingTrigger(
								attrs,
								modelMenu.currentEffortLabel,
								m.agent_box_effort_tip(),
								undefined,
								modelMenu.switching,
								props.loading
							)}
						{/snippet}
					</MenuDropdown>
				{/if}
				{#if permMenuOn}
					<MenuDropdown groups={permGroups} placement="bottom-start" onSelect={(v) => selectPermission(String(v))}>
						{#snippet trigger(attrs)}
							{@render settingTrigger(attrs, currentPermLabel, m.agent_box_permission_label())}
						{/snippet}
					</MenuDropdown>
				{/if}
				<PanelExpandToggle />
				{#each props.config as option (option.id)}
					<MenuDropdown groups={configOptionMenu(option)} placement="bottom-start" onSelect={(v) => void props.onConfig(option.id, v)}>
						{#snippet trigger(attrs)}
							{@render settingTrigger(
								attrs,
								configOptionButton(option),
								option.description ?? option.name,
								option.name,
								!!agentSession.configSwitching[option.id],
								props.loading
							)}
						{/snippet}
					</MenuDropdown>
				{/each}
			</div>
			{#if props.usage}
				<AgentContextUsage
					usage={props.usage}
					commands={props.commands}
					working={props.working}
					agent={props.agent}
					onCompact={() => props.onSend(COMPACT_CHAT_MESSAGE, [], [])}
				/>
			{/if}
			{#if props.working}
				<button
					class="btn-icon preset-tonal size-7 shrink-0 rounded-lg p-0"
					use:tip={m.agent_panel_stop()}
					aria-label={m.agent_panel_stop()}
					onclick={props.onStop}
				>
					<Square class="size-2.5 fill-current" />
				</button>
			{:else}
				<button
					class="btn-icon preset-filled-primary-500 size-7 shrink-0 rounded-lg p-0"
					disabled={empty || props.loading}
					use:tip={m.agent_panel_send()}
					aria-label={m.agent_panel_send()}
					onclick={send}
				>
					<ArrowUp class="size-3.5" />
				</button>
			{/if}
		</div>
	</div>
	{#if images.refused}<p class="text-muted mt-1 px-1 text-xs">{m.agent_panel_no_images({ agent: props.agent })}</p>{/if}
	<PermissionConfirm />
</div>
