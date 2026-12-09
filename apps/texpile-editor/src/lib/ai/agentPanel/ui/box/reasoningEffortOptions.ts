export type CatalogEffort = string | { id: string; name?: string };

const labels = new Map([
	['off', '关闭'],
	['minimal', '极简'],
	['low', '低'],
	['medium', '中'],
	['high', '高'],
	['max', '最高']
]);

export function reasoningEffortLabel(id: string): string {
	return labels.get(id) ?? id;
}

export function reasoningEffortOptions(efforts: readonly CatalogEffort[]): { value: string; label: string }[] {
	const options = new Map<string, string>();
	for (const effort of efforts) {
		const value = typeof effort === 'string' ? effort : effort?.id;
		if (typeof value !== 'string' || !value.trim() || options.has(value)) continue;
		const name = typeof effort === 'object' && effort ? effort.name : undefined;
		options.set(value, labels.get(value) ?? (typeof name === 'string' && name.trim() ? name : value));
	}
	return Array.from(options, ([value, label]) => ({ value, label }));
}
