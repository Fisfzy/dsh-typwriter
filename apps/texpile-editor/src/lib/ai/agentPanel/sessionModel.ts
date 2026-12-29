import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import { setSessionLaunchModel } from './sessionMetadata';
import type { CatalogEffort } from './ui/box/reasoningEffortOptions';
import type { ConfigOption, PanelAgent } from './agentPanel.types';

export type ModelSelection = { provider: string | null; model: string | null; reasoningEffort: string | null };
/** what a host says of a pick on a launched chat (Orca): another agent continues in a new conversation, whose id
 *  comes along; the same agent's other model keeps this one, which goes on with the model it launched with */
export type LiveChatSwitch = {
	selected: ModelSelection;
	switchedAgentOnLiveSession?: boolean;
	newAgent?: string | null;
	nextSessionId?: string | null;
	keptLiveSession?: boolean;
	sessionModel?: ModelSelection;
};
type SessionSelector = (id: string, selection: Partial<ModelSelection>) => Promise<LiveChatSwitch>;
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

export type ModelMenuKind = 'native-dsh' | 'dsh-acp' | 'other-acp' | 'unknown';
export type ModelCapability = {
	kind: ModelMenuKind;
	hasAcpModel: boolean;
	hasAcpEffort: boolean;
	canLoadDshCatalog: boolean;
	showModelMenu: boolean;
	showEffortMenu: boolean;
};

export function hasAcpModelOption(config: ConfigOption[]): boolean {
	return config.some((option) => option.category === 'model' || (!option.category && option.id === 'model'));
}

export function hasAcpEffortOption(config: ConfigOption[]): boolean {
	return config.some((option) => option.category === 'thought_level' || (!option.category && option.id === 'thought_level'));
}

export function modelMenuKind(agent: PanelAgent | null | undefined, native: boolean): ModelMenuKind {
	if (native) return 'native-dsh';
	if (agent === 'dsh') return 'dsh-acp';
	return agent ? 'other-acp' : 'unknown';
}

export function modelCapability(agent: PanelAgent | null | undefined, native: boolean, config: ConfigOption[]): ModelCapability {
	const kind = modelMenuKind(agent, native);
	const hasAcpModel = kind === 'native-dsh' ? false : hasAcpModelOption(config);
	const hasAcpEffort = kind === 'native-dsh' ? false : hasAcpEffortOption(config);
	return {
		kind,
		hasAcpModel,
		hasAcpEffort,
		canLoadDshCatalog: kind === 'native-dsh' || (kind === 'dsh-acp' && (!hasAcpModel || !hasAcpEffort)),
		showModelMenu: kind === 'native-dsh' || (kind === 'dsh-acp' && !hasAcpModel),
		showEffortMenu: kind === 'native-dsh' || (kind === 'dsh-acp' && !hasAcpEffort)
	};
}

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
			label: `${provider}${list.length > GROUP_VISIBLE ? `(${list.length})` : ''}`,
			options: visible,
			...(rest.length ? { more: { label: m.agent_panel_more_models(), options: rest } } : {})
		};
	});
}

export type ModelUpdateResult =
	| ({ ok: true; current: ModelSelection } & Omit<LiveChatSwitch, 'selected'>)
	| { ok: false; error: string };

function patchFields(patch: Partial<ModelSelection>): { model: boolean; effort: boolean } {
	return { model: patch.provider !== undefined || patch.model !== undefined, effort: 'reasoningEffort' in patch };
}

export async function updateSessionModel(options: {
	agent?: PanelAgent | null;
	native?: boolean;
	hasAcpModel?: boolean;
	hasAcpEffort?: boolean;
	current: ModelSelection;
	patch: Partial<ModelSelection>;
	sessionId?: string | null;
	launched?: boolean;
	/** the host's selectModel takes a launched chat too, and says what became of it (Orca's does; DSH's changes the
	 *  chat's model, so there a launched chat keeps its own and only the default moves) */
	liveChatSelect?: boolean;
	selectSessionModel?: SessionSelector;
}): Promise<ModelUpdateResult> {
	const kind = modelMenuKind(options.agent, options.native === true);
	const wants = patchFields(options.patch);
	if (kind === 'unknown') return { ok: false, error: m.agent_model_agent_unconfirmed() };
	if (kind === 'other-acp') return { ok: false, error: m.agent_model_not_dsh() };
	if (kind === 'dsh-acp' && wants.model && options.hasAcpModel) return { ok: false, error: m.agent_model_managed_by_acp() };
	if (kind === 'dsh-acp' && wants.effort && options.hasAcpEffort) return { ok: false, error: m.agent_model_effort_managed_by_acp() };

	const patch: Partial<ModelSelection> = {};
	if (kind === 'native-dsh' || !options.hasAcpModel) {
		if (options.patch.provider !== undefined) patch.provider = options.patch.provider;
		if (options.patch.model !== undefined) patch.model = options.patch.model;
	}
	if ((kind === 'native-dsh' || !options.hasAcpEffort) && wants.effort) patch.reasoningEffort = options.patch.reasoningEffort ?? null;
	if (kind === 'dsh-acp' && Object.keys(patch).length === 0) return { ok: false, error: m.agent_model_no_editable_config() };

	const api = (
		window as unknown as {
			texpileAgent?: {
				setModel?: (selection: Partial<ModelSelection>) => Promise<{ ok?: boolean; current?: ModelSelection; error?: string }>;
			};
		}
	).texpileAgent;
	const next = { ...options.current, ...patch };
	try {
		if (kind === 'native-dsh' && options.selectSessionModel && options.sessionId && (!options.launched || options.liveChatSelect)) {
			const picked: Partial<LiveChatSwitch> | undefined = await options.selectSessionModel(options.sessionId, patch);
			const { selected, ...live } = picked ?? {};
			const current = selected ?? next;
			setSessionLaunchModel(options.sessionId, {
				agent: current.provider,
				model: current.model,
				reasoningEffort: current.reasoningEffort ?? null
			});
			return { ok: true, current, ...live };
		}
		if (!api?.setModel) return { ok: false, error: m.agent_model_set_unsupported() };
		const r = await api.setModel(next);
		if (!r || r.ok === false) return { ok: false, error: localizeMainError(r?.error, m.agent_model_switch_rejected()) };
		return { ok: true, current: r.current ? { ...next, ...r.current } : next };
	} catch (e) {
		return { ok: false, error: localizeMainError(e instanceof Error ? e.message : String(e)) };
	}
}

export function modelSwitchErrorText(name: string, reason: string): string {
	return m.agent_model_switch_failed({ name, error: localizeMainError(reason, reason) });
}
