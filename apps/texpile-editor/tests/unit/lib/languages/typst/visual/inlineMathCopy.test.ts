// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { typstToProseMirror } from '$lib/languages/typst/visual/convert/converter';
import { inlineMathClipboardPlugin } from '$lib/languages/typst/visual/typstEditorSetup';

let view: EditorView | null = null;
afterEach(() => {
	view?.dom.remove();
	view?.destroy();
	view = null;
});

function mathPos(doc: PMNode): number {
	let at = -1;
	doc.descendants((node, pos) => {
		if (node.type.name === 'inline_math') at = pos;
	});
	return at;
}

/** the text/plain a copy puts on the clipboard */
function copy(select: (doc: PMNode) => TextSelection | NodeSelection): string {
	const { doc } = typstToProseMirror('一些文字 $E = m c^2$ 结束。');
	view = new EditorView(document.body.appendChild(document.createElement('div')), {
		state: EditorState.create({ doc, plugins: [inlineMathClipboardPlugin] })
	});
	view.dispatch(view.state.tr.setSelection(select(view.state.doc)));
	const data: Record<string, string> = {};
	const clipboardData = {
		setData: (type: string, value: string) => (data[type] = value),
		getData: (type: string) => data[type] ?? '',
		clearData: () => {}
	};
	view.dom.firstElementChild!.dispatchEvent(Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData }));
	return data['text/plain'] ?? '';
}

describe('inline math copy', () => {
	it('copies the whole selection when it reaches past a formula', () => {
		const text = copy((doc) => TextSelection.create(doc, 1, doc.content.size - 1));
		expect(text).toContain('一些文字');
		expect(text).toContain('结束');
	});

	it('copies a selected formula as its Typst source', () => {
		expect(copy((doc) => NodeSelection.create(doc, mathPos(doc)))).toBe('$E = m c^2$');
	});
});
