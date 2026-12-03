<script lang="ts">
	import { editorViewStore } from '$lib/stores/editorStore';
	import { m } from '$lib/paraglide/messages';
	import { activeTextSetting, setTextSetting, type TextSetting } from './formatting';

	const fonts = ['SimSun', 'Microsoft YaHei', 'SimHei', 'KaiTi', 'FangSong', 'Times New Roman', 'Arial', 'Calibri', 'Cambria'];
	const fontLabels: Record<string, string> = {
		SimSun: '宋体 / SimSun',
		'Microsoft YaHei': '微软雅黑 / Microsoft YaHei',
		SimHei: '黑体 / SimHei',
		KaiTi: '楷体 / KaiTi',
		FangSong: '仿宋 / FangSong'
	};
	const font = $derived(editorViewStore.current ? activeTextSetting(editorViewStore.current.state, 'font') : '');
	const size = $derived(editorViewStore.current ? activeTextSetting(editorViewStore.current.state, 'size') : '');
	const numericSize = $derived(/^\d+(\.\d+)?$/.test(size) ? size : '');

	function apply(setting: TextSetting, value: string) {
		const view = editorViewStore.current;
		if (!view) return;
		setTextSetting(setting, value)(view.state, view.dispatch);
		view.focus();
	}
</script>

<div class="flex shrink-0 items-center gap-1">
	<select
		class="border-surface-300-700 bg-surface-50-950 h-7 w-36 rounded border px-1 text-sm"
		aria-label={m.typ_toolbar_font()}
		value={font}
		onchange={(event) => apply('font', event.currentTarget.value)}
	>
		<option value="" disabled>{m.typ_toolbar_font()}</option>
		{#if font && !fonts.includes(font)}<option value={font}>{font}</option>{/if}
		{#each fonts as name (name)}<option value={name}>{fontLabels[name] ?? name}</option>{/each}
	</select>
	<input
		type="number"
		class="border-surface-300-700 bg-surface-50-950 h-7 w-16 rounded border px-1 text-sm"
		aria-label={m.typ_toolbar_size()}
		placeholder={m.typ_toolbar_size()}
		min="1"
		max="200"
		step="0.5"
		value={numericSize}
		onchange={(event) => {
			if (event.currentTarget.validity.valid && event.currentTarget.value) apply('size', event.currentTarget.value);
		}}
		onkeydown={(event) => {
			event.stopPropagation();
			if (event.key === 'Enter') {
				event.preventDefault();
				if (event.currentTarget.validity.valid && event.currentTarget.value) apply('size', event.currentTarget.value);
			} else if (event.key === 'Escape') editorViewStore.current?.focus();
		}}
	/>
</div>
