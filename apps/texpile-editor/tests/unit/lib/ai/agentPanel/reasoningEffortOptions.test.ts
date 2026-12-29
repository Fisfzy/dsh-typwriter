import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { reasoningEffortLabel, reasoningEffortOptions } from '$lib/ai/agentPanel/ui/box/reasoningEffortOptions';

afterEach(() => {
	setLocale('en', { reload: false });
});

describe('reasoningEffortOptions', () => {
	it('translates native DSH catalog labels without changing the values sent back to DSH', () => {
		expect(
			reasoningEffortOptions([
				{ id: 'off', name: 'Off' },
				{ id: 'low', name: 'Low' },
				{ id: 'high', name: 'High' },
				{ id: 'max', name: 'Max' }
			])
		).toEqual([
			{ value: 'off', label: 'Off' },
			{ value: 'low', label: 'Low' },
			{ value: 'high', label: 'High' },
			{ value: 'max', label: 'Maximum' }
		]);
	});

	it('supports the standalone string catalog and preserves provider-specific names', () => {
		expect(reasoningEffortOptions(['minimal', 'medium', { id: 'adaptive', name: 'Adaptive' }, 'adaptive', { id: '' }])).toEqual([
			{ value: 'minimal', label: 'Minimal' },
			{ value: 'medium', label: 'Medium' },
			{ value: 'adaptive', label: 'Adaptive' }
		]);
	});

	it('evaluates labels at call time when switching between en, zh-Hans and zh-Hant', () => {
		const catalog = ['off', 'minimal', 'low', 'medium', 'high', 'max'] as const;
		expect(reasoningEffortOptions(catalog).map((o) => o.label)).toEqual(['Off', 'Minimal', 'Low', 'Medium', 'High', 'Maximum']);

		setLocale('zh-Hans', { reload: false });
		expect(reasoningEffortOptions(catalog).map((o) => o.label)).toEqual(['关闭', '极简', '低', '中', '高', '最高']);
		expect(reasoningEffortLabel('off')).toBe('关闭');

		setLocale('zh-Hant', { reload: false });
		expect(reasoningEffortOptions(catalog).map((o) => o.label)).toEqual(['關閉', '極簡', '低', '中', '高', '最高']);
		expect(reasoningEffortLabel('max')).toBe('最高');

		setLocale('en', { reload: false });
		expect(reasoningEffortLabel('minimal')).toBe('Minimal');
	});

	it('keeps catalog names verbatim for unknown effort ids in any locale', () => {
		setLocale('zh-Hans', { reload: false });
		expect(reasoningEffortOptions([{ id: 'custom-effort', name: 'Provider Effort' }])).toEqual([
			{ value: 'custom-effort', label: 'Provider Effort' }
		]);
	});
});
