// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { documentLanguage, isTypstBibliography, typBibHeading } from '$lib/languages/typst/visual/extensions/typstBibliographyView.svelte';
import { parseTypstFile } from '$lib/languages/typst/visual/roundtrip';
import { loadTypstParser } from '$lib/languages/typst/syntax/typstTrees';

const headingIn = (source: string) => {
	const { doc } = parseTypstFile(source);
	let bib = '';
	doc.forEach((child) => {
		if (isTypstBibliography(child.textContent)) bib = child.textContent;
	});
	return typBibHeading(bib, documentLanguage(doc));
};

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
});
