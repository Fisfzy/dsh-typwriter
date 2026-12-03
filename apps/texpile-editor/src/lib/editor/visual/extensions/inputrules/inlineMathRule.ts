import { InputRule } from 'prosemirror-inputrules';
import { TextSelection } from 'prosemirror-state';

export const inlineMathRule = new InputRule(
	/(?<![\\$])((?:\\\\)*)\$(?!\s)((?:\\[^\r\n]|[^\\$\r\n])+)(?<!\s)\$$/,
	(state, match, start, end) => {
		const from = start + match[1].length;
		const $from = state.doc.resolve(from);
		const math = state.schema.nodes.inline_math;
		if (!math || !$from.sameParent(state.doc.resolve(end)) || !$from.parent.contentMatchAt($from.index()).matchType(math)) return null;

		let plainText = true;
		state.doc.nodesBetween(from, end, (node) => {
			if (node.isInline && (!node.isText || node.marks.some((mark) => mark.type === state.schema.marks.code))) plainText = false;
		});
		if (!plainText || state.storedMarks?.some((mark) => mark.type === state.schema.marks.code)) return null;

		const node = math.create(null, state.schema.text(match[2]), $from.nodeAfter?.marks);
		const tr = state.tr.replaceWith(from, end, node);
		return tr.setSelection(TextSelection.create(tr.doc, from + node.nodeSize));
	},
	{ inCodeMark: false }
);
