import { configOptions } from './agentItems';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import type { AcpBridge } from './acpBridge';
import type { ConfigOption } from './agentPanel.types';

export type ConfigBridgeReply = void | { ok?: boolean; configOptions?: unknown[]; error?: string };

type QueuedCall = { value: string; resolve: () => void };

type ConfigWriteState = {
	confirmed: string;
	pending: string | null;
	queued: QueuedCall | null;
	running: boolean;
	generation: number;
	epoch: number;
};

export type ConfigWriteHooks = {
	setConfig(id: string, value: string): Promise<ConfigBridgeReply>;
	option(id: string): ConfigOption | undefined;
	epoch(): number;
	isActive(): boolean;
	applyOptions(next: ConfigOption[]): void;
	applyValue(id: string, value: string): void;
	onPending(pending: Record<string, string>): void;
	onError(id: string, reason: string | null): void;
};

function errorText(reason: unknown): string {
	return reason instanceof Error ? reason.message : String(reason);
}

export class ConfigWriteQueue {
	private states = new Map<string, ConfigWriteState>();
	private generation = 0;

	constructor(private hooks: ConfigWriteHooks) {}

	syncConfirmed(next: ConfigOption[]): void {
		for (const option of next) {
			const state = this.states.get(option.id);
			if (state) state.confirmed = option.currentValue;
		}
	}

	reset(): void {
		this.generation += 1;
		for (const state of this.states.values()) {
			state.queued?.resolve();
			state.queued = null;
		}
		this.states.clear();
		this.hooks.onPending({});
	}

	submit(id: string, value: string): Promise<void> {
		const option = this.hooks.option(id);
		if (!option) {
			this.hooks.onError(id, m.agent_model_config_unavailable());
			return Promise.resolve();
		}
		const generation = this.generation;
		const epoch = this.hooks.epoch();
		let state = this.states.get(id);
		if (!state || state.generation !== generation) {
			state = { confirmed: option.currentValue, pending: null, queued: null, running: false, generation, epoch };
			this.states.set(id, state);
		}
		state.queued?.resolve();
		const { promise, resolve } = Promise.withResolvers<void>();
		state.queued = { value, resolve };
		state.pending = value;
		this.emitPending();
		this.hooks.onError(id, null);
		if (!state.running) {
			state.running = true;
			void this.drain(id, state);
		}
		return promise;
	}

	private emitPending(): void {
		const pending: Record<string, string> = {};
		for (const [id, state] of this.states) if (state.pending !== null) pending[id] = state.pending;
		this.hooks.onPending(pending);
	}

	private stale(draft: ConfigWriteState): boolean {
		return draft.generation !== this.generation || draft.epoch !== this.hooks.epoch() || !this.hooks.isActive();
	}

	private finishStale(id: string, draft: ConfigWriteState): void {
		draft.queued?.resolve();
		draft.queued = null;
		draft.pending = null;
		draft.running = false;
		if (this.states.get(id) === draft) {
			this.states.delete(id);
			this.emitPending();
		}
	}

	private takeQueued(draft: ConfigWriteState): QueuedCall | null {
		const job = draft.queued;
		draft.queued = null;
		return job;
	}

	private async drain(id: string, draft: ConfigWriteState): Promise<void> {
		while (draft.queued) {
			if (this.stale(draft)) {
				this.finishStale(id, draft);
				return;
			}
			const job = this.takeQueued(draft)!;
			const name = this.hooks.option(id)?.name ?? id;
			try {
				const reply = await this.hooks.setConfig(id, job.value);
				if (this.stale(draft)) {
					job.resolve();
					this.finishStale(id, draft);
					return;
				}
				if (reply && typeof reply === 'object' && reply.ok === false) {
					if (Array.isArray(reply.configOptions)) this.applyOptions(configOptions(reply.configOptions), draft, id, null);
					else this.hooks.applyValue(id, draft.confirmed);
					this.hooks.onError(id, localizeMainError(reply.error, m.agent_model_request_rejected()));
				} else if (reply && typeof reply === 'object' && Array.isArray(reply.configOptions)) {
					const parsed = configOptions(reply.configOptions);
					this.applyOptions(parsed, draft, id, job.value);
					this.hooks.onError(id, null);
				} else {
					draft.confirmed = job.value;
					this.hooks.applyValue(id, job.value);
					this.hooks.onError(id, null);
				}
			} catch (error) {
				if (this.stale(draft)) {
					job.resolve();
					this.finishStale(id, draft);
					return;
				}
				this.hooks.applyValue(id, draft.confirmed);
				this.hooks.onError(id, localizeMainError(errorText(error), m.agent_model_option_switch_failed({ name })));
			}
			draft.pending = draft.queued?.value ?? null;
			this.emitPending();
			job.resolve();
		}
		draft.running = false;
		if (this.states.get(id) === draft) this.states.delete(id);
	}

	private applyOptions(parsed: ConfigOption[], draft: ConfigWriteState, id: string, fallback: string | null): void {
		this.hooks.applyOptions(parsed);
		const confirmed = parsed.find((option) => option.id === id)?.currentValue;
		draft.confirmed = confirmed ?? fallback ?? draft.confirmed;
	}
}

export type SessionConfigOwner = {
	bridge: () => AcpBridge | undefined;
	options: () => ConfigOption[];
	replaceOptions: (next: ConfigOption[]) => void;
	setOptionValue: (id: string, value: string) => void;
	epoch: () => number;
	permitted: () => boolean;
	pending: (pending: Record<string, string>) => void;
	errors: (id: string, reason: string | null) => void;
};

export function sessionConfigQueue(owner: SessionConfigOwner): ConfigWriteQueue {
	const queue = new ConfigWriteQueue({
		setConfig: (id, value) => {
			const target = owner.bridge();
			if (!target) throw new Error(m.agent_err_bridge_unavailable());
			return target.setConfig(id, value);
		},
		option: (id) => owner.options().find((o) => o.id === id),
		epoch: owner.epoch,
		isActive: owner.permitted,
		applyOptions: (next) => {
			owner.replaceOptions(next);
			queue.syncConfirmed(next);
		},
		applyValue: owner.setOptionValue,
		onPending: owner.pending,
		onError: owner.errors
	});
	return queue;
}
