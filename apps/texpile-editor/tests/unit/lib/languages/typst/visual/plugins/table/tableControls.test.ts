import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { CellSelection, TableMap } from 'prosemirror-tables';
import { parseTypstFile, serializeTypstFile } from '$lib/languages/typst/visual/roundtrip';
import {
	arraySpec,
	setTableAlignment,
	setTableColumns,
	visualAlignments,
	visualWidths
} from '$lib/languages/typst/visual/table/tableColumns';
import { selectedTable, structureCommands, tableAlignments } from '$lib/languages/typst/visual/table/tableControls.svelte';
import { moveTableSize, validTableDimension } from '$lib/languages/typst/visual/table/tableSize';
import { tableColumnSpec } from '$lib/languages/typst/visual/plugins/table/save/tableSerializer';
import { typTableNode } from '$lib/languages/typst/visual/typstTableNodes';

const basic = '#table(columns: (1fr, 1fr, 1fr), [A], [B], [C])';

describe('Typst visual table controls', () => {
	it.each([false, true])('edits widths and alignment for captioned=%s', (captioned) => {
		const parsed = parseTypstFile((captioned ? `#figure(${basic.slice(1)}, caption: [Title]) <tab:a>` : basic) + '\n');
		let state = EditorState.create({ doc: parsed.doc });
		let pos = -1;
		state.doc.descendants((node, offset) => {
			if (node.type.spec.tableRole === 'table') pos = offset;
		});
		expect(visualWidths(tableColumnSpec(state.doc.nodeAt(pos)!), 3)).toEqual(['1fr', '1fr', '1fr']);
		state = state.apply(setTableColumns(state, pos, '(2fr, 1fr, 1fr)')!);
		state = state.apply(setTableAlignment(state, pos, '(right, auto, center)')!);
		const table = state.doc.nodeAt(pos)!;
		expect(visualAlignments(table, 3)).toEqual(['right', 'auto', 'center']);
		expect(
			tableAlignments(state)
				.find()
				.map((d) => d.from)
		).toEqual([0, 2].map((i) => pos + 1 + TableMap.get(table).map[i]));
		const out = serializeTypstFile(parsed, state.doc);
		expect(out).toContain('columns: (2fr, 1fr, 1fr)');
		expect(out).toContain('align: (right, auto, center)');
		if (captioned) expect(out).toContain('<tab:a>');
	});

	it('preserves complex specifications and lets the raw control replace them at the same grid width', () => {
		const raw = '(calc.min(2cm, 3cm), 1fr)';
		const parsed = parseTypstFile(`#table(columns: ${raw}, [A], [B])\n`);
		const state = EditorState.create({ doc: parsed.doc });
		expect(tableColumnSpec(state.doc.firstChild!)).toBe(raw);
		expect(visualWidths(raw, 2)).toBeNull();
		expect(setTableColumns(state, 0, '3')).toBeNull();
		expect(setTableColumns(state, 0, '(auto, 1fr)')).not.toBeNull();
		expect(arraySpec(['auto'])).toBe('(auto,)');
	});

	it('enables structure actions only inside a table, and adds/removes rows and columns', () => {
		const parsed = parseTypstFile('Before.\n\n#table(columns: 2, [A], [B], [C], [D])\n');
		let state = EditorState.create({ doc: parsed.doc });
		expect(selectedTable(state)).toBeNull();
		const pos = state.doc.firstChild!.nodeSize;
		state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos + 4)));
		expect(selectedTable(state)?.pos).toBe(pos);
		const run = (command: typeof structureCommands.addRowAfter) => {
			expect(command(state, (tr) => (state = state.apply(tr)))).toBe(true);
		};
		run(structureCommands.addRowAfter);
		run(structureCommands.addColumnAfter);
		expect(TableMap.get(selectedTable(state)!.node)).toMatchObject({ width: 3, height: 3 });
		run(structureCommands.deleteRow);
		run(structureCommands.deleteColumn);
		expect(TableMap.get(selectedTable(state)!.node)).toMatchObject({ width: 2, height: 2 });
	});

	it.each([
		['addColumnBefore', 0, '(1fr, 2fr, 1fr)'],
		['addColumnAfter', 1, '(2fr, 1fr, 1fr)']
	] as const)('keeps the authored ratios after %s and deleting the inserted column', (command, inserted, expanded) => {
		const parsed = parseTypstFile('#figure(table(columns: (2fr, 1fr), [A], [B], [C], [D]), caption: [Title])\n');
		let state = EditorState.create({ doc: parsed.doc });
		let pos = -1;
		state.doc.descendants((node, offset) => {
			if (node.type.spec.tableRole === 'table') pos = offset;
		});
		const table = state.doc.nodeAt(pos)!;
		const sizing = state.tr;
		TableMap.get(table).map.forEach((offset, i) => {
			const cell = table.nodeAt(offset)!;
			sizing.setNodeMarkup(pos + 1 + offset, undefined, { ...cell.attrs, colwidth: [i % 2 === 0 ? 200 : 100] });
		});
		state = state.apply(sizing);
		const select = (col: number) => {
			const offset = TableMap.get(state.doc.nodeAt(pos)!).map[col];
			state = state.apply(state.tr.setSelection(CellSelection.create(state.doc, pos + 1 + offset)));
		};
		const dispatch = (tr: typeof state.tr) => (state = state.apply(tr));
		select(0);
		expect(structureCommands[command](state, dispatch)).toBe(true);
		expect(serializeTypstFile(parsed, state.doc)).toContain(`columns: ${expanded}`);
		select(inserted);
		expect(structureCommands.deleteColumn(state, dispatch)).toBe(true);
		const restored = serializeTypstFile(parsed, state.doc);
		expect(restored).toContain('columns: (2fr, 1fr)');
		expect(restored).toContain('[A], [B]');
		expect(restored).toContain('[C], [D]');
	});

	it('drops the selected tracks without reweighting auto, fixed or fractional survivors', () => {
		const parsed = parseTypstFile('#table(columns: (auto, 3fr, 1fr, 2cm, 4fr), [A], [B], [C], [D], [E])\n');
		let state = EditorState.create({ doc: parsed.doc });
		const cells = TableMap.get(state.doc.firstChild!).map;
		state = state.apply(state.tr.setSelection(CellSelection.create(state.doc, 1 + cells[1], 1 + cells[2])));
		expect(structureCommands.deleteColumn(state, (tr) => (state = state.apply(tr)))).toBe(true);
		expect(serializeTypstFile(parsed, state.doc)).toContain('columns: (auto, 2cm, 4fr)');
	});

	it('navigates the size grid and accepts a larger custom size', () => {
		expect(moveTableSize(2, 2, 'ArrowRight')).toEqual([2, 3]);
		expect(moveTableSize(2, 3, 'ArrowDown')).toEqual([3, 3]);
		expect(moveTableSize(10, 3, 'ArrowDown')).toEqual([10, 3]);
		expect(moveTableSize(3, 3, 'Tab')).toBeNull();
		for (const invalid of [undefined, 0, 1.5, 101]) expect(validTableDimension(invalid)).toBe(false);
		const parsed = parseTypstFile(basic);
		const rows = 11;
		const cols = 4;
		expect(validTableDimension(rows) && validTableDimension(cols)).toBe(true);
		expect(TableMap.get(typTableNode(parsed.doc.type.schema, rows, cols))).toMatchObject({ width: cols, height: rows });
	});
});
