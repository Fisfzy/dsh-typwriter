import { describe, expect, it } from 'vitest';
import { paperProposalPrompt, paperReplacement, paperSpan } from '$lib/ai/paperProposal';

describe('paper proposals', () => {
	it('takes only the inclusive preview lines without consuming the following newline', () => {
		const text = '= Title\nFirst line\nSecond line\nNext paragraph';
		const span = paperSpan(text, { fromLine: 2, toLine: 3 })!;
		expect(text.slice(span.from, span.to)).toBe('First line\nSecond line');
		expect(JSON.parse(paperProposalPrompt(text, span, ' Condense ', '/paper/main.typ'))).toEqual({
			instruction: 'Condense',
			format: 'Typst',
			selection: 'First line\nSecond line',
			before: '= Title\n',
			after: '\nNext paragraph'
		});
		expect(paperSpan(text, { fromLine: 3, toLine: 30 })).toBeNull();
	});

	it('checks the exact selection instead of falling back to a broader line range', () => {
		const selection = { fromLine: 1, toLine: 1, fromChar: 3, toChar: 6, quote: '旧句。' };
		expect(paperSpan('😀 旧句。 End', selection)).toEqual({ from: 3, to: 6 });
		expect(paperSpan('😀 新句。 End', selection)).toBeNull();
		expect(paperSpan('😀 旧句。 End', { ...selection, toChar: undefined })).toBeNull();
	});

	it('accepts only a replacement string, including whitespace and an intentional deletion', () => {
		expect(paperReplacement('{"replacement":""}')).toBe('');
		expect(paperReplacement('```json\n{"replacement":"  new\\r\\ntext  "}\n```')).toBe('  new\ntext  ');
		expect(paperReplacement('{"replacement":"text","file":"/elsewhere"}')).toBeNull();
		expect(paperReplacement('{"replacement":null}')).toBeNull();
		expect(paperReplacement('Here is the replacement: {"replacement":"text"}')).toBeNull();
	});
});
