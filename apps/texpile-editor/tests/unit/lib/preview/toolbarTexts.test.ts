// The contract every toolbar that folds into a "..." menu keeps, so that no menu shows a button without its
// name again (2026-11-30: three rows of the Typst preview's did, and rows of the PDF's were named in English
// alone while their tooltips were Chinese). Read off the sources, as the hosts need a live compiler, a viewer
// or a session to mount:
//   1. a group that is one button, and can come into the menu, draws a named row there;
//   2. such a group made through a component tells the component where it draws;
//   3. no control is named with words of its own: every name comes from the message files;
//   4. every message a toolbar uses is written in all five languages.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const LIB = join(APP, 'src/lib');
const LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'de', 'pt-BR'];
/** components that are a group's one button, and take `place` as a button of the toolbar's own does */
const BUTTON_COMPONENTS = ['InvertColorsItem', 'ColorVisionMenu', 'ImageUsesMenu'];
/** the toolbar itself and the parts of its rows that live in files of their own */
const PARTS = [
	'preview/PreviewToolbar.svelte',
	'preview/invertColors/InvertColorsItem.svelte',
	'preview/colorVision/ColorVisionMenu.svelte',
	'images/uses/ImageUsesMenu.svelte',
	'pdf-view/PdfZoomMenu.svelte'
];
const SNIPPET = /\{#snippet (\w+)\(([^)]*)\)\}([\s\S]*?)\{\/snippet\}/g;
/** a run of letters between quotes: words of a control's own, not a message's call */
const QUOTED_WORDS = /['"][^'"\n]*[A-Za-z\u4e00-\u9fff][^'"\n]*['"]/;

function svelteFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? svelteFiles(join(dir, entry.name)) : entry.name.endsWith('.svelte') ? [join(dir, entry.name)] : []
	);
}
/** every component that hands groups to the preview toolbar */
const HOSTS = svelteFiles(LIB).filter((file) => readFileSync(file, 'utf8').includes('/preview/PreviewToolbar.svelte'));
const name = (file: string) => file.slice(LIB.length + 1).replace(/\\/g, '/');
const MESSAGES = Object.fromEntries(
	LOCALES.map((locale) => [locale, JSON.parse(readFileSync(join(APP, 'messages', `${locale}.json`), 'utf8')) as Record<string, string>])
);
/** what a `use:tip` was given, each time it is used */
const tooltips = (text: string) => [...text.matchAll(/use:tip=\{([^}]*)\}/g)].map((match) => match[1]);

/** words of a control's own, where a name should come from the messages */
function expectNoWordsOfItsOwn(text: string, where: string): void {
	expect(text, `${where}: an aria-label written out`).not.toMatch(/aria-label="[^"]+"/);
	for (const given of tooltips(text)) {
		// a message's call, a variable or a condition is fine, whatever quotes it holds; words between quotes are not
		const calls = /\bm\.\w+\(/.test(given);
		const dynamic = /\?|`[^`]*\$\{/.test(given) && !/^\s*['"]/.test(given);
		if (!calls && !dynamic) expect(given, `${where}: a tooltip written out`).not.toMatch(QUOTED_WORDS);
	}
	expect(text, `${where}: a label written out`).not.toMatch(/\blabel:\s*['"`]/);
	expect(text, `${where}: a menu row's name written out`).not.toMatch(/\{#if place === 'menu'\}\s*[^\s{<]/);
}

function expectEveryLanguage(source: string, where: string): void {
	for (const locale of LOCALES) {
		for (const [, key] of source.matchAll(/(?<![\w$.])m\.(\w+)\(/g)) {
			expect(MESSAGES[locale], `${where}: "${key}" is missing from ${locale}`).toHaveProperty(key);
		}
	}
}

describe('the toolbars that fold into a "..." menu', () => {
	it('are more than the ones this was written against', () => {
		expect(HOSTS.length).toBeGreaterThanOrEqual(6);
	});

	for (const file of HOSTS) {
		const source = readFileSync(file, 'utf8');
		const snippets = [...source.matchAll(SNIPPET)];
		// a snippet left open, or closed inside another, would pair the wrong ends above
		expect(snippets.length, `${name(file)}: a snippet is left open`).toBe(source.split('{#snippet ').length - 1);
		const snippetNames = new Set(snippets.map(([, snippet]) => snippet));
		// what stands at an edge of the bar (`trailing={onPopout ? popout : undefined}`), or is pinned on it at
		// every width, never comes into the menu
		const atAnEdge = [...source.matchAll(/\b(?:trailing|leading)=\{([^}]*)\}/g)].flatMap((match) => match[1].match(/[A-Za-z_]\w*/g) ?? []);
		const pinned = [...source.matchAll(/\{ id: '[\w-]+', pinned: true, [^}]*\brender: (\w+)/g)].map((match) => match[1]);
		const neverInMenu = new Set([...atAnEdge, ...pinned].filter((id) => snippetNames.has(id)));

		describe(name(file), () => {
			for (const [, snippet, , body] of snippets) {
				if (neverInMenu.has(snippet)) continue;
				const own = (body.match(/<button\b/g) ?? []).length;
				const through = BUTTON_COMPONENTS.filter((component) => new RegExp(`<${component}\\b`).test(body));
				if (own === 1 && through.length === 0) {
					it(`names the row of "${snippet}" in the menu`, () => {
						expect(body).toContain("class:menu-item={place === 'menu'}");
						expect(body).toMatch(/\{#if place === 'menu'\}/);
					});
				} else if (own === 0 && through.length === 1) {
					it(`tells "${through[0]}" in "${snippet}" where it draws`, () => {
						expect(body).toMatch(new RegExp(`<${through[0]}\\b[^>]*\\{place\\}`));
					});
				}
				it(`names nothing in "${snippet}" with words of its own`, () => {
					expectNoWordsOfItsOwn(body, `${name(file)}, snippet "${snippet}"`);
				});
			}
			it('uses messages written in every language', () => {
				expectEveryLanguage(source, name(file));
			});
		});
	}

	for (const path of PARTS) {
		const source = readFileSync(join(LIB, path), 'utf8');
		describe(path, () => {
			it('names nothing with words of its own', () => {
				expectNoWordsOfItsOwn(source.slice(source.lastIndexOf('</script>') + 9), path);
			});
			it('uses messages written in every language', () => {
				expectEveryLanguage(source, path);
			});
		});
	}
});
