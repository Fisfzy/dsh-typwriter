// The plugin's copy of the preview page preparation (plugin/dsh-typwriter/src/host/previewPage.js).
import { describe, it, expect } from 'vitest';
// imported by a computed path so svelte-check does not type-check the untyped plugin host JS
const HOST_PAGE = '../../../../../plugin/dsh-typwriter/src/host/previewPage.js';
const { preparePreviewPage } = (await import(/* @vite-ignore */ new URL(HOST_PAGE, import.meta.url).href)) as {
	preparePreviewPage: (html: string, opts: object) => string;
};

const OPTS = {
	dataPlaneHost: '127.0.0.1:52145',
	background: '#fff',
	foreground: '#000',
	scrollbarThumb: '#888',
	scrollbarRadius: 5,
	dark: false
};
const FIELD = '__publicField(this, "pixelPerPt", 3);';
const page = (script: string) => `<html><body><script>const u = "ws://127.0.0.1:23625";\n${script}</script></body></html>`;

describe('canvas density of the preview page', () => {
	it('scales canvases to the screen instead of a fixed 3 px/pt', () => {
		// measured on a 262-page paper: 129 resident A4 canvases at 3 px/pt cost Chrome 3.5 GB
		const out = preparePreviewPage(page(`class R { constructor() { ${FIELD} ${FIELD} } }`), OPTS);
		expect(out).not.toContain(FIELD);
		expect(out.match(/Math\.min\(3, 1\.5 \* Math\.max\(1, window\.devicePixelRatio \|\| 1\)\)/g)).toHaveLength(2);
	});

	it('leaves a page without the field alone', () => {
		const out = preparePreviewPage(page('const x = 1;'), OPTS);
		expect(out).toContain('const x = 1;');
		expect(out).not.toContain('devicePixelRatio || 1');
	});
});

describe('offscreen canvases of the preview page', () => {
	const RENDERER = [
		'    prepareCanvas(pageInfo, canvas) {\n      return true;\n    }',
		'    async updateCanvas(pages, opts) {\n      const tok = void 0;',
		'      for (const pageInfo of pages) {\n        if (tok == null ? void 0 : tok.isCancelRequested()) {\n        }\n      }\n    }'
	].join('\n');

	it('skips far pages, re-renders released ones and adds the script that releases them', () => {
		const out = preparePreviewPage(page(`class C {\n${RENDERER}\n}`), OPTS);
		expect(out).toContain('window.__texpileCanvas.track(this, pages)');
		expect(out).toContain('window.__texpileCanvas.skip(pageInfo)) continue;');
		expect(out).toContain('if (canvas.width === 0 && canvas.height === 0)');
		expect(out).toContain('<script id="texpile-offscreen-canvas">');
	});

	it('changes nothing unless every anchor is there', () => {
		const out = preparePreviewPage(page('class C {\n    async updateCanvas(pages, opts) {\n    }\n}'), OPTS);
		expect(out).not.toContain('__texpileCanvas');
	});
});
