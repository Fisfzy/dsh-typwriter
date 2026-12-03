<script lang="ts">
	import { Popover, Portal } from '@skeletonlabs/skeleton-svelte';
	import { SlidersHorizontal } from '@lucide/svelte';
	import { tip } from '$lib/components/tooltip.svelte';
	import { m } from '$lib/paraglide/messages';
	import { editorViewStore } from '$lib/stores/editorStore';
	import { inEditorPane } from '$lib/editor/visual/editorPanePositioning';
	import { selectedTable, selectedTables, structureCommands } from '../table/tableControls.svelte';
	import TypstTableColumns from './TypstTableColumns.svelte';

	const view = $derived(editorViewStore.current);
	const table = $derived(view && selectedTables.get(view));
	let open = $state(false);

	const actions = [
		{ label: m.ctxmenu_add_row_before, command: structureCommands.addRowBefore },
		{ label: m.ctxmenu_add_row_after, command: structureCommands.addRowAfter },
		{ label: m.ctxmenu_delete_row, command: structureCommands.deleteRow },
		{ label: m.ctxmenu_add_column_before, command: structureCommands.addColumnBefore },
		{ label: m.ctxmenu_add_column_after, command: structureCommands.addColumnAfter },
		{ label: m.ctxmenu_delete_column, command: structureCommands.deleteColumn }
	];

	$effect(() => {
		if (!table) open = false;
	});

	function run(command: (typeof actions)[number]['command']) {
		if (!view?.editable || !selectedTable(view.state)) return;
		open = false;
		command(view.state, view.dispatch);
		view.focus();
	}
</script>

{#if view?.editable && table}
	<Popover {open} onOpenChange={(e) => (open = e.open)} positioning={inEditorPane({ placement: 'bottom-end' })}>
		<Popover.Trigger>
			{#snippet element(attrs)}
				<button
					{...attrs}
					type="button"
					class="rounded-base hover:preset-tonal flex shrink-0 items-center gap-1 p-1 text-xs"
					use:tip={m.typst_table_controls()}
				>
					<SlidersHorizontal class="h-4 w-4" />
					<span>{m.typst_table_controls()}</span>
				</button>
			{/snippet}
		</Popover.Trigger>
		<Portal>
			<Popover.Positioner class="z-floating-ui">
				<Popover.Content class="card bg-surface-50-950 border-surface-300-700 min-w-[220px] border p-3 shadow-lg">
					<div class="grid grid-cols-2 gap-1">
						{#each actions as action (action.label)}
							<button class="btn preset-tonal text-xs" type="button" onclick={() => run(action.command)}>
								{action.label()}
							</button>
						{/each}
					</div>
					<hr class="border-surface-200-800 my-2" />
					<TypstTableColumns node={table.node} {view} getPos={() => (view && selectedTable(view.state)?.pos) ?? null} />
				</Popover.Content>
			</Popover.Positioner>
		</Portal>
	</Popover>
{/if}
