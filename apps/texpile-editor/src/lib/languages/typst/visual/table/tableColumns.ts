import type { Node } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';
import { TableMap } from 'prosemirror-tables';
import { columnCount } from '../convert/reading/columnCount';
import { namedArg, readTypstCall } from '../core/reading/typstCall';

export const ALIGNMENTS = ['auto', 'left', 'center', 'right', 'start', 'end'] as const;
export type Alignment = (typeof ALIGNMENTS)[number];

export function columnSpecCount(spec: string): number | null {
	if (/^\d+$/.test(spec)) return Number(spec);
	const source = `#table(columns: ${spec})`;
	const call = readTypstCall(source);
	const arg = call && call.args.length === 1 ? namedArg(call, 'columns') : null;
	return arg && arg.value === spec ? columnCount(arg.node, source) : null;
}

export function isSimpleWidth(width: string): boolean {
	return /^(?:auto|\d*\.?\d+(?:fr|pt|mm|cm|in))$/.test(width);
}

function partsOf(spec: string): string[] {
	return spec
		.slice(1, -1)
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
}

export function visualWidths(spec: string, count: number): string[] | null {
	if (!spec || /^\d+$/.test(spec)) return Array<string>(count).fill('auto');
	const parts = partsOf(spec);
	if (!spec.startsWith('(') || !spec.endsWith(')') || !parts.every(isSimpleWidth)) return null;
	return parts.length === count ? parts : Array<string>(count).fill('auto');
}

export function visualAlignments(table: Node, count: number): Alignment[] | null {
	if (table.attrs.typArgs?.some((arg: string) => /^\s*align\s*:/.test(arg))) return null;
	const spec = String(table.attrs.typAlign ?? '').trim();
	const parts = spec.startsWith('(') && spec.endsWith(')') ? partsOf(spec) : Array<string>(count).fill(spec || 'auto');
	if (!parts.every((value) => ALIGNMENTS.includes(value as Alignment))) return null;
	return parts.length === count ? (parts as Alignment[]) : Array<Alignment>(count).fill('auto');
}

export function arraySpec(parts: string[]): string {
	return `(${parts.join(', ')}${parts.length === 1 ? ',' : ''})`;
}

export function setTableColumns(state: EditorState, pos: number, spec: string): Transaction | null {
	return setTableColumnsInTransaction(state.tr, pos, spec);
}

export function setTableColumnsInTransaction(tr: Transaction, pos: number, spec: string): Transaction | null {
	const table = tr.doc.nodeAt(pos);
	if (table?.type.spec.tableRole !== 'table' || columnSpecCount(spec) !== TableMap.get(table).width) return null;
	tr.setNodeMarkup(pos, undefined, { ...table.attrs, colspec: spec });
	table.descendants((cell, offset) => {
		if (cell.type.spec.tableRole === 'row') return true;
		if (cell.attrs.colwidth) tr.setNodeMarkup(pos + 1 + offset, undefined, { ...cell.attrs, colwidth: null });
		return false;
	});
	return tr;
}

export function setTableAlignment(state: EditorState, pos: number, alignment: string): Transaction | null {
	const table = state.doc.nodeAt(pos);
	if (table?.type.spec.tableRole !== 'table') return null;
	return state.tr.setNodeMarkup(pos, undefined, { ...table.attrs, typAlign: alignment || null });
}
