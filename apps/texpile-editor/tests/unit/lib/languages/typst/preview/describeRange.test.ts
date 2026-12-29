// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { describeRange } from '$lib/languages/typst/preview/agentCanvas/describeRange';

afterEach(() => {
	setLocale('en', { reload: false });
});

const doc = ['#set heading(numbering: "1.1")', '= Intro', '== Results', 'Some body text'].join('\n');

describe('describeRange localized titles', () => {
	it('labels a heading plus body and context body text in English', () => {
		setLocale('en', { reload: false });
		expect(describeRange(doc, 3, 4).title).toBe('Level 2 heading 1.1 "Results" + body text');
		expect(describeRange(doc, 4, 4).title).toBe('Body text under 1.1 Results');
		expect(describeRange('a\n\nb', 2, 2).title).toBe('Blank line');
	});

	it('labels range kinds in zh-Hans', () => {
		setLocale('zh-Hans', { reload: false });
		expect(describeRange(doc, 3, 4).title).toBe('第2级标题 1.1 "Results" + 正文');
		expect(describeRange(doc, 4, 4).title).toBe('正文（1.1 Results 下）');
		expect(describeRange('a\n\nb', 2, 2).title).toBe('空白行');
		expect(describeRange('$ x^2 $', 1, 1).title).toBe('公式');
	});

	it('labels range kinds in zh-Hant', () => {
		setLocale('zh-Hant', { reload: false });
		expect(describeRange(doc, 3, 4).title).toBe('第2級標題 1.1 "Results" + 正文');
		expect(describeRange(doc, 4, 4).title).toBe('正文（1.1 Results 下）');
		expect(describeRange('a\n\nb', 2, 2).title).toBe('空白行');
		expect(describeRange('$ x^2 $', 1, 1).title).toBe('公式');
	});
});
