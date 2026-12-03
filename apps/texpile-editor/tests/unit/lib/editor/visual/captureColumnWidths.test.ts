// @vitest-environment jsdom
import { EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { afterEach, expect, it, vi } from 'vitest';
import { captureColumnWidths, tableWidthInitialization } from '$lib/editor/visual/extensions/table/captureColumnWidths';
import { parseTypstFile } from '$lib/languages/typst/visual/roundtrip';

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])('marks initial layout but not a drag (afterDrag=%s)', (afterDrag) => {
	let state = EditorState.create({ doc: parseTypstFile('#table(columns: (2fr, 1fr), [A], [B])\n').doc });
	if (afterDrag) {
		const cell = state.doc.firstChild!.firstChild!.firstChild!;
		state = state.apply(state.tr.setNodeMarkup(2, undefined, { ...cell.attrs, colwidth: [240] }));
	}

	const root = document.createElement('div');
	root.className = 'ProseMirror';
	root.innerHTML = '<div><table><tr><td>A</td><td>B</td></tr></table></div>';
	Object.defineProperty(root, 'clientWidth', { value: 300 });
	vi.spyOn(root.querySelector('table')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 20));
	const cells = root.querySelectorAll('td');
	vi.spyOn(cells[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 20));
	vi.spyOn(cells[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(240, 0, 60, 20));
	const frame = vi.fn<(callback: FrameRequestCallback) => number>(() => 1);
	vi.stubGlobal('requestAnimationFrame', frame);
	const dispatch = vi.fn<(tr: Transaction) => void>();
	const view = { state, nodeDOM: () => root.firstChild, dispatch } as unknown as EditorView;

	captureColumnWidths.spec.view!(view);
	frame.mock.calls[0][0](0);

	expect(dispatch).toHaveBeenCalledOnce();
	const tr = dispatch.mock.calls[0][0];
	expect(tr.docChanged).toBe(true);
	expect(tr.getMeta(tableWidthInitialization)).toBe(afterDrag ? undefined : true);
	expect(tr.doc.firstChild?.firstChild?.firstChild?.attrs.colwidth).toEqual(afterDrag ? [225] : [200]);
});
