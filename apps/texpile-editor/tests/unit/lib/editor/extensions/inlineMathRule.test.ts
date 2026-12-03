// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { inputRules, undoInputRule } from 'prosemirror-inputrules';
import type { Node, Schema } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { inlineMathRule } from '$lib/editor/visual/extensions/inputrules/inlineMathRule';
import { schema as latexSchema } from '$lib/languages/latex/schema/latexPMSchema';
import { serializeToLatex } from '$lib/languages/latex/serializer/latexSerializer';
import { latexEditorPlugins } from '$lib/languages/latex/visual/latexEditorSetup';
import { mdSchema } from '$lib/languages/markdown/visual/schema';
import { serializeToMarkdown } from '$lib/languages/markdown/visual/serialize/serializer';
import { typSchema } from '$lib/languages/typst/visual/schema';
import { serializeToTypst } from '$lib/languages/typst/visual/serialize/serializer';
import { typstEditorPlugins } from '$lib/languages/typst/visual/typstEditorSetup';

const setup = {
	mathlivePlugin: new Plugin({}),
	mlarrowHandlers: new Plugin({}),
	placeholder: '',
	addCommentLabel: '',
	spellLanguage: () => null
};

function editor(schema: Schema, plugins: Plugin[], doc?: Node) {
	return new EditorView(document.createElement('div'), {
		state: EditorState.create({ schema, doc, plugins: plugins.filter((plugin) => !plugin.spec.view) })
	});
}

function type(view: EditorView, text: string) {
	for (const ch of text) {
		const { from, to } = view.state.selection;
		const insert = () => view.state.tr.insertText(ch, from, to);
		if (!view.someProp('handleTextInput', (handler) => handler(view, from, to, ch, insert))) view.dispatch(insert());
	}
}

describe('typed inline math', () => {
	it.each([
		['Typst', typSchema, () => typstEditorPlugins({ ...setup, docDir: () => '' }), serializeToTypst],
		[
			'LaTeX',
			latexSchema,
			() => latexEditorPlugins({ ...setup, jumpToDefinition: () => {}, isMainFile: () => true, filePath: () => null }),
			serializeToLatex
		],
		['Markdown', mdSchema, () => [inputRules({ rules: [inlineMathRule] })], serializeToMarkdown]
	] as const)('converts on the closing dollar and saves unescaped in %s', (_language, schema, plugins, serialize) => {
		const view = editor(schema, plugins());
		type(view, 'Before $a+b');
		expect(view.state.doc.firstChild?.lastChild?.isText).toBe(true);
		type(view, '$ after');
		const para = view.state.doc.firstChild!;
		expect(para.childCount).toBe(3);
		expect(para.child(1).type).toBe(schema.nodes.inline_math);
		expect(para.child(1).textContent).toBe('a+b');
		expect(serialize(view.state.doc)).toContain('Before $a+b$ after');
		view.destroy();
	});

	it.each(['$$', '$$a+b$$', '$ a+b $', '\\$a+b$', '$a+b\\$', '$5 and $10'])('leaves %s as text', (text) => {
		const view = editor(typSchema, [inputRules({ rules: [inlineMathRule] })]);
		type(view, text);
		expect(view.state.doc.firstChild?.firstChild?.isText).toBe(true);
		expect(view.state.doc.firstChild?.childCount).toBe(1);
		expect(view.state.doc.textContent).toBe(text);
		view.destroy();
	});

	it('does not turn code into math', () => {
		const doc = typSchema.node('doc', null, typSchema.node('code_block'));
		const view = editor(typSchema, [inputRules({ rules: [inlineMathRule] })], doc);
		type(view, '$a+b$');
		expect(view.state.doc.firstChild?.firstChild?.isText).toBe(true);
		expect(view.state.doc.textContent).toBe('$a+b$');
		view.destroy();
	});

	it('does not turn inline code into math', () => {
		const view = editor(mdSchema, [inputRules({ rules: [inlineMathRule] })]);
		view.dispatch(view.state.tr.addStoredMark(mdSchema.marks.code.create()));
		type(view, '$a+b$');
		expect(view.state.doc.firstChild?.firstChild?.isText).toBe(true);
		expect(view.state.doc.textContent).toBe('$a+b$');
		view.destroy();
	});

	it('does not swallow a math node between two dollar signs', () => {
		const doc = typSchema.node(
			'doc',
			null,
			typSchema.node('paragraph', null, [typSchema.text('$'), typSchema.node('inline_math', null, typSchema.text('x'))])
		);
		const view = editor(typSchema, [inputRules({ rules: [inlineMathRule] })], doc);
		view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, doc.content.size - 1)));
		type(view, '$');
		expect(view.state.doc.firstChild?.child(1)).toBe(doc.firstChild?.child(1));
		expect(view.state.doc.firstChild?.lastChild?.text).toBe('$');
		view.destroy();
	});

	it('can undo the conversion without deleting the closing dollar', () => {
		const view = editor(typSchema, [inputRules({ rules: [inlineMathRule] })]);
		type(view, '$a+b$');
		expect(undoInputRule(view.state, view.dispatch)).toBe(true);
		expect(view.state.doc.firstChild?.firstChild?.isText).toBe(true);
		expect(serializeToTypst(view.state.doc).trim()).toBe('\\$a+b\\$');
		view.destroy();
	});
});
