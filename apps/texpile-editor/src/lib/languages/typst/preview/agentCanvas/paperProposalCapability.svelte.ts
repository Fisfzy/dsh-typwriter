// 圈选改稿能力的共享探测状态：两个入口（编辑器顶栏/预览工具条）复用同一个探测 Promise，
// 结果写回 $state 驱动按钮与原因/重试 UI。AI 关闭、revision 变化、宿主或工作区变化都会作废旧请求。
import { aiPermissionRevision, aiRunPermitted, onAiDisable } from '$lib/ai/aiPermission.svelte';
import { agentBridge } from '$lib/ai/selectionRefiner';
import { agentHost, type AgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { agentCanvas } from './agentCanvasState.svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import { regionEditTarget, usesTempAgent } from '$lib/ai/regionEdit';

export type PaperProposalCapabilityStatus = 'disabled' | 'idle' | 'probing' | 'ready' | 'unavailable';

export function paperProposalActionLabel(): string {
	return m.paper_proposal_action_label();
}

export function localizePaperProposalReason(reason: string): string {
	return localizeMainError(reason);
}

export const paperProposalCapability = $state({
	status: 'idle' as PaperProposalCapabilityStatus,
	reason: ''
});

type Bridge = NonNullable<ReturnType<typeof agentBridge>>;

type ProbeContext = {
	bridge: Bridge | undefined;
	host: AgentHost | null;
	root: string | null;
	revision: number;
	/** where Orca sends a selection edit: a throwaway agent of its own, or the review-first proposal */
	regionTarget: string;
};

let generation = 0;
let inFlight: { context: ProbeContext; promise: Promise<void> } | null = null;
let settled: ProbeContext | null = null;
let disabledApplied = false;

function currentContext(): ProbeContext {
	return {
		bridge: agentBridge(),
		host: agentHost.current,
		root: workspaceRoot.current,
		revision: aiPermissionRevision(),
		regionTarget: regionEditTarget()
	};
}

function sameContext(a: ProbeContext, b: ProbeContext): boolean {
	return (
		a.bridge === b.bridge &&
		a.host === b.host &&
		a.root === b.root &&
		a.revision === b.revision &&
		a.regionTarget === b.regionTarget
	);
}

function applyDisabled(): void {
	paperProposalCapability.status = 'disabled';
	paperProposalCapability.reason = '';
	agentCanvas.armed = false;
}

function applyUnavailable(reason: string, context: ProbeContext): void {
	paperProposalCapability.status = 'unavailable';
	paperProposalCapability.reason = reason || m.paper_proposal_reason_unsupported();
	settled = context;
	agentCanvas.armed = false;
}

export function invalidatePaperProposalProbe(): void {
	generation += 1;
	inFlight = null;
	settled = null;
	if (!aiRunPermitted()) {
		disabledApplied = true;
		applyDisabled();
		return;
	}
	disabledApplied = false;
	paperProposalCapability.status = 'idle';
	paperProposalCapability.reason = '';
}

export function probePaperProposalCapability(options?: { force?: boolean }): Promise<void> {
	if (!aiRunPermitted()) {
		disabledApplied = true;
		inFlight = null;
		settled = null;
		generation += 1;
		applyDisabled();
		return Promise.resolve();
	}
	disabledApplied = false;
	if (options?.force) {
		generation += 1;
		inFlight = null;
		settled = null;
	}
	const context = currentContext();
	if (inFlight && sameContext(inFlight.context, context)) return inFlight.promise;
	if (settled && sameContext(settled, context)) return Promise.resolve();

	// Orca's throwaway agent edits the file itself and needs no proposal capability: with it picked, the action is
	// simply there, whatever the bridge says about proposals
	if (usesTempAgent()) {
		paperProposalCapability.status = 'ready';
		paperProposalCapability.reason = '';
		settled = context;
		return Promise.resolve();
	}

	const fn = context.bridge?.paperProposalStatus;
	if (typeof fn !== 'function' || !context.bridge) {
		// DSH / Orca 插件宿主只声明静态的 supportsPaperProposals，没有探测接口：这个声明本身就是能力
		// （探测出现之前的契约），照常放行，别把圈选改稿在插件宿主里误判成"不支持"
		if (context.bridge?.supportsPaperProposals === true) {
			paperProposalCapability.status = 'ready';
			paperProposalCapability.reason = '';
			settled = context;
			return Promise.resolve();
		}
		const reason = context.bridge ? m.paper_proposal_reason_no_probe_api() : m.paper_proposal_reason_no_api();
		applyUnavailable(reason, context);
		return Promise.resolve();
	}

	const gen = ++generation;
	paperProposalCapability.status = 'probing';
	paperProposalCapability.reason = '';

	const promise = (async () => {
		try {
			const result = await fn.call(context.bridge);
			if (gen !== generation) return;
			const now = currentContext();
			if (!aiRunPermitted() || !sameContext(context, now)) {
				invalidatePaperProposalProbe();
				if (aiRunPermitted()) void probePaperProposalCapability();
				return;
			}
			if (result && result.cancelled === true) {
				applyUnavailable(result.error?.trim() || m.paper_proposal_reason_probe_cancelled(), context);
				return;
			}
			if (result && result.ok === true) {
				paperProposalCapability.status = 'ready';
				paperProposalCapability.reason = '';
				settled = context;
			} else {
				applyUnavailable(result?.error?.trim() || m.paper_proposal_reason_unsupported(), context);
			}
		} catch (error) {
			if (gen !== generation) return;
			applyUnavailable(error instanceof Error ? error.message : String(error), context);
		} finally {
			if (gen === generation) inFlight = null;
		}
	})();
	inFlight = { context, promise };
	return promise;
}

export function retryPaperProposalProbe(): Promise<void> {
	return probePaperProposalCapability({ force: true });
}

export function paperProposalCapabilityReady(): boolean {
	if (!aiRunPermitted() || !agentHost.current || paperProposalCapability.status !== 'ready') return false;
	const context = currentContext();
	return settled !== null && sameContext(settled, context);
}

export function paperProposalTooltip(): string {
	const action = paperProposalActionLabel();
	switch (paperProposalCapability.status) {
		case 'ready':
			return action;
		case 'probing':
			return m.paper_proposal_tip_checking({ action });
		case 'disabled':
			return m.paper_proposal_tip_ai_off({ action });
		case 'unavailable':
			return m.paper_proposal_tip_unavailable({ action, reason: localizePaperProposalReason(paperProposalCapability.reason) });
		default:
			return m.paper_proposal_tip_idle({ action });
	}
}

onAiDisable(() => {
	invalidatePaperProposalProbe();
});

$effect.root(() => {
	$effect(() => {
		const permitted = aiRunPermitted();
		void aiPermissionRevision();
		void agentHost.current;
		void workspaceRoot.current;
		// a selection edit switched to or from Orca's throwaway agent is a different capability
		void regionEditTarget();
		if (!permitted) {
			if (!disabledApplied) {
				disabledApplied = true;
				invalidatePaperProposalProbe();
			}
			return;
		}
		if (disabledApplied) {
			disabledApplied = false;
			invalidatePaperProposalProbe();
		}
		void probePaperProposalCapability();
	});
});
