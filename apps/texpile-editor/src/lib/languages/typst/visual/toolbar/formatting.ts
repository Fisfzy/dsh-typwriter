import type { Mark } from 'prosemirror-model';
import type { Command, EditorState } from 'prosemirror-state';
import { wrapIn } from 'prosemirror-commands';
import { namedArg, positionalArgs, readTypstCall, rewrittenCall } from '../core/reading/typstCall';
import { typstLengthCss } from '../extensions/css/typstLengthCss';
import { horizontalAlignment, withHorizontal } from '../extensions/layout/layoutDrawing';

export type TextSetting = 'font' | 'size';
export type Alignment = 'left' | 'center' | 'right';

function textCall(mark: Mark) {
	return mark.type.name === 'typ_text' ? readTypstCall(`#text(${String(mark.attrs.args)})`) : null;
}

function settingArg(mark: Mark, setting: TextSetting) {
	const call = textCall(mark);
	if (!call) return null;
	const named = namedArg(call, setting);
	if (named) return { call, arg: named, positional: -1 };
	if (setting === 'size') {
		const index = positionalArgs(call).findIndex((arg) => typstLengthCss(arg.node, call.source) !== null);
		if (index >= 0) return { call, arg: positionalArgs(call)[index], positional: index };
	}
	return null;
}

function settingValue(marks: readonly Mark[], setting: TextSetting): string {
	let value = '';
	for (const mark of marks) {
		const found = settingArg(mark, setting);
		if (!found) continue;
		if (setting === 'font' && found.arg.kind === 'Str') {
			try {
				value = JSON.parse(found.arg.value);
			} catch {
				value = '';
			}
		} else if (setting === 'size') value = found.arg.value.replace(/pt$/, '');
	}
	return value;
}

/** Empty means inherited or mixed, not an assumed document default. */
export function activeTextSetting(state: EditorState, setting: TextSetting): string {
	if (state.selection.empty) return settingValue(state.storedMarks ?? state.selection.$from.marks(), setting);
	let value: string | undefined;
	state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
		if (!node.isText) return;
		const next = settingValue(node.marks, setting);
		value = value === undefined ? next : value === next ? value : '';
	});
	return value ?? '';
}

function changeMarks(change: (marks: readonly Mark[], state: EditorState) => readonly Mark[]): Command {
	return (state, dispatch) => {
		const { from, to, empty, $from } = state.selection;
		if (empty) {
			if (!$from.parent.inlineContent || !$from.parent.type.allowsMarkType(state.schema.marks.typ_text)) return false;
			dispatch?.(state.tr.setStoredMarks(change(state.storedMarks ?? $from.marks(), state)));
			return true;
		}
		const tr = state.tr;
		state.doc.nodesBetween(from, to, (node, pos, parent) => {
			if (!node.isInline || !parent?.type.allowsMarkType(state.schema.marks.typ_text)) return;
			const next = change(node.marks, state);
			const start = Math.max(from, pos),
				end = Math.min(to, pos + node.nodeSize);
			for (const mark of node.marks) if (!mark.isInSet(next)) tr.removeMark(start, end, mark);
			for (const mark of next) if (!mark.isInSet(node.marks)) tr.addMark(start, end, mark);
		});
		if (!tr.docChanged) return false;
		dispatch?.(tr);
		return true;
	};
}

export function setTextSetting(setting: TextSetting, value: string): Command {
	// The UI offers points, never unvalidated source code. Font names are quoted as Typst strings.
	if (setting === 'size' && (!/^\d+(\.\d+)?$/.test(value) || +value < 1 || +value > 200)) return () => false;
	if (setting === 'font' && (!value.trim() || value.length > 100 || [...value].some((char) => char.charCodeAt(0) < 32))) return () => false;
	const source = setting === 'font' ? JSON.stringify(value) : `${value}pt`;
	return changeMarks((marks, state) => {
		let found = false;
		const next = marks.map((mark) => {
			const existing = settingArg(mark, setting);
			if (!existing) return mark;
			found = true;
			const updated = rewrittenCall(
				existing.call,
				existing.positional < 0 ? { named: { [setting]: source } } : { positional: { [existing.positional]: source } }
			);
			const call = readTypstCall(updated)!;
			return mark.type.create({ ...mark.attrs, args: updated.slice(call.open! + 1, call.close!) });
		});
		if (!found) next.push(state.schema.marks.typ_text.create({ args: `${setting}: ${source}` }));
		return next;
	});
}

export function strikeIsActive(state: EditorState): boolean {
	function isStrike(marks: readonly Mark[]): boolean {
		return marks.some((m) => m.type.name === 'typ_call' && m.attrs.name === 'strike');
	}
	if (state.selection.empty) return isStrike(state.storedMarks ?? state.selection.$from.marks());
	let active = false;
	state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
		if (node.isText && isStrike(node.marks)) active = true;
	});
	return active;
}

export function toggleStrike(state: EditorState, dispatch?: Parameters<Command>[1]): boolean {
	const remove = strikeIsActive(state);
	return changeMarks((marks) =>
		remove
			? marks.filter((m) => m.type.name !== 'typ_call' || m.attrs.name !== 'strike')
			: [...marks, state.schema.marks.typ_call.create({ name: 'strike' })]
	)(state, dispatch);
}

/** Clear presentation only: hyperlinks and the document's block structure survive. */
export function clearTextFormatting(state: EditorState, dispatch?: Parameters<Command>[1]): boolean {
	return changeMarks((marks) => marks.filter((m) => m.type.name === 'link'))(state, dispatch);
}

function alignmentContext(state: EditorState) {
	const { $from, $to } = state.selection;
	for (let depth = $from.depth; depth > 0; depth--) {
		const node = $from.node(depth);
		if (node.type.name !== 'typ_env' || node.attrs.name !== 'align' || $to.pos > $from.end(depth)) continue;
		const call = readTypstCall(`#align(${String(node.attrs.args ?? '')})`);
		if (call) return { node, pos: $from.before(depth), call, arg: namedArg(call, 'alignment') ?? positionalArgs(call)[0] };
	}
	return null;
}

export function activeAlignment(state: EditorState): string {
	const context = alignmentContext(state);
	return context?.arg ? (horizontalAlignment(context.arg.value) ?? '') : '';
}

export function setAlignment(side: Alignment): Command {
	return (state, dispatch) => {
		const context = alignmentContext(state);
		if (!context) return wrapIn(state.schema.nodes.typ_env, { name: 'align', args: side })(state, dispatch);
		const { node, pos, call, arg } = context;
		const value = withHorizontal(arg?.value ?? '', side);
		const source = rewrittenCall(call, arg?.name || !arg ? { named: { [arg?.name ?? 'alignment']: value } } : { positional: { 0: value } });
		const updated = readTypstCall(source)!;
		dispatch?.(state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, args: source.slice(updated.open! + 1, updated.close!) }));
		return true;
	};
}
