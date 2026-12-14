<script lang="ts">
	// 「AI 助手 › 圈选编辑」：圈选交给谁改（每处一个临时 AGENT，或 AGENT 面板当前的对话），临时 AGENT 用哪个模型。
	// 只在 Typwriter-Orca 宿主里出现（window.texpileSession 带 regionEdit 通道时）。
	import { settings, updateSettings } from '$lib/settings';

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
		const model = sel?.model ? (g?.models.find((x) => x.id === sel.model)?.name ?? sel.model) : '默认模型';
		return `${g?.name ?? provider} · ${model}${sel?.reasoningEffort ? ` · ${sel.reasoningEffort}` : ''}`;
	}

	const modelNote = $derived.by(() => {
		if (pref.mode === 'custom') return `圈选固定用 ${nameOf(pref)}；AGENT 面板里的对话不受影响。`;
		const current = nameOf(catalog?.default);
		return current ? `跟随 AGENT 面板当前的选择：${current}。` : '跟随 AGENT 面板当前选择的 Agent 与模型。';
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
			regionEditModel: { mode: 'custom', provider, model: same ? (d?.model ?? null) : null, reasoningEffort: same ? (d?.reasoningEffort ?? null) : null }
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
		<div class="text-sm">圈选编辑</div>
		<div class="text-muted text-xs">
			预览框选或可视化划选交给 AGENT 修改时使用。临时 AGENT 每处圈选单独启动一个，在论文文件夹对应的 Orca 工作区里运行；你在右下角确认保留或回退后就关闭，不会留在对话里。
		</div>
	</div>

	<div class={ROW}>
		<div class="min-w-0">
			<div class="text-sm">执行方式</div>
			<div class="text-muted text-xs">
				{target === 'temp' ? '每处圈选一个临时 AGENT，AGENT 面板里正在进行的对话不受影响。' : '圈选发到 AGENT 面板当前打开的对话里。'}
			</div>
		</div>
		<div class="flex shrink-0 gap-1">
			<button class="btn btn-xs {target === 'temp' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setTarget('temp')}
				>临时 AGENT</button
			>
			<button class="btn btn-xs {target === 'chat' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setTarget('chat')}
				>当前对话</button
			>
		</div>
	</div>

	{#if target === 'temp'}
		<div class={ROW}>
			<div class="min-w-0">
				<div class="text-sm">圈选用的模型</div>
				<div class="text-muted text-xs">{modelNote}</div>
			</div>
			<div class="flex shrink-0 flex-col items-end gap-2">
				<div class="flex gap-1">
					<button class="btn btn-xs {pref.mode === 'follow' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setMode('follow')}
						>跟随默认</button
					>
					<button class="btn btn-xs {pref.mode === 'custom' ? 'preset-filled-primary-500' : 'preset-tonal'}" onclick={() => setMode('custom')}
						>指定</button
					>
				</div>
				{#if pref.mode === 'custom'}
					{#if groups.length}
						<select class="select w-56 text-xs" aria-label="圈选用的 Agent" value={pref.provider} onchange={(e) => setProvider(e.currentTarget.value)}>
							{#each groups as g (g.id)}
								<option value={g.id}>{g.name}</option>
							{/each}
						</select>
						<select class="select w-56 text-xs" aria-label="圈选用的模型" value={pref.model ?? ''} onchange={(e) => setModel(e.currentTarget.value)}>
							<option value="">默认模型</option>
							{#each models as x (x.id)}
								<option value={x.id}>{x.name}</option>
							{/each}
						</select>
						{#if efforts.length}
							<select
								class="select w-56 text-xs"
								aria-label="圈选用的推理强度"
								value={pref.reasoningEffort ?? ''}
								onchange={(e) => setEffort(e.currentTarget.value)}
							>
								<option value="">默认强度</option>
								{#each efforts as x (x)}
									<option value={x}>{x}</option>
								{/each}
							</select>
						{/if}
					{:else}
						<span class="text-muted text-xs">{loadError ? `读取模型列表失败：${loadError}` : '正在读取模型列表…'}</span>
					{/if}
				{/if}
			</div>
		</div>
		<div class="border-surface-200-800 border-b py-3">
			<p class="text-muted text-xs leading-relaxed">
				某个 AGENT 第一次以这种方式运行时，可能会在 Orca 终端里要你确认一次（例如 Claude Code 的「跳过权限确认」警告）；右下角会提示，点「在 Orca 中打开」处理即可。
			</p>
		</div>
	{/if}
{/if}
