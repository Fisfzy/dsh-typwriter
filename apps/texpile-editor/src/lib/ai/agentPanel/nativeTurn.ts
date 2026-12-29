import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import type { PromptResult } from './agentPanel.types';

export type WireEvent = { type: string; seq: number; time: number } & Record<string, unknown>;
export type MessageLike = { role?: string; content?: Array<{ type?: string; text?: string }>; source?: { kind?: string; rpcId?: string } };

export function messageOf(event: WireEvent): MessageLike | null {
	const payload = event['data'];
	if (!payload || typeof payload !== 'object') return null;
	if ('message' in payload) return payload.message as MessageLike;
	return event.type === 'user/message' ? (payload as MessageLike) : null;
}

export function failure(error: string): PromptResult {
	return { ok: false, error, stopReason: 'error', changes: [] };
}

export function cancelled(): PromptResult {
	return { ok: true, stopReason: 'cancelled', changes: [] };
}

type TurnData = {
	turn?: number;
	requestId?: string;
	reason?: { kind?: string; error?: { message?: string } };
	error?: { message?: string } | string;
};

function terminalResult(type: string, payload?: TurnData): PromptResult | undefined {
	if (type === 'turn/aborted' || (type === 'turn/end' && payload?.reason?.kind === 'aborted')) return cancelled();
	if (type === 'turn/error' || (type === 'turn/end' && payload?.reason?.kind === 'error')) {
		const raw = payload?.reason?.error?.message || (typeof payload?.error === 'string' ? payload.error : payload?.error?.message);
		return failure(localizeMainError(raw, m.agent_turn_failed()));
	}
	if (type !== 'turn/end') return undefined;
	switch (payload?.reason?.kind) {
		case 'blocked':
			return failure(m.agent_turn_blocked());
		case 'interrupted':
			return failure(m.agent_turn_interrupted());
		case 'max-tokens':
			return { ok: true, stopReason: 'max_tokens', changes: [] };
		default:
			return { ok: true, stopReason: 'end_turn', changes: [] };
	}
}

type TrackedNativePrompt = {
	requestId: string;
	turn?: number;
	inboxIndex?: number;
};

export class NativeTurnTracker {
	private activeTurn?: number;
	private prompt: TrackedNativePrompt | null = null;

	track(requestId: string): void {
		this.prompt = { requestId };
	}

	clear(): void {
		this.prompt = null;
	}

	reset(): void {
		this.clear();
		this.activeTurn = undefined;
	}

	observe(event: WireEvent, live: boolean): PromptResult | undefined {
		const payload = event['data'] as TurnData | undefined;
		if (event.type === 'turn/start') this.activeTurn = payload?.turn;
		const prompt = this.prompt;
		if (prompt && event.type === 'user/message' && messageOf(event)?.source?.rpcId === prompt.requestId) {
			prompt.turn = payload?.turn ?? this.activeTurn;
		}
		// DSH claims the queued input before pre-step, which can fail before user/message is written.
		if (prompt && event.type === 'agent/inbox/spliced') {
			const splice = event['data'] as {
				target: string;
				start: number;
				removedCount?: number;
				inserted: MessageLike[];
				outcome?: string;
			};
			if (splice?.target === 'next-turn') {
				const removed = splice.removedCount ?? 0;
				const index = prompt.inboxIndex;
				if (index !== undefined && index >= splice.start) {
					if (index < splice.start + removed) {
						prompt.inboxIndex = undefined;
						if (splice.outcome === 'canceled') return cancelled();
						prompt.turn = this.activeTurn;
					} else {
						prompt.inboxIndex = index - removed + splice.inserted.length;
					}
				}
				const inserted = splice.inserted.findIndex((message) => message.source?.rpcId === prompt.requestId);
				if (inserted >= 0) prompt.inboxIndex = splice.start + inserted;
			}
		}
		const result = terminalResult(event.type, payload);
		if (!result) return undefined;
		const turn = payload?.turn;
		const matches = payload?.requestId
			? payload.requestId === prompt?.requestId
			: turn !== undefined
				? turn === prompt?.turn
				: live && (this.activeTurn === undefined || this.activeTurn === prompt?.turn);
		if (turn === undefined || turn === this.activeTurn) this.activeTurn = undefined;
		return prompt && matches ? result : undefined;
	}
}
