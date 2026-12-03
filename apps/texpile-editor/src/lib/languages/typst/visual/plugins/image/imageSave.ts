// an image written back as the call the file had: bare, or the body of its figure
import type { Node } from 'prosemirror-model';
import {
	captionValue,
	figureSource,
	typStr,
	wrapInCrop,
	type Ctx,
	type TypstCrop,
	type TypstSaveCore
} from '$lib/languages/typst/visual/core/document';

function topLevelArgs(list: string): string[] {
	const args: string[] = [];
	const open: string[] = [];
	let quoted = false;
	let from = 0;
	for (let i = 0; i < list.length; i++) {
		const ch = list[i];
		const markup = open[open.length - 1] === '[';
		if (quoted) {
			if (ch === '\\') i++;
			else if (ch === '"') quoted = false;
		} else if (ch === '\\' && markup) i++;
		else if (ch === '"' && !markup) quoted = true;
		else if ('([{'.includes(ch)) open.push(ch);
		else if (')]}'.includes(ch)) open.pop();
		else if (ch === ',' && open.length === 0) {
			args.push(list.slice(from, i));
			from = i + 1;
		}
	}
	args.push(list.slice(from));
	return args;
}

const WIDTH_OPTION = /^\s*width\s*:\s*/;

function imageOptions(node: Node): string {
	return typeof node.attrs.options === 'string' ? node.attrs.options.trim() : '';
}

export function typstImagePercent(fraction: number): string {
	return `${Math.min(100, Math.max(1, Math.round(fraction * 100)))}%`;
}

function legacyWidth(node: Node): string {
	const width = Number(node.attrs.width);
	const max = Number(node.attrs.maxWidth);
	return Number.isFinite(width) && Number.isFinite(max) && width > 0 && max > 0 ? typstImagePercent(width / max) : '';
}

export function typstImageWidth(node: Node): string {
	const legacy = legacyWidth(node);
	if (legacy) return legacy;
	const width = topLevelArgs(imageOptions(node)).find((arg) => WIDTH_OPTION.test(arg));
	return width?.replace(WIDTH_OPTION, '').trim() ?? '';
}

function optionsWithWidth(node: Node, width: string): string {
	const rest = topLevelArgs(imageOptions(node))
		.filter((arg) => !WIDTH_OPTION.test(arg))
		.map((arg) => arg.trim())
		.filter(Boolean);
	return [...(width ? [`width: ${width}`] : []), ...rest].join(', ');
}

export function writeTypstImageWidth(node: Node, width: string): Node['attrs'] {
	return { ...node.attrs, options: optionsWithWidth(node, width) || null, width: null, maxWidth: null, height: null };
}

export function typstImageWidthPx(node: Node, maxWidth: number, em: number): number | undefined {
	const width = /^(\d*\.?\d+)(%|pt|mm|cm|in|em)$/.exec(typstImageWidth(node));
	if (!width) return undefined;
	const unitScale: Record<string, number> = { '%': maxWidth / 100, pt: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em };
	const pixels = Number(width[1]) * unitScale[width[2]];
	return Number.isFinite(pixels) ? Math.max(1, pixels) : undefined;
}

export function imageSave(node: Node, ctx: Ctx, core: TypstSaveCore): string {
	const legacy = legacyWidth(node);
	const optsStr = legacy ? optionsWithWidth(node, legacy) : imageOptions(node);
	const opts = optsStr ? `, ${optsStr}` : '';
	const img = wrapInCrop(`image(${typStr(String(node.attrs.src ?? ''))}${opts})`, (node.attrs.crop as TypstCrop | null) ?? null);
	const showCaption = node.attrs.showCaption !== false;
	const caption = showCaption ? core.bracketed(node) : '';
	const label = core.label(node);
	const written = figureSource(
		node.attrs.typFigure,
		{ body: img, caption: showCaption ? captionValue(node, core.bracketed) : null, label },
		core.fileIndent(node, ctx)
	);
	if (written != null) return written + '\n\n';
	if (node.attrs.numbered === false && !caption) return `#${img}${label}\n\n`;
	return `#figure(${img}${showCaption ? `, caption: [${caption}]` : ''})${label}\n\n`;
}
