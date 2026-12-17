import { setSessionLaunchModel } from './sessionMetadata';
import type { CatalogEffort } from './ui/box/reasoningEffortOptions';

export type ModelSelection = { provider: string | null; model: string | null; reasoningEffort: string | null };
type SessionSelector = (id: string, selection: Partial<ModelSelection>) => Promise<{ selected: ModelSelection }>;
export type ModelEntry = { provider: string; id: string; name: string; contextWindow: number | null; efforts: CatalogEffort[] | null };
export type NativeSessionApi = {
	modelCatalog?: () => Promise<{
		default: ModelSelection;
		groups?: Array<{
			id: string;
			name?: string;
			models?: Array<{ id: string; name?: string; reasoning?: { efforts?: CatalogEffort[]; defaultEffort?: string } }>;
		}>;
	}>;
	selectModel?: SessionSelector;
};

const GROUP_VISIBLE = 8;

export function modelOptionGroups(models: ModelEntry[], current?: ModelSelection | null) {
	const byProvider = new Map<string, ModelEntry[]>();
	for (const model of models) {
		if (!byProvider.has(model.provider)) byProvider.set(model.provider, []);
		byProvider.get(model.provider)!.push(model);
	}
	return [...byProvider.entries()].map(([provider, list]) => {
		function option(model: ModelEntry) {
			return {
				value: `${model.provider}::${model.id}`,
				label: model.name,
				checked: current?.provider === model.provider && current?.model === model.id
			};
		}
		const visible = list.slice(0, GROUP_VISIBLE).map(option);
		const rest = list.slice(GROUP_VISIBLE).map(option);
		return {
			label: `${provider}${list.length > GROUP_VISIBLE ? `（${list.length}）` : ''}`,
			options: visible,
			...(rest.length ? { more: { label: '更多模型', options: rest } } : {})
		};
	});
}

export async function updateSessionModel(options: {
	current: ModelSelection;
	patch: Partial<ModelSelection>;
	sessionId?: string | null;
	launched?: boolean;
	selectSessionModel?: SessionSelector;
}): Promise<ModelSelection | undefined> {
	const api = (
		window as unknown as {
			texpileAgent?: { setModel?: (selection: Partial<ModelSelection>) => Promise<{ current?: ModelSelection }> };
		}
	).texpileAgent;
	const next = { ...options.current, ...options.patch };
	try {
		if (options.selectSessionModel && options.sessionId) {
			if (options.launched) {
				if (!api?.setModel) return undefined;
				return (await api.setModel(next))?.current ?? next;
			}
			const selected = (await options.selectSessionModel(options.sessionId, options.patch))?.selected ?? next;
			setSessionLaunchModel(options.sessionId, {
				agent: selected.provider,
				model: selected.model,
				reasoningEffort: selected.reasoningEffort ?? null
			});
			return selected;
		}
		if (!api?.setModel) return undefined;
		return (await api.setModel(options.patch))?.current;
	} catch {
		return undefined;
	}
}
