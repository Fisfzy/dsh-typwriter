// Card view for a #bibliography(...) raw island - the typst counterpart of the LaTeX
// \printbibliography card, sharing its display component. The island's TEXT stays verbatim
// (this view never edits the node), so the .typ round-trips unchanged.
import { mount, unmount } from 'svelte';
import type { Node } from 'prosemirror-model';
import type { EditorView, NodeView } from 'prosemirror-view';
import { NodeSelection } from 'prosemirror-state';
import BibliographyView from '$lib/editor/visual/extensions/bibliography/BibliographyView.svelte';
import { namedArg, readTypstCall, typstSyntax, type TypstCall } from '../core/reading/typstCall';
import { unquoted } from '../../syntax/typstCalls';
import { declaredLanguage, type DeclaredLanguage } from '$lib/editor/declaredLanguage';
import { mainFileLanguage } from '$lib/editor/spellcheck/languages/spellingLanguage.svelte';
import { relativeInside } from '$lib/workspace/fileSystem';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { typstTemplateLanguagesNow } from '../core/scope/fileScopeNow.svelte';
import { typstBibliographyTitle } from './typstBibliographyTitle';

// the call the chip opens with; a label after it (`#bibliography(..) <refs>`) is the chip's own
function bibliographyCall(text: string): TypstCall | null {
	const source = text.trim();
	const hash = typstSyntax(source).firstChild;
	const call = hash?.nextSibling;
	if (hash?.name !== 'Hash' || call?.name !== 'FuncCall') return null;
	const read = readTypstCall(source.slice(hash.from, call.to));
	return read?.form === 'call' && read.name === 'bibliography' ? read : null;
}

export function isTypstBibliography(text: string): boolean {
	return bibliographyCall(text) !== null;
}

/** the file's own language (direct or from a template), else its main file's */
export function documentLanguage(
	doc: Node,
	templates?: { local?: DeclaredLanguage; main?: DeclaredLanguage }
): DeclaredLanguage | undefined {
	const rules: string[] = [];
	doc.forEach((child) => {
		if (child.type.name === 'raw_latex' && child.textContent.startsWith('#set')) rules.push(child.textContent);
	});
	return (rules.length ? declaredLanguage(rules.join('\n')) : undefined) ?? templates?.local ?? mainFileLanguage.current ?? templates?.main;
}

/** The heading from `title: "..."`, or the default typst uses in the document's language. */
export function typBibHeading(text: string, language: DeclaredLanguage | undefined): string {
	const call = bibliographyCall(text);
	const title = call && namedArg(call, 'title');
	return title?.kind === 'Str' ? unquoted(title.value) : typstBibliographyTitle(language);
}

export class TypstBibliographyView implements NodeView {
	dom: HTMLElement;
	private view: EditorView;
	private getPos: () => number;
	private selected = $state(false);
	private node = $state.raw<Node>();
	private component: Record<string, unknown> | null = null;

	constructor(node: Node, view: EditorView, getPos: () => number, docPath: () => string | null) {
		this.view = view;
		this.getPos = getPos;
		this.node = node;

		const el = document.createElement('div');
		el.className = 'latex-bibliography';
		el.setAttribute('contenteditable', 'false');
		el.title = node.textContent.trim();
		// click selects the whole node (so Backspace removes it) instead of editing the preview
		el.addEventListener('mousedown', (e) => {
			e.preventDefault();
			const pos = this.getPos();
			if (pos != null) this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)));
		});
		this.dom = el;
		const card = this;
		this.component = mount(BibliographyView, {
			target: el,
			props: {
				get heading() {
					const text = card.node?.textContent ?? '';
					const templates = typstTemplateLanguagesNow.current;
					const root = workspaceRoot.current;
					const path = docPath();
					const inFile = templates && root && path && relativeInside(root, path) === templates.path ? templates : undefined;
					return typBibHeading(text, documentLanguage(card.view.state.doc, inFile));
				},
				get selected() {
					return card.selected;
				}
			}
		});
	}

	update(node: Node): boolean {
		if (!isTypstBibliography(node.textContent)) return false;
		this.node = node;
		return true;
	}
	selectNode() {
		this.selected = true;
	}
	deselectNode() {
		this.selected = false;
	}
	stopEvent() {
		return false;
	}
	ignoreMutation() {
		return true;
	}
	destroy() {
		if (this.component) unmount(this.component);
	}
}
