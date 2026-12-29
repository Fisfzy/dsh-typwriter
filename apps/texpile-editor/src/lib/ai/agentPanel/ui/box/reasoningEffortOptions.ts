import { m } from '$lib/paraglide/messages';

export type CatalogEffort = string | { id: string; name?: string };

function labelForKnown(id: string): string | undefined {
	switch (id) {
		case 'off':
			return m.agent_effort_off();
		case 'minimal':
			return m.agent_effort_minimal();
		case 'low':
			return m.agent_effort_low();
		case 'medium':
			return m.agent_effort_medium();
		case 'high':
			return m.agent_effort_high();
		case 'max':
			return m.agent_effort_max();
		default:
			return undefined;
	}
}

export function reasoningEffortLabel(id: string): string {
	return labelForKnown(id) ?? id;
}

export function reasoningEffortOptions(efforts: readonly CatalogEffort[]): { value: string; label: string }[] {
	const options = new Map<string, string>();
	for (const effort of efforts) {
		const value = typeof effort === 'string' ? effort : effort?.id;
		if (typeof value !== 'string' || !value.trim() || options.has(value)) continue;
		const name = typeof effort === 'object' && effort ? effort.name : undefined;
		options.set(value, labelForKnown(value) ?? (typeof name === 'string' && name.trim() ? name : value));
	}
	return Array.from(options, ([value, label]) => ({ value, label }));
}
