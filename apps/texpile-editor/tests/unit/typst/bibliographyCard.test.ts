// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { documentLanguage, isTypstBibliography, typBibHeading } from '$lib/languages/typst/visual/extensions/typstBibliographyView.svelte';
import { parseTypstFile } from '$lib/languages/typst/visual/roundtrip';
import { loadTypstParser } from '$lib/languages/typst/syntax/typstTrees';
import { readFileLets } from '$lib/languages/typst/visual/core/scope/fileLets';
import { projectTemplateLanguages, projectTexts } from '$lib/languages/typst/visual/core/scope/projectScope';

const headingIn = (source: string, templates?: ReturnType<typeof projectTemplateLanguages>) => {
	const { doc } = parseTypstFile(source);
	let bib = '';
	doc.forEach((child) => {
		if (isTypstBibliography(child.textContent)) bib = child.textContent;
	});
	return typBibHeading(bib, documentLanguage(doc, templates));
};

const template = [
	'#let unused(body) = { set text(lang: "de"); body }',
	'#let thesis(title: [], body) = {',
	'  let example = { set text(lang: "ja"); [Example] };',
	'  set text(lang: "zh", region: "tw")',
	'  body',
	'}'
].join('\n');
const bibliography = '#bibliography("r.bib")\n';

async function projectHeading(path: string, files: Record<string, string>) {
	await loadTypstParser();
	const source = files[path];
	const project = { path, main: 'main.typ', read: async (file: string) => files[file] ?? null };
	const texts = await projectTexts(source, project);
	return headingIn(source, projectTemplateLanguages(source, readFileLets(source).templates, project, texts));
}

describe('a bibliography chip shown as its card', () => {
	it('is one opening with the call, a label after it included', () => {
		expect(isTypstBibliography('#bibliography("r.bib") <refs>')).toBe(true);
		expect(isTypstBibliography('#bibliography("r.bib", title: none)')).toBe(true);
		expect(isTypstBibliography('#set bibliography(style: "apa")')).toBe(false);
	});

	it('is headed the way typst heads it in the document language, a title: winning', async () => {
		await loadTypstParser();
		expect(headingIn('= 引言\n\n#bibliography("r.bib")\n')).toBe('Bibliography');
		expect(headingIn('#set page(numbering: "1")\n#set text(lang: "zh")\n\n= 引言\n\n#bibliography("r.bib")\n')).toBe('参考文献');
		expect(headingIn('#set text(lang: "zh", region: "tw")\n\n#bibliography("r.bib")\n')).toBe('書目');
		expect(headingIn('#set text(lang: "de")\n\n#bibliography("r.bib")\n')).toBe('Bibliografie');
		expect(headingIn('#set text(lang: "zh")\n\n#bibliography("r.bib", title: "参考资料")\n')).toBe('参考资料');
	});

	it('reads the language and region of the imported template applied by the document show rule', async () => {
		const setup = '#import "layouts/template.typ": *\n#show: thesis.with(title: [Paper])\n';
		const files = { 'layouts/template.typ': template };
		expect(await projectHeading('main.typ', { ...files, 'main.typ': setup + bibliography })).toBe('書目');
		expect(await projectHeading('main.typ', { ...files, 'main.typ': setup + '#set text(lang: "fr")\n' + bibliography })).toBe(
			'Bibliographie'
		);
		expect(await projectHeading('main.typ', { ...files, 'main.typ': setup + '#bibliography("r.bib", title: "Sources")\n' })).toBe(
			'Sources'
		);
	});

	it('inherits the main file’s applied template in a chapter with no local language', async () => {
		const main = '#import "layouts/template.typ" as layout\n#show: layout.thesis.with(title: [Paper])\n#include "chapters/refs.typ"\n';
		expect(
			await projectHeading('chapters/refs.typ', {
				'main.typ': main,
				'layouts/template.typ': template.replace(', region: "tw"', ''),
				'chapters/refs.typ': bibliography
			})
		).toBe('参考文献');
	});

	it('does not infer a document language from a selector-specific show rule or missing template', async () => {
		const main = '#import "template.typ": *\n#show heading: thesis.with(title: [Paper])\n';
		expect(await projectHeading('main.typ', { 'main.typ': main + bibliography, 'template.typ': template })).toBe('Bibliography');
		expect(await projectHeading('main.typ', { 'main.typ': main.replace('show heading:', 'show:') + bibliography })).toBe('Bibliography');
	});
});
