<script lang="ts">
	import { onMount } from 'svelte';
	import { settings, updateSettings } from '$lib/settings';
	import { m } from '$lib/paraglide/messages';

	type Model = { provider: string; id: string; name: string };
	type ModelInfo = { ok?: boolean; models?: Model[]; current?: { provider: string | null; model: string | null } };
	let models = $state<Model[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);

	function load(): void {
		const api = (
			window as unknown as { texpileAgent?: { modelInfo?: (purpose?: 'selectionEdit') => Promise<ModelInfo & { error?: string }> } }
		).texpileAgent;
		if (!api?.modelInfo) {
			loading = false;
			error = m.prefs_ai_model_failed({ agent: 'DSH', error: m.prefs_ai_model_catalog_unsupported() });
			return;
		}
		loading = true;
		error = null;
		void api
			.modelInfo('selectionEdit')
			.then((result) => {
				if (!result || result.ok === false) throw new Error(result?.error || 'model catalog unavailable');
				models = result.models ?? [];
			})
			.catch((cause: unknown) => {
				error = m.prefs_ai_model_failed({ agent: 'DSH', error: cause instanceof Error ? cause.message : String(cause) });
			})
			.finally(() => (loading = false));
	}
	onMount(load);

	const selected = $derived(
		settings.current.selectionEditModel
			? `${settings.current.selectionEditModel.provider}::${settings.current.selectionEditModel.model}`
			: ''
	);

	function pick(value: string): void {
		if (!value) {
			updateSettings({ selectionEditModel: null });
			return;
		}
		const split = value.indexOf('::');
		if (split < 1 || split + 2 >= value.length) return;
		updateSettings({ selectionEditModel: { provider: value.slice(0, split), model: value.slice(split + 2) } });
	}
</script>

<div class="min-w-0">
	<div class="text-sm font-medium">{m.prefs_ai_selection_model_label()}</div>
	<p class="text-muted mt-1 text-xs leading-relaxed">{m.prefs_ai_selection_model_hint()}</p>
	{#if error}
		<p class="text-warning-ink mt-1 text-xs">{error}</p>
		<button type="button" class="btn btn-xs preset-tonal mt-1 text-xs" onclick={load}>{m.agent_panel_try_again()}</button>
	{/if}
</div>
<select
	class="select w-auto min-w-44 shrink-0 text-sm"
	aria-label={m.prefs_ai_selection_model_label()}
	value={selected}
	disabled={loading || models.length === 0}
	onchange={(e) => pick(e.currentTarget.value)}
>
	<option value="">{m.prefs_ai_selection_model_follow()}</option>
	{#each models as model (`${model.provider}::${model.id}`)}
		<option value={`${model.provider}::${model.id}`}>{model.provider} · {model.name || model.id}</option>
	{/each}
</select>
