<script lang="ts">
	// 「AI 助手 › 圈选编辑」：圈选交给谁改（每处一个临时 AGENT，或先审阅 AGENT 的改稿提案再应用），临时 AGENT 用哪个模型。
	// 只在 Typwriter-Orca 宿主里出现（window.texpileSession 带 regionEdit 通道时）。
	import { settings, updateSettings } from '$lib/settings';
	import { m } from '$lib/paraglide/messages';

	type Model = { id: string; name: string; reasoning?: { efforts?: string[]; defaultEffort?: string } };
	type Group = { id: string; name: string; models: Model[] };
	type Selection = { provider: string | null; model: string | null; reasoningEffort: string | null };
	type Catalog = { groups?: Group[]; default?: Selection };
	type Pref = { mode: 'follow' | 'custom'; provider?: string; model?: string | null; reasoningEffort?: string | null };
	type SessionApi = { modelCatalog?: () => Promise<Catalog>; regionEdit?: unknown };

	const ROW = 'border-surface-200-800 flex items-start justify-between gap-6 border-b py-4';

	function session(): SessionApi | undefined {
		return (window as unknown as { texpileSession?: SessionApi }).texpileSession;
	}
	const supported = typeof session()?.regionEdit === 'function';

	function extra(): Record<string, unknown> {
		return settings.current as Record<string, unknown>;
	}
	const target = $derived(extra().regionEditTarget === 'chat' ? 'chat' : 'temp');
	const pref = $derived.by<Pref>(() => {
		const raw = extra().regionEditModel as Pref | undefined;
		return raw && raw.mode === 'custom' && raw.provider ? raw : { mode: 'follow' };
	});

	let catalog = $state<Catalog | null>(null);
	let loadError = $state('');
	async function load(): Promise<void> {
		try {
			catalog = (await session()?.modelCatalog?.()) ?? null;
		} catch (e) {
			loadError = e instanceof Error ? e.message : String(e);
		}
	}
	if (supported) void load();

	const groups = $derived(catalog?.groups ?? []);
	const group = $derived(groups.find((g) => g.id === pref.provider) ?? null);
	const models = $derived((group?.models ?? []).filter((x) => x.id !== 'default'));
	const efforts = $derived(models.find((x) => x.id === pref.model)?.reasoning?.efforts ?? []);

	function nameOf(sel: Selection | Pref | undefined): string {
		const provider = sel?.provider ?? null;
		if (!provider) return '';
		const g = groups.find((x) => x.id === provider);
		const model = sel?.model ? (g?.models.find((x) => x.id === sel.model)?.name ?? sel.model) : m.agent_model_default_name();
		return `${g?.name ?? provider} · ${model}${sel?.reasoningEffort ? ` · ${sel.reasoningEffort}` : ''}`;
	}

	const modelNote = $derived.by(() => {
		if (pref.mode === 'custom') return m.region_prefs_model_custom_note({ model: nameOf(pref) });
		const current = nameOf(catalog?.default);
		return current ? m.region_prefs_model_follow_note({ model: current }) : m.region_prefs_model_follow_generic();
	});

	function setTarget(value: 'temp' | 'chat'): void {
		updateSettings({ regionEditTarget: value } as never);
	}

	function setMode(mode: 'follow' | 'custom'): void {
		if (mode === 'follow') {
			updateSettings({ regionEditModel: { mode: 'follow' } } as never);
			return;
		}
		// 从当前的默认选择起步，用户再按需改
		const d = catalog?.default;
		const provider = pref.provider ?? d?.provider ?? groups[0]?.id;
		if (!provider) return;
		const same = provider === d?.provider;
		updateSettings({
			regionEditModel: {
				mode: 'custom',
				provider,
				model: same ? (d?.model ?? null) : null,
				reasoningEffort: same ? (d?.reasoningEffort ?? null) : null
			}
		} as never);
	}

	function setProvider(provider: string): void {
		updateSettings({ regionEditModel: { mode: 'custom', provider, model: null, reasoningEffort: null } } as never);
	}

	function setModel(model: string): void {
		updateSettings({ regionEditModel: { ...pref, mode: 'custom', model: model || null, reasoningEffort: null } } as never);
	}

	function setEffort(effort: string): void {
		updateSettings({ regionEditModel: { ...pref, mode: 'custom', reasoningEffort: effort || null } } as never);
	}
</script>

{#if supported}
	<div class="border-surface-200-800 border-b py-3">
		<div class="text-sm">{m.region_prefs_title()}</div>
		<div class="text-muted text-xs">{m.region_prefs_desc()}</div>
	</div>

	<div class={ROW}>
		<div class="min-w-0">
			<div class="text-sm">{m.region_prefs_mode_title()}</div>
			<div class="text-muted text-xs">
				{target === 'temp' ? m.region_prefs_mode_temp_desc() : m.region_prefs_mode_proposal_desc()}
			</div>
		</div>
		<div class="flex shrink-0 gap-1">
			<button class="btn btn-xs {target === 'temp' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setTarget('temp')}
				>{m.region_prefs_mode_temp()}</button
			>
			<button class="btn btn-xs {target === 'chat' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setTarget('chat')}
				>{m.region_prefs_mode_proposal()}</button
			>
		</div>
	</div>

	{#if target === 'temp'}
		<div class={ROW}>
			<div class="min-w-0">
				<div class="text-sm">{m.region_prefs_model_title()}</div>
				<div class="text-muted text-xs">{modelNote}</div>
			</div>
			<div class="flex shrink-0 flex-col items-end gap-2">
				<div class="flex gap-1">
					<button
						class="btn btn-xs {pref.mode === 'follow' ? 'preset-filled-primary-500' : 'preset-tonal'}"
						onclick={() => setMode('follow')}>{m.region_prefs_follow()}</button
					>
					<button
						class="btn btn-xs {pref.mode === 'custom' ? 'preset-filled-primary-500' : 'preset-tonal'}"
						onclick={() => setMode('custom')}>{m.region_prefs_custom()}</button
					>
				</div>
				{#if pref.mode === 'custom'}
					{#if groups.length}
						<select
							class="select w-56 text-xs"
							aria-label={m.region_prefs_agent_label()}
							value={pref.provider}
							onchange={(e) => setProvider(e.currentTarget.value)}
						>
							{#each groups as g (g.id)}
								<option value={g.id}>{g.name}</option>
							{/each}
						</select>
						<select
							class="select w-56 text-xs"
							aria-label={m.region_prefs_model_title()}
							value={pref.model ?? ''}
							onchange={(e) => setModel(e.currentTarget.value)}
						>
							<option value="">{m.agent_model_default_name()}</option>
							{#each models as x (x.id)}
								<option value={x.id}>{x.name}</option>
							{/each}
						</select>
						{#if efforts.length}
							<select
								class="select w-56 text-xs"
								aria-label={m.region_prefs_effort_label()}
								value={pref.reasoningEffort ?? ''}
								onchange={(e) => setEffort(e.currentTarget.value)}
							>
								<option value="">{m.region_prefs_effort_default()}</option>
								{#each efforts as x (x)}
									<option value={x}>{x}</option>
								{/each}
							</select>
						{/if}
					{:else}
						<span class="text-muted text-xs">{loadError ? m.region_prefs_load_failed({ error: loadError }) : m.region_prefs_loading()}</span
						>
					{/if}
				{/if}
			</div>
		</div>
		<div class="border-surface-200-800 border-b py-3">
			<p class="text-muted text-xs leading-relaxed">{m.region_prefs_first_run_note()}</p>
		</div>
	{/if}
{/if}
