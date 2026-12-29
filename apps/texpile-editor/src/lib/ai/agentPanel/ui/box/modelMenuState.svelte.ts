// Model / reasoning-effort menu state for AgentPromptBox. Capabilities follow the running session
// identity: native DSH uses its catalog, DSH ACP only fills configOptions gaps, other ACP never touches DSH.
import { untrack } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import { modelCapability, modelOptionGroups, updateSessionModel } from '../../sessionModel';
import type { ModelCapability, ModelEntry, ModelSelection as ModelSel, NativeSessionApi } from '../../sessionModel';
import { reasoningEffortLabel, reasoningEffortOptions, type CatalogEffort } from './reasoningEffortOptions';
import type { ChatInfo, ConfigOption, PanelAgent } from '../../agentPanel.types';

type ModelInfoResult = { ok?: boolean; models?: ModelEntry[]; current?: ModelSel; efforts?: CatalogEffort[]; error?: string };

type ModelMenuOptions = {
	nativeSession: () => NativeSessionApi | undefined;
	currentChat: () => ChatInfo | undefined;
	sessionId: () => string | null;
	config: () => ConfigOption[];
	agent: () => PanelAgent | null;
	native: () => boolean;
};

const EMPTY_SELECTION: ModelSel = { provider: null, model: null, reasoningEffort: null };

export class ModelMenuState {
	modelData = $state<{ models: ModelEntry[]; current: ModelSel; efforts: CatalogEffort[] } | null>(null);
	modelError = $state('');
	catalogFailed = $state(false);
	loading = $state(false);
	switching = $state(false);
	private loadKey = '';
	private loadGen = 0;
	private writeChain: Promise<void> = Promise.resolve();
	private pendingWrites = 0;

	constructor(private opts: ModelMenuOptions) {}

	get capability(): ModelCapability {
		return modelCapability(this.opts.agent(), this.opts.native(), this.opts.config());
	}

	async loadAgentModelInfo(current?: ModelSel, gen = this.loadGen): Promise<boolean> {
		if (!this.capability.canLoadDshCatalog) return false;
		const load = (window as unknown as { texpileAgent?: { modelInfo?: () => Promise<ModelInfoResult> } }).texpileAgent?.modelInfo;
		if (!load) {
			if (gen === this.loadGen) {
				this.modelError = m.agent_model_catalog_api_missing();
				this.catalogFailed = true;
			}
			return false;
		}
		const result = await load().catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
		if (gen !== this.loadGen || !this.capability.canLoadDshCatalog) return false;
		if (!result || result.ok === false || !Array.isArray(result.models)) {
			this.modelError = localizeMainError(result?.error, m.agent_model_catalog_load_failed());
			this.catalogFailed = true;
			return false;
		}
		this.modelData = {
			models: result.models,
			current: current ?? result.current ?? { ...EMPTY_SELECTION },
			efforts: result.efforts ?? []
		};
		this.modelError = '';
		this.catalogFailed = false;
		return true;
	}

	watch(): void {
		this.opts.agent();
		this.opts.native();
		this.opts.sessionId();
		this.opts.config();
		untrack(() => this.load());
	}

	load(force = false): void {
		const cap = this.capability;
		const key = `${cap.kind}|${this.opts.sessionId() ?? ''}|${cap.hasAcpModel}:${cap.hasAcpEffort}`;
		if (key !== this.loadKey || force) {
			this.loadKey = key;
			this.loadGen += 1;
			this.modelData = null;
			this.modelError = '';
			this.catalogFailed = false;
			this.loading = false;
		}
		if (!cap.canLoadDshCatalog || this.loading || this.modelData || (this.catalogFailed && !force)) return;
		const gen = this.loadGen;
		this.loading = true;
		void this.loadCatalog(gen, force);
	}

	private async loadCatalog(gen: number, force: boolean): Promise<void> {
		try {
			const nativeSession = this.opts.nativeSession();
			if (this.capability.kind === 'dsh-acp' && this.hasHostModelInfo()) {
				await this.loadAgentModelInfo(undefined, gen);
				return;
			}
			if (nativeSession?.modelCatalog) {
				const c = await nativeSession.modelCatalog();
				if (gen !== this.loadGen) return;
				const models: ModelEntry[] = [];
				for (const g of c.groups ?? []) {
					for (const m of g.models ?? []) {
						models.push({
							provider: g.id,
							id: m.id,
							name: m.name || m.id,
							contextWindow: null,
							efforts: m.reasoning?.efforts ? [...m.reasoning.efforts] : null
						});
					}
				}
				const current = c.default ?? { ...EMPTY_SELECTION };
				if (models.length) {
					this.modelData = { models, current, efforts: [] };
					return;
				}
				await this.loadAgentModelInfo(current, gen);
				return;
			}
			await this.loadAgentModelInfo(undefined, gen);
		} catch (e) {
			if (gen !== this.loadGen) return;
			const ok = await this.loadAgentModelInfo(undefined, gen);
			if (!ok && gen === this.loadGen) {
				this.modelError = e instanceof Error ? e.message : String(e);
				this.catalogFailed = true;
			}
		} finally {
			if (gen === this.loadGen) this.loading = false;
		}
		if (!force && gen === this.loadGen && this.modelError) this.catalogFailed = true;
	}

	private hasHostModelInfo(): boolean {
		return !!(window as unknown as { texpileAgent?: { modelInfo?: unknown } }).texpileAgent?.modelInfo;
	}

	reload(): void {
		this.load(true);
	}

	async applyModel(patch: Partial<ModelSel>): Promise<void> {
		const cap = this.capability;
		const wantsModel = patch.provider !== undefined || patch.model !== undefined;
		const wantsEffort = 'reasoningEffort' in patch;
		if (!cap.showModelMenu && wantsModel) {
			this.modelError = m.agent_model_managed_by_acp();
			return;
		}
		if (!cap.showEffortMenu && wantsEffort) {
			this.modelError = m.agent_model_effort_managed_by_acp();
			return;
		}
		if (cap.kind !== 'native-dsh' && cap.kind !== 'dsh-acp') {
			this.modelError = m.agent_model_agent_no_dsh_default();
			return;
		}
		if (!this.modelData) return;
		const gen = this.loadGen;
		this.pendingWrites += 1;
		this.switching = true;
		this.modelError = '';
		const task = this.writeChain.then(async () => {
			if (gen !== this.loadGen || !this.modelData) return;
			const current = this.modelData.current;
			const r = await updateSessionModel({
				agent: this.opts.agent(),
				native: this.opts.native(),
				current,
				patch,
				hasAcpModel: this.capability.hasAcpModel,
				hasAcpEffort: this.capability.hasAcpEffort,
				sessionId: this.opts.sessionId(),
				launched: this.opts.currentChat()?.launched,
				selectSessionModel: this.opts.native() ? this.opts.nativeSession()?.selectModel : undefined
			});
			if (gen !== this.loadGen || !this.modelData) return;
			if (r.ok) this.modelData = { ...this.modelData, current: r.current };
			else this.modelError = r.error;
		});
		this.writeChain = task.then(
			() => undefined,
			() => undefined
		);
		try {
			await task;
		} catch (e) {
			if (gen === this.loadGen) this.modelError = e instanceof Error ? e.message : String(e);
		} finally {
			this.pendingWrites -= 1;
			this.switching = this.pendingWrites > 0;
		}
	}

	get acpModelOwns(): boolean {
		return this.capability.hasAcpModel;
	}
	get acpEffortOwns(): boolean {
		return this.capability.hasAcpEffort;
	}
	get showModelMenu(): boolean {
		return this.capability.showModelMenu;
	}
	get showEffortMenu(): boolean {
		return this.capability.showEffortMenu;
	}
	get modelGroups() {
		return modelOptionGroups(this.modelData?.models ?? [], this.modelData?.current);
	}
	get currentEfforts() {
		const cur = this.modelData?.current;
		const m = this.modelData?.models.find((x) => x.provider === cur?.provider && x.id === cur?.model);
		return reasoningEffortOptions(m?.efforts ?? this.modelData?.efforts ?? []);
	}
	get effortGroups() {
		const cur = this.modelData?.current.reasoningEffort ?? null;
		return [
			{
				label: m.agent_model_effort_group(),
				options: [
					{ value: '', label: m.agent_model_effort_default(), checked: cur === null },
					...this.currentEfforts.map((option) => ({ ...option, checked: cur === option.value }))
				]
			}
		];
	}
	get currentModelLabel(): string {
		const cur = this.modelData?.current;
		if (!cur?.provider) return m.prefs_ai_model();
		if (!cur.model || cur.model === 'default') return cur.provider;
		const name = this.modelData?.models.find((model) => model.provider === cur.provider && model.id === cur.model)?.name ?? cur.model;
		return `${cur.provider} · ${name}`;
	}
	get currentEffortLabel(): string {
		const e = this.modelData?.current.reasoningEffort;
		const effort = e
			? (this.currentEfforts.find((option) => option.value === e)?.label ?? reasoningEffortLabel(e))
			: m.prefs_ai_model_default();
		return m.agent_model_current_effort({ effort });
	}
	get chatRunsOn(): string {
		const chat = this.opts.currentChat();
		const current = this.modelData?.current;
		if (!chat?.launched || !current?.provider) return '';
		if (!this.showModelMenu && !this.showEffortMenu) return '';
		if (!chat.agent) return m.agent_model_chat_launch_unrecorded();
		const chatModel = chat.model && chat.model !== 'default' ? chat.model : null;
		const currentModel = current.model && current.model !== 'default' ? current.model : null;
		if (
			chat.agent === current.provider &&
			chatModel === currentModel &&
			(chat.reasoningEffort ?? null) === (current.reasoningEffort ?? null)
		)
			return '';
		const name = chatModel
			? (this.modelData?.models.find((model) => model.provider === chat.agent && model.id === chatModel)?.name ?? chatModel)
			: m.agent_model_default_name();
		return m.agent_model_chat_still_uses({ agent: chat.agent, name });
	}
}
