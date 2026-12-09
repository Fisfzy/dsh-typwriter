import { describe, expect, it } from 'vitest';
import { reasoningEffortOptions } from '$lib/ai/agentPanel/ui/box/reasoningEffortOptions';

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
			{ value: 'off', label: '关闭' },
			{ value: 'low', label: '低' },
			{ value: 'high', label: '高' },
			{ value: 'max', label: '最高' }
		]);
	});

	it('supports the standalone string catalog and preserves provider-specific names', () => {
		expect(reasoningEffortOptions(['minimal', 'medium', { id: 'adaptive', name: 'Adaptive' }, 'adaptive', { id: '' }])).toEqual([
			{ value: 'minimal', label: '极简' },
			{ value: 'medium', label: '中' },
			{ value: 'adaptive', label: 'Adaptive' }
		]);
	});
});
