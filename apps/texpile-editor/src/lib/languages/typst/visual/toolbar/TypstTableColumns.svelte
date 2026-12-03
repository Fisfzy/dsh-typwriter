<script lang="ts">
	import type { Node } from 'prosemirror-model';
	import type { EditorView } from 'prosemirror-view';
	import { TableMap } from 'prosemirror-tables';
	import { m } from '$lib/paraglide/messages';
	import {
		ALIGNMENTS,
		arraySpec,
		isSimpleWidth,
		setTableAlignment,
		setTableColumns,
		visualAlignments,
		visualWidths
	} from '../table/tableColumns';
	import { tableColumnSpec } from '../typstDocumentPlugins';

	let { node, view, getPos }: { node: Node; view: EditorView; getPos: () => number | null } = $props();
	const count = $derived(TableMap.get(node).width);
	const spec = $derived(tableColumnSpec(node));
	const widths = $derived(visualWidths(spec, count));
	const alignments = $derived(visualAlignments(node, count));
	const labels = {
		auto: m.typst_table_auto(),
		left: m.tablewrap_align_left(),
		center: m.tablewrap_align_center(),
		right: m.tablewrap_align_right(),
		start: m.typst_table_align_start(),
		end: m.typst_table_align_end()
	};

	function changeSpec(event: Event & { currentTarget: HTMLInputElement }) {
		const input = event.currentTarget;
		const pos = getPos();
		const tr = pos != null && setTableColumns(view.state, pos, input.value.trim());
		if (!tr) input.value = spec;
		else view.dispatch(tr);
	}

	function changeWidth(index: number, event: Event & { currentTarget: HTMLInputElement }) {
		const input = event.currentTarget;
		const pos = getPos();
		if (!widths || pos == null) return;
		const value = input.value.trim();
		if (!isSimpleWidth(value)) {
			input.value = widths[index];
			return;
		}
		const tr = setTableColumns(view.state, pos, arraySpec(widths.map((width, col) => (col === index ? value : width))));
		if (tr) view.dispatch(tr);
	}

	function changeAlignment(index: number, value: string) {
		const pos = getPos();
		if (!alignments || pos == null) return;
		const tr = setTableAlignment(view.state, pos, arraySpec(alignments.map((align, col) => (col === index ? value : align))));
		if (tr) view.dispatch(tr);
	}
</script>

<div class="scan-list max-h-[50vh] space-y-1.5 overflow-auto">
	<div class="text-muted text-xs font-semibold">{m.tablewrap_columns_heading()}</div>
	{#if widths || alignments}
		{#each { length: count } as _, i (i)}
			<div class="flex items-center gap-2">
				<span class="w-5 text-xs">{i + 1}</span>
				{#if widths}
					<input
						class="input w-20 px-1.5 py-0.5 text-xs"
						value={widths[i]}
						aria-label={m.tablewrap_column_width_aria({ index: i + 1 })}
						onchange={(e) => changeWidth(i, e)}
					/>
				{/if}
				{#if alignments}
					<select
						class="select w-24 px-1.5 py-0.5 text-xs"
						value={alignments[i]}
						aria-label={m.typst_table_column_alignment({ index: i + 1 })}
						onchange={(e) => changeAlignment(i, e.currentTarget.value)}
					>
						{#each ALIGNMENTS as align (align)}
							<option value={align}>{labels[align]}</option>
						{/each}
					</select>
				{/if}
			</div>
		{/each}
	{/if}
	{#if !widths}
		<label class="block text-xs">
			{m.tablewrap_column_spec()}
			<input class="input w-full px-1.5 py-0.5" value={spec} onchange={changeSpec} />
		</label>
		<div class="text-faint text-xs">{m.tablewrap_column_spec_hint()}</div>
	{/if}
	{#if !alignments}
		<div class="text-faint text-xs">{m.typst_table_alignment_source_hint()}</div>
	{/if}
</div>
