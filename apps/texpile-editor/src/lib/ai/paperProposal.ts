import { contextAround } from './refinePrompt';

export type PaperRegion = {
	fromLine: number;
	toLine: number;
	fromChar?: number;
	toChar?: number;
	quote?: string;
};

export type PaperSpan = { from: number; to: number };

/** Convert source's one-based inclusive lines or zero-based UTF-16 offsets to an exact span. */
export function paperSpan(text: string, region: PaperRegion): PaperSpan | null {
	if (region.fromChar !== undefined || region.toChar !== undefined) {
		const { fromChar: from, toChar: to, quote } = region;
		if (from === undefined || to === undefined || !Number.isInteger(from) || !Number.isInteger(to)) return null;
		if (from < 0 || from >= to || to > text.length || text.slice(from, to) !== quote) return null;
		return { from, to };
	}

	const { fromLine, toLine } = region;
	if (!Number.isInteger(fromLine) || !Number.isInteger(toLine) || fromLine < 1 || toLine < fromLine) return null;
	let start = 0;
	let from = 0;
	for (let line = 1; line <= toLine; line++) {
		if (line === fromLine) from = start;
		const newline = text.indexOf('\n', start);
		if (line === toLine) {
			const to = newline === -1 ? text.length : newline;
			return from < to ? { from, to } : null;
		}
		if (newline === -1) return null;
		start = newline + 1;
	}
	return null;
}

export function paperProposalPrompt(text: string, span: PaperSpan, intent: string, path: string): string {
	return JSON.stringify({
		instruction: intent.trim(),
		format: /\.typ$/i.test(path) ? 'Typst' : 'LaTeX',
		selection: text.slice(span.from, span.to),
		...contextAround(text, span.from, span.to, [1500, 600])
	});
}

export const PAPER_PROPOSAL_SYSTEM = [
	'Revise only the selected source according to instruction. The before and after fields are read-only context.',
	'Make the smallest change that satisfies the author. Do not invent facts, values or citations.',
	'Preserve source syntax, indentation, citations and labels unless the instruction explicitly requests otherwise.',
	'Return only a JSON object with one key, "replacement", whose string value replaces the entire selection exactly.',
	'Use an empty string to delete the selection or return it unchanged if the request requires changes outside it.'
].join('\n');

export function paperReplacement(response: string): string | null {
	const trimmed = response.trim();
	const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
	try {
		const value: unknown = JSON.parse(fenced?.[1] ?? trimmed);
		if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || !('replacement' in value)) return null;
		return typeof value.replacement === 'string' ? value.replacement.replace(/\r\n?/g, '\n') : null;
	} catch {
		return null;
	}
}
