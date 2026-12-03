<script lang="ts">
	// The typst visual toolbar's table inserter: same drag-a-grid gesture as the LaTeX
	// ToolbarTable, but it builds typSchema nodes. Numbered wraps the table in a table_wrapper
	// (#figure with caption), which is the only thing typst numbers.
	import { tip } from '$lib/components/tooltip.svelte';
	import { Popover, Portal, Switch } from '@skeletonlabs/skeleton-svelte';
	import { Table as TableIcon } from '@lucide/svelte';
	import { editorViewStore } from '$lib/stores/editorStore';
	import { typSchema } from '../schema';
	import { typTableNode } from '../typstTableNodes';
	import { MAX_TABLE_SIZE as MAX, MAX_TABLE_INPUT_SIZE, moveTableSize, validTableDimension } from '../table/tableSize';
	import { m } from '$lib/paraglide/messages';

	let open = $state(false);
	let grid: HTMLDivElement;
	let rows = $state<number | undefined>(2);
	let cols = $state<number | undefined>(2);
	let focusRow = $state(2);
	let focusCol = $state(2);
	let numbered = $state(true);
	let header = $state(true);

	const cells = $derived(
		Array.from({ length: MAX * MAX }, (_, i) => ({
			row: Math.floor(i / MAX) + 1,
			col: (i % MAX) + 1
		}))
	);

	function preventFocusLoss(e: MouseEvent) {
		e.preventDefault(); // keep the caret in the ProseMirror view
	}

	function focusSize(row: number, col: number) {
		grid?.querySelector<HTMLButtonElement>(`[data-size="${row}-${col}"]`)?.focus();
	}

	function openChanged(next: boolean) {
		open = next;
		if (next)
			requestAnimationFrame(() => {
				if (open) focusSize(focusRow, focusCol);
			});
	}

	function moveFocus(event: KeyboardEvent, row: number, col: number) {
		const next = moveTableSize(row, col, event.key);
		if (!next) return;
		event.preventDefault();
		focusSize(...next);
	}

	function insert(r: number | undefined, c: number | undefined) {
		const view = editorViewStore.current;
		if (!view?.editable || !validTableDimension(r) || !validTableDimension(c)) return;
		open = false;
		view.dispatch(view.state.tr.replaceSelectionWith(typTableNode(typSchema, r, c, numbered, header)).scrollIntoView());
		view.focus();
	}
</script>

<Popover
	{open}
	onOpenChange={(e) => openChanged(e.open)}
	positioning={{ placement: 'bottom-start', offset: { mainAxis: 0 } }}
	autoFocus={false}
>
	<Popover.Trigger>
		{#snippet element(attrs)}
			<button
				{...attrs}
				class={`toolbarButton flex items-center p-1 ${open ? 'preset-tonal-primary' : 'hover:preset-tonal'}`}
				aria-label={m.tbar_insert_table_aria()}
				use:tip={m.tbar_insert_table_aria()}
				onmousedown={preventFocusLoss}
			>
				<TableIcon class="h-5 w-5" />
			</button>
		{/snippet}
	</Popover.Trigger>

	<Portal>
		<Popover.Positioner class="z-floating-ui">
			<Popover.Content class="card bg-surface-50-950 border-surface-300-700 border p-3 shadow-lg">
				<div>
					<p class="mb-2 text-center text-sm">{rows ?? '–'} × {cols ?? '–'}</p>
					<div class="mb-3 grid grid-cols-10 gap-1" role="group" aria-label={m.tbar_insert_table_aria()} bind:this={grid}>
						{#each cells as cell (`${cell.row}-${cell.col}`)}
							<button
								type="button"
								class="rounded-base h-6 w-6"
								class:bg-surface-200-800={!(cell.row <= (rows ?? 0) && cell.col <= (cols ?? 0))}
								class:bg-blue={cell.row <= (rows ?? 0) && cell.col <= (cols ?? 0)}
								data-size={`${cell.row}-${cell.col}`}
								tabindex={cell.row === focusRow && cell.col === focusCol ? 0 : -1}
								onmouseenter={() => {
									rows = cell.row;
									cols = cell.col;
								}}
								onfocus={() => {
									focusRow = rows = cell.row;
									focusCol = cols = cell.col;
								}}
								onkeydown={(e) => moveFocus(e, cell.row, cell.col)}
								onclick={() => insert(cell.row, cell.col)}
								aria-label={m.tbar_insert_table_size_aria({ rows: cell.row, cols: cell.col })}
							></button>
						{/each}
					</div>

					<form
						class="mb-3 flex items-end gap-2"
						onsubmit={(e) => {
							e.preventDefault();
							insert(rows, cols);
						}}
					>
						<label class="text-xs">
							{m.typst_table_rows()}
							<input class="input block w-14 px-1.5 py-0.5" type="number" min="1" max={MAX_TABLE_INPUT_SIZE} bind:value={rows} required />
						</label>
						<label class="text-xs">
							{m.typst_table_columns()}
							<input class="input block w-14 px-1.5 py-0.5" type="number" min="1" max={MAX_TABLE_INPUT_SIZE} bind:value={cols} required />
						</label>
						<button
							type="submit"
							class="btn preset-filled-primary-500 text-xs"
							disabled={!validTableDimension(rows) || !validTableDimension(cols)}
						>
							{m.tbar_insert_table_aria()}
						</button>
					</form>

					<div class="space-y-1.5">
						<Switch
							name="numbered-table"
							checked={numbered}
							onCheckedChange={(e) => (numbered = e.checked)}
							class="flex cursor-pointer items-center justify-between gap-6 text-sm"
						>
							<Switch.Label>{m.tbar_numbered_table()}</Switch.Label>
							<Switch.Control class="preset-filled-surface-200-800 data-[state=checked]:preset-filled-primary-500">
								<Switch.Thumb />
							</Switch.Control>
							<Switch.HiddenInput />
						</Switch>
						<Switch
							name="table-header"
							checked={header}
							onCheckedChange={(e) => (header = e.checked)}
							class="flex cursor-pointer items-center justify-between gap-6 text-sm"
						>
							<Switch.Label>{m.tbar_header_row()}</Switch.Label>
							<Switch.Control class="preset-filled-surface-200-800 data-[state=checked]:preset-filled-primary-500">
								<Switch.Thumb />
							</Switch.Control>
							<Switch.HiddenInput />
						</Switch>
					</div>
				</div>
			</Popover.Content>
		</Popover.Positioner>
	</Portal>
</Popover>

<style lang="postcss">
	@reference "../../../../../app.css";

	.toolbarButton {
		@apply rounded-base transition-all ease-in-out;
	}
</style>
