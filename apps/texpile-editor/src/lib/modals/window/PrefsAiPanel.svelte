<script lang="ts">
	// The AI category: the MCP server an assistant connects to, the agent Refine runs, and the Agent tab's.
	import { Switch } from '@skeletonlabs/skeleton-svelte';
	import { settings, updateSettings, updateSettingsSettled, setMcpEnabled } from '$lib/settings';
	import { agentName, isPresetAgent, PRESET_AGENTS, type RefineAgent } from '$lib/ai/selectionRefiner';
	import { lookUpRefineAgents, refineAgentsTicked, refineInstalled } from '$lib/ai/refineAgents.svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import McpSetupModal from './McpSetupModal.svelte';
	import CheckChoiceList from './CheckChoiceList.svelte';
	import AgentModelChoice from './AgentModelChoice.svelte';
	import SelectionEditModelChoice from './SelectionEditModelChoice.svelte';
	import AgentAssetPicker from './AgentAssetPicker.svelte';
	import McpManager from './McpManager.svelte';
	import RegionEditPrefs from './RegionEditPrefs.svelte';
	import AgentPanelPrefs from '$lib/ai/agentPanel/ui/AgentPanelPrefs.svelte';
	import DshPresetStatusNote from '$lib/ai/agentPanel/ui/DshPresetStatusNote.svelte';
	import { agentSession } from '$lib/ai/agentPanel/agentSession.svelte';
	import { inOrca } from '$lib/ai/agentPanel/orcaAgent';
	import { setAiOff } from '$lib/ai/aiSwitch';
	import PrefsRow from './rows/PrefsRow.svelte';
	import { rowShown } from './search/prefsRows';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	const ROW = 'border-surface-200-800 flex items-start justify-between gap-6 border-b py-4 last:border-b-0';

	type McpStatus = { running: boolean; port: number | null; error: string | null };
	let mcp = $state<McpStatus | null>(null);
	let mcpToggleError = $state('');
	let workspacePickError = $state('');
	/** the instructions modal, stacked above Preferences */
	let setupOpen = $state(false);

	function nativeMcp() {
		return (
			window as unknown as {
				texpileNative?: { mcpStatus?: () => Promise<McpStatus>; mcpSetEnabled?: (v: boolean) => Promise<McpStatus> };
			}
		).texpileNative;
	}
	async function refreshMcp() {
		try {
			mcp = (await nativeMcp()?.mcpStatus?.()) ?? null;
		} catch (e) {
			mcp = { running: false, port: null, error: e instanceof Error ? e.message : String(e) };
		}
	}
	// the port only exists once main has actually bound, so read it back after the flip
	async function onMcpToggle(v: boolean) {
		mcpToggleError = '';
		try {
			await setMcpEnabled(v);
		} catch (e) {
			mcpToggleError = e instanceof Error ? e.message : String(e);
			return;
		}
		await refreshMcp();
	}
	// read on every showing: another window may have toggled it, or the port may have been taken since
	void refreshMcp();
	lookUpRefineAgents(true);

	// texpileAgent.run('dsh') 在两个宿主都走 review-only 提案通道（返回论文改稿提案），
	// 不作为桌面经典 Refine（选区改写为建议）的 CLI 选项。
	const isDshHost = !!(globalThis as { texpileSession?: unknown }).texpileSession;
	// Orca runs the agents, their MCP servers and their plugins itself: what that makes no sense of is off here
	const orca = inOrca();
	const AGENTS: { value: RefineAgent | ''; label: string }[] = [
		...(isDshHost ? [{ value: 'dsh' as const, label: agentName('dsh') }] : []),
		{ value: 'claude', label: m.prefs_ai_agent_claude() },
		{ value: 'codex', label: m.prefs_ai_agent_codex() },
		{ value: 'agy', label: m.prefs_ai_agent_agy() },
		{ value: 'custom', label: m.prefs_ai_agent_custom() },
		// Refine off: nothing in the right-click menu or on the selection toolbar
		{ value: '', label: m.prefs_ai_agent_none() }
	];
	const installed = $derived(refineInstalled.found);
	const ticked = $derived(refineAgentsTicked());
	const agentChoices = $derived(
		AGENTS.map((a) => {
			// 'dsh' 只有宿主在 agent:detect 中明确报告 dsh: true 才可作为 Refine CLI（Electron 桌面未提供该 preset）
			const found = a.value === 'dsh' ? installed?.dsh === true : a.value && isPresetAgent(a.value) ? installed?.[a.value] : undefined;
			if (found === undefined) return a;
			// not found: not to be ticked, though one ticked before it went can still be unticked
			const aside = found ? m.prefs_ai_agent_installed() : m.prefs_ai_agent_not_found();
			return { ...a, aside, warn: !found, disabled: !found && !ticked.includes(a.value as RefineAgent) };
		})
	);
	// a model row for each ticked preset that is here, a way out for each that is not
	const tickedPresets = $derived(PRESET_AGENTS.filter((a) => ticked.includes(a) && (a !== 'dsh' || isDshHost)));

	async function onAiOff(off: boolean) {
		await setAiOff(off);
		await refreshMcp();
	}

	// ===== 论文助手预设：人格文本 + 从本机 DSH 读技能 / 插件 =====
	const PERSONA_MAX = 4000;
	function extra(): Record<string, unknown> {
		return settings.current as Record<string, unknown>;
	}
	const personaLen = $derived(String(extra().agentPersona ?? '').length);
	// 历史值可能是逗号分隔字符串（旧版纯文本框），统一当成数组用
	function asList(v: unknown): string[] {
		return Array.isArray(v)
			? (v as string[])
			: typeof v === 'string' && v.trim()
				? v
						.split(',')
						.map((s) => s.trim())
						.filter(Boolean)
				: [];
	}
	const presetSkills = $derived(asList(extra().agentPresetSkills));
	const presetPlugins = $derived(asList(extra().agentPresetPlugins));

	function agentApi() {
		return (
			window as unknown as {
				texpileAgent?: {
					listSkills?: () => Promise<{ ok?: boolean; skills?: { name: string; description?: string }[]; error?: string }>;
					listPlugins?: () => Promise<{ ok?: boolean; plugins?: { name: string; version?: string; enabled?: boolean }[]; error?: string }>;
				};
			}
		).texpileAgent;
	}
	async function loadSkills() {
		const fn = agentApi()?.listSkills;
		if (!fn) throw new Error(m.prefs_ai_preset_skills_unsupported());
		const r = await fn().catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
		if (r.ok === false || !Array.isArray(r.skills)) throw new Error(localizeMainError(r.error, m.prefs_ai_preset_skills_failed()));
		return r.skills.map((s) => ({ name: s.name, description: s.description ?? '' }));
	}
	async function loadPlugins() {
		const fn = agentApi()?.listPlugins;
		if (!fn) throw new Error(m.prefs_ai_preset_plugins_unsupported());
		const r = await fn().catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
		if (r.ok === false || !Array.isArray(r.plugins)) throw new Error(localizeMainError(r.error, m.prefs_ai_preset_plugins_failed()));
		return r.plugins.map((p) => ({
			name: p.name,
			description: (p.version ?? '').length > 48 ? `${(p.version ?? '').slice(0, 48)}…` : (p.version ?? ''),
			aside: p.enabled ? m.prefs_ai_perm_badge_enabled() : m.prefs_ai_perm_badge_disabled(),
			warn: !p.enabled
		}));
	}
	function toggleAsset(key: 'agentPresetSkills' | 'agentPresetPlugins', current: string[], name: string, on: boolean) {
		updateSettings({ [key]: on ? [...current, name] : current.filter((s) => s !== name) } as never);
	}

	function pick(value: string): void {
		updateSettings({ refineAgents: value ? [value as RefineAgent] : [] });
	}
</script>

<!-- under its own box, as wide as the rows; what the command does is its hover, the example its placeholder -->
{#snippet customCommand(value: string)}
	{#if value === 'custom' && ticked.includes('custom')}
		<div class="px-1.5 pt-0.5 pb-1.5">
			<input
				class="input w-full font-mono text-xs"
				spellcheck="false"
				aria-label={m.prefs_ai_agent_command()}
				placeholder={m.prefs_ai_agent_command_placeholder()}
				use:tip={m.prefs_ai_agent_command_note()}
				value={settings.current.aiAgentCommand}
				onchange={(e) => updateSettings({ aiAgentCommand: e.currentTarget.value.trim() })}
			/>
		</div>
	{/if}
{/snippet}

{#snippet toggle(checked: boolean, onChange: (v: boolean) => void)}
	<Switch {checked} onCheckedChange={(d) => onChange(d.checked)}>
		<Switch.Control><Switch.Thumb /></Switch.Control>
		<Switch.HiddenInput />
	</Switch>
{/snippet}

<!-- ===== 论文助手（DSH / Orca）的运行预设 ===== -->
<div class="border-surface-200-800 border-b py-3">
	<div class="text-sm">{m.prefs_ai_preset_title()}</div>
	<div class="text-muted text-xs">{orca ? m.prefs_ai_preset_desc_orca() : m.prefs_ai_preset_desc()}</div>
	{#if agentSession.dshPresets}
		<div class="mt-1.5 px-0 py-1">
			<div class="text-muted px-3 text-[11px]">{m.prefs_ai_preset_forwarded_label()}</div>
			<DshPresetStatusNote presets={agentSession.dshPresets} />
		</div>
	{/if}
</div>

<!-- 人格：自由文本的自定义指令，容量指示在右上 -->
<div class="border-surface-200-800 border-b py-3">
	<div class="flex items-start justify-between gap-6">
		<div class="min-w-0">
			<div class="text-sm">{m.prefs_ai_persona_label()}</div>
			<div class="text-muted text-xs">{m.prefs_ai_persona_desc()}</div>
		</div>
		<span class="text-muted shrink-0 pt-0.5 text-xs">{personaLen} / {PERSONA_MAX}</span>
	</div>
	<textarea
		class="textarea mt-2 w-full resize-y text-xs"
		rows="4"
		spellcheck="false"
		maxlength={PERSONA_MAX}
		placeholder={m.prefs_ai_persona_placeholder()}
		value={String(extra().agentPersona ?? '')}
		onchange={(e) => updateSettings({ agentPersona: e.currentTarget.value } as never)}></textarea>
</div>

<AgentAssetPicker
	label={m.prefs_ai_preset_skills_label()}
	note={orca ? m.prefs_ai_preset_skills_note_orca() : m.prefs_ai_preset_skills_note()}
	searchPlaceholder={m.prefs_ai_preset_skills_search()}
	emptyText={orca ? m.prefs_ai_preset_skills_empty_orca() : m.prefs_ai_preset_skills_empty()}
	load={loadSkills}
	selected={presetSkills}
	ontoggle={(name, on) => toggleAsset('agentPresetSkills', presetSkills, name, on)}
/>
{#if !orca}
	<!-- no 继承宿主插件 (agentInheritHostPlugins) switch and no plugin picker inside Orca: it keeps the agents'
	     profiles and plugins itself -->
	<AgentAssetPicker
		label={m.prefs_ai_preset_plugins_label()}
		note={m.prefs_ai_preset_plugins_note()}
		searchPlaceholder={m.prefs_ai_preset_plugins_search()}
		emptyText={m.prefs_ai_preset_plugins_empty()}
		load={loadPlugins}
		selected={presetPlugins}
		ontoggle={(name, on) => toggleAsset('agentPresetPlugins', presetPlugins, name, on)}
	/>
{/if}

<!-- ===== 圈选编辑：每处圈选一个临时 AGENT（Typwriter-Orca），及它用的模型 ===== -->
<RegionEditPrefs />

<!-- ===== MCP 服务器（AGENT 对话的外接工具，如 Zotero 文献库） ===== -->
<McpManager />

<!-- ===== 代理工作区策略 ===== -->
<div class="border-surface-200-800 flex flex-col gap-2 border-b py-4">
	<div class="flex items-start justify-between gap-6">
		<div class="min-w-0">
			<div class="text-sm">{m.prefs_ai_ws_title()}</div>
			<div class="text-muted text-xs">
				{orca ? m.prefs_ai_ws_desc_orca() : m.prefs_ai_ws_desc()}
			</div>
		</div>
		<div class="flex shrink-0 flex-col items-end gap-2">
			<div class="flex gap-1">
				<button
					class="btn btn-xs {((settings.current as Record<string, unknown>).agentWorkspaceMode ?? 'paper') === 'paper'
						? 'preset-filled-primary-500'
						: 'preset-tonal'}"
					onclick={() => void updateSettingsSettled({ agentWorkspaceMode: 'paper' } as never)}>{m.prefs_ai_ws_paper()}</button
				>
				<button
					class="btn btn-xs {(settings.current as Record<string, unknown>).agentWorkspaceMode === 'custom'
						? 'preset-filled-primary-500'
						: 'preset-tonal'}"
					onclick={() => void updateSettingsSettled({ agentWorkspaceMode: 'custom' } as never)}>{m.prefs_ai_ws_custom()}</button
				>
			</div>
			{#if (settings.current as Record<string, unknown>).agentWorkspaceMode === 'custom'}
				<div class="flex items-center gap-1">
					<input
						class="input w-60 font-mono text-xs"
						spellcheck="false"
						aria-label={m.prefs_ai_ws_custom_path_label()}
						placeholder="/path/to/paper-workspace"
						value={(settings.current as Record<string, unknown>).agentWorkspacePath ?? ''}
						onchange={(e) => void updateSettingsSettled({ agentWorkspacePath: e.currentTarget.value.trim() } as never)}
					/>
					<button
						type="button"
						class="btn btn-xs preset-tonal shrink-0 text-xs"
						onclick={async () => {
							try {
								const pick = (window as unknown as { texpileNative?: { pickFolder?: (t?: string) => Promise<string | null> } })
									.texpileNative?.pickFolder;
								if (!pick) return;
								const dir = await pick(m.prefs_ai_ws_pick_title());
								if (dir) await updateSettingsSettled({ agentWorkspaceMode: 'custom', agentWorkspacePath: dir } as never);
							} catch (e) {
								workspacePickError = e instanceof Error ? e.message : String(e);
							}
						}}>{m.prefs_ai_ws_choose()}</button
					>
				</div>
			{/if}
		</div>
	</div>
	{#if workspacePickError}
		<p class="text-error-ink text-xs">{workspacePickError}</p>
	{/if}
</div>

{#if !orca}
	<!-- ===== 是否继承宿主插件 ===== -->
	<div class="border-surface-200-800 flex items-start justify-between gap-6 border-b py-4">
		<div class="min-w-0">
			<div class="text-sm">{m.prefs_ai_plugin_inherit_title()}</div>
			<div class="text-muted text-xs">
				{m.prefs_ai_plugin_inherit_desc()}
			</div>
		</div>
		{@render toggle((settings.current as Record<string, unknown>).agentInheritHostPlugins !== false, (v) =>
			updateSettings({ agentInheritHostPlugins: v } as never)
		)}
	</div>
{/if}
<PrefsRow id="ai-off">
	{@render toggle(settings.current.aiOff === true, (v) => void onAiOff(v))}
</PrefsRow>

<!-- what the switch turns off stays in sight, as it was picked, for when it is turned back on -->
<div class:opacity-50={settings.current.aiOff} inert={settings.current.aiOff}>
	{#if rowShown('mcp')}
		<!-- persisted through the main process, not updateSettings: flipping this also has to start or stop the
		     loopback server, and main owns it -->
		<PrefsRow id="mcp">
			{@render toggle(settings.current.mcpEnabled === true, (v) => void onMcpToggle(v))}
		</PrefsRow>
		{#if mcpToggleError}
			<p class="text-error-ink border-surface-200-800 border-b px-1 py-2 text-xs" role="alert">{mcpToggleError}</p>
		{/if}
		{#if settings.current.mcpEnabled === true && mcp}
			<div class="border-surface-200-800 flex items-center justify-between gap-3 border-b py-3">
				{#if mcp.running && mcp.port}
					<span class="text-muted text-xs">{m.prefs_mcp_status({ addr: `127.0.0.1:${mcp.port}` })}</span>
					<!-- the command lives in its own modal: it is long, and read once -->
					<button class="btn btn-xs preset-tonal shrink-0 text-xs" onclick={() => (setupOpen = true)}>{m.prefs_mcp_show()}</button>
				{:else}
					<span class="text-error-ink text-xs">{m.prefs_mcp_error({ error: mcp.error ?? '' })}</span>
				{/if}
			</div>
		{/if}
	{/if}

	{#if rowShown('ai-agent')}
		<PrefsRow id="ai-agent">
			<CheckChoiceList
				one
				choices={agentChoices}
				values={ticked.length ? ticked : settings.current.refineAgents ? [''] : []}
				label={m.prefs_ai_agent()}
				ontoggle={pick}
				below={customCommand}
			/>
		</PrefsRow>
		{#each tickedPresets as agent (agent)}
			{#if installed?.[agent]}
				<div class={ROW}>
					<AgentModelChoice {agent} />
				</div>
			{:else if installed}
				<!-- "Not found" beside the name says nothing about the way out, and the folder list is in another category -->
				<div class="border-surface-200-800 border-b py-3">
					<p class="text-muted text-xs leading-relaxed">{m.prefs_ai_agent_elsewhere({ agent: agentName(agent) })}</p>
				</div>
			{/if}
		{/each}
		<div class={ROW}>
			<SelectionEditModelChoice />
		</div>
	{/if}

	{#if rowShown('agent-panel')}
		<AgentPanelPrefs />
	{/if}
</div>

<McpSetupModal bind:open={setupOpen} port={mcp?.port ?? null} />
