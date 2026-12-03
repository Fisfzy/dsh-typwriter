import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import { parseTypstFile, serializeTypstFile } from '$lib/languages/typst/visual/roundtrip';
import { typstTextStyle } from '$lib/languages/typst/visual/extensions/css/typstTextStyle';
import {
	activeAlignment,
	activeTextSetting,
	clearTextFormatting,
	setAlignment,
	setTextSetting,
	strikeIsActive,
	toggleStrike
} from '$lib/languages/typst/visual/toolbar/formatting';

function fixture(source: string, text = 'Alpha') {
	const parsed = parseTypstFile(source);
	let state = EditorState.create({ doc: parsed.doc, plugins: [history()] });
	let from = -1;
	state.doc.descendants((node, pos) => {
		if (from < 0 && node.isText && node.text?.includes(text)) from = pos + node.text.indexOf(text);
	});
	if (from < 0) throw new Error('Fixture text not found');
	state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, from + text.length)));
	return {
		get state() {
			return state;
		},
		run(command: Command) {
			return command(state, (tr) => {
				state = state.apply(tr);
			});
		},
		cursor() {
			state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from)));
		},
		selectAll() {
			state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, state.doc.content.size - 1)));
		},
		type(text: string) {
			state = state.apply(state.tr.insertText(text));
		},
		source() {
			return serializeTypstFile(parsed, state.doc);
		}
	};
}

describe('Word-style Typst formatting', () => {
	it('formats only the selection and survives serialization/reopening', () => {
		const f = fixture('Alpha beta.\n');
		f.run(setTextSetting('font', 'SimSun'));
		f.run(setTextSetting('size', '18'));
		f.run(toggleStrike);
		expect(activeTextSetting(f.state, 'font')).toBe('SimSun');
		expect(activeTextSetting(f.state, 'size')).toBe('18');
		expect(strikeIsActive(f.state)).toBe(true);
		const source = f.source();
		expect(source).toContain('#text(font: "SimSun")[');
		expect(source).toContain('#text(size: 18pt)[');
		expect(source).toContain('#strike[Alpha]');
		expect(source).toContain(' beta.');
		const reopened = fixture(source);
		expect(activeTextSetting(reopened.state, 'font')).toBe('SimSun');
		expect(activeTextSetting(reopened.state, 'size')).toBe('18');
		expect(strikeIsActive(reopened.state)).toBe(true);
	});

	it('updates existing positional sizes and fonts without losing other arguments', () => {
		const source = '#text(12pt, weight: "bold", fill: red, font: "Arial")[Alpha] beta.\n';
		const f = fixture(source);
		f.run(setTextSetting('size', '15.5'));
		f.run(setTextSetting('font', 'Cambria'));
		expect(f.source()).toBe(source.replace('12pt', '15.5pt').replace('Arial', 'Cambria'));
	});

	it('does not remove unrelated styling calls when toggling strike', () => {
		const f = fixture('#strike[#smallcaps[Alpha]] beta.\n');
		f.run(toggleStrike);
		expect(strikeIsActive(f.state)).toBe(false);
		expect(f.source()).toContain('#smallcaps[Alpha]');
		expect(f.source()).not.toContain('#strike');
	});

	it('clears text presentation but keeps links, math and headings', () => {
		const f = fixture('= Title\n\n#link("https://example.com")[#text(font: "Arial")[*Alpha*]] $x$\n');
		f.run(clearTextFormatting);
		expect(f.source()).toContain('#link("https://example.com")[Alpha]');
		expect(f.source()).toContain('= Title');
		expect(f.source()).toContain('$x$');
	});

	it('applies formatting to future typing at a caret and supports undo', () => {
		const f = fixture('Alpha beta.\n');
		f.cursor();
		f.run(setTextSetting('font', 'Arial'));
		f.run(setTextSetting('size', '20'));
		f.run(toggleStrike);
		f.type('New');
		expect(f.source()).toContain('#strike[New]');
		expect(f.source()).toContain('Alpha beta.');
		expect(f.run(undo)).toBe(true);
		expect(f.source()).toBe('Alpha beta.\n');
	});

	it('clears stored marks at the caret without changing existing text', () => {
		const f = fixture('*Alpha* beta.\n');
		f.cursor();
		f.run(clearTextFormatting);
		f.type('Plain');
		// Typst requires an explicit strong call after a word, not an in-word * delimiter.
		expect(f.source()).toBe('Plain#strong[Alpha] beta.\n');
	});

	it('wraps the current paragraph and updates alignment without nesting', () => {
		const f = fixture('Alpha\n\nOther paragraph.\n');
		f.run(setAlignment('center'));
		f.run(setAlignment('right'));
		expect(activeAlignment(f.state)).toBe('right');
		const source = f.source();
		expect(source.match(/#align/g)).toHaveLength(1);
		expect(source).toContain('#align(right)');
		const doc = parseTypstFile(source).doc;
		expect(doc.childCount).toBe(2);
		expect(doc.child(0).textContent).toBe('Alpha');
		expect(doc.child(1).textContent).toBe('Other paragraph.');
	});

	it('preserves vertical alignment in existing layout containers', () => {
		const f = fixture('#align(center + horizon)[\nAlpha\n]\n');
		f.run(setAlignment('left'));
		expect(f.source()).toContain('#align(left + horizon)');
	});

	it('rejects invalid sizes and does not invent defaults for mixed selections', () => {
		const f = fixture('Alpha beta.\n', 'Alpha beta.');
		expect(f.run(setTextSetting('size', '-1'))).toBe(false);
		expect(f.run(setTextSetting('size', '12pt); evil()'))).toBe(false);
		expect(f.source()).toBe('Alpha beta.\n');
		const mixed = fixture('#text(font: "Arial")[Alpha] beta.\n', 'Alpha');
		expect(activeTextSetting(mixed.state, 'font')).toBe('Arial');
		mixed.selectAll();
		expect(activeTextSetting(mixed.state, 'font')).toBe('');
		expect(activeTextSetting(mixed.state, 'size')).toBe('');
	});

	it('renders font names as quoted CSS, never declarations', () => {
		expect(typstTextStyle('font: "SimSun", size: 18pt')).toContain('font-family: "SimSun"');
		expect(typstTextStyle('font: "Arial; color: red"')).toContain('font-family: "Arial; color: red"');
	});
});
