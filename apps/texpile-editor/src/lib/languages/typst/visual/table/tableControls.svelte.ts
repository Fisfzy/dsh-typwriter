import { Plugin, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import {
	addColumnAfter,
	addColumnBefore,
	addRowAfter,
	addRowBefore,
	deleteColumn,
	deleteRow,
	findTable,
	isInTable,
	TableMap
} from 'prosemirror-tables';
import { SvelteMap } from 'svelte/reactivity';
import { visualAlignments } from './tableColumns';

export function selectedTable(state: EditorState) {
	return isInTable(state) ? findTable(state.selection.$anchor) : null;
}

export const selectedTables = new SvelteMap<EditorView, ReturnType<typeof selectedTable>>();

export const structureCommands = {
	addRowBefore,
	addRowAfter,
	deleteRow,
	addColumnBefore,
	addColumnAfter,
	deleteColumn
};

export function tableAlignments(state: EditorState): DecorationSet {
	const decos: Decoration[] = [];
	state.doc.descendants((table, pos) => {
		if (table.type.spec.tableRole !== 'table') return true;
		if (!table.attrs.typAlign) return false;
		const map = TableMap.get(table);
		const aligns = visualAlignments(table, map.width);
		if (!aligns) return false;
		for (const offset of new Set(map.map)) {
			const cell = table.nodeAt(offset);
			const align = aligns[map.findCell(offset).left];
			if (cell && align !== 'auto')
				decos.push(Decoration.node(pos + 1 + offset, pos + 1 + offset + cell.nodeSize, { style: `text-align: ${align}` }));
		}
		return false;
	});
	return DecorationSet.create(state.doc, decos);
}

export const tableControls: Plugin<DecorationSet> = new Plugin<DecorationSet>({
	state: {
		init: (_, state) => tableAlignments(state),
		apply: (tr, old, _, state) => (tr.docChanged ? tableAlignments(state) : old)
	},
	props: {
		decorations(state) {
			return tableControls.getState(state);
		}
	},
	view(view) {
		function sync() {
			const current = selectedTable(view.state);
			const prev = selectedTables.get(view);
			if (current?.node !== prev?.node || current?.pos !== prev?.pos) selectedTables.set(view, current);
		}
		sync();
		return {
			update: sync,
			destroy() {
				selectedTables.delete(view);
			}
		};
	}
});
