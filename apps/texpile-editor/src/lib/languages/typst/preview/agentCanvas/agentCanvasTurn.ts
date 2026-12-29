import { agentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { agentBridge } from '$lib/ai/selectionRefiner';
import { agentRegion, beginAgentRegion, finishAgentRegion, type AgentRegionRect } from '$lib/ai/agentRegion.svelte';
import { PAPER_PROPOSAL_SYSTEM, paperProposalPrompt, paperReplacement, paperSpan, type PaperRegion } from '$lib/ai/paperProposal';
import { fileService } from '$lib/files/service/fileService';
import { toaster } from '$lib/modals/toaster-svelte';
import { box } from '$lib/runes/box.svelte';
import { toLf } from '$lib/workspace/edits/lineEndings';
import { joinPath, relativeInside, samePath } from '$lib/workspace/fileSystem';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { settings } from '$lib/settings';
import { aiRunPermitted } from '$lib/ai/aiPermission.svelte';
import { paperProposalCapabilityReady } from './paperProposalCapability.svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainResultError } from '$lib/i18n/mainErrorText';

export type RegionPayload = PaperRegion & { file: string; source?: string };

type PendingEdit = {
	file: string;
	fromLine: number;
	toLine: number;
	intent: string;
	before: string;
	after: string;
	isCurrent(): boolean;
	accept(): Promise<boolean>;
};

export const pendingPaperEdit = box<PendingEdit | null>(null);
let running = false;

export function canProposePaperEdit(): boolean {
	return paperProposalCapabilityReady();
}

export async function sendRegionEdit(region: RegionPayload, intent: string, highlight?: AgentRegionRect): Promise<void> {
	if (!aiRunPermitted()) throw new Error(m.main_err_ai_disabled());
	if (!intent.trim()) throw new Error(m.canvas_err_intent_required());
	if (running || pendingPaperEdit.current) throw new Error(m.canvas_err_edit_pending());
	const root = workspaceRoot.current;
	const host = agentHost.current;
	const bridge = agentBridge();
	if (!root || !host || !bridge || (!bridge.supportsPaperProposals && !paperProposalCapabilityReady()))
		throw new Error(m.canvas_err_proposals_unsupported());
	const { file, fromLine, toLine } = region;
	const rel = relativeInside(root, file);
	if (!rel || !/\.typ$/i.test(file)) throw new Error(m.canvas_err_proposal_typst_only());
	function isCurrent(): boolean {
		return workspaceRoot.current === root && agentHost.current === host;
	}
	async function sameTarget(base: string, path: string): Promise<boolean> {
		const real = await fileService.realRelative(base, path);
		return !!real && samePath(file, joinPath(base, real)) && isCurrent();
	}
	const id = crypto.randomUUID();
	running = true;
	if (highlight) beginAgentRegion('preview', highlight);
	const toast = toaster.create({
		type: 'loading',
		title: m.canvas_proposal_loading(),
		duration: Infinity,
		action: { label: m.ai_refine_cancel(), onClick: () => bridge.cancel(id) }
	});
	try {
		if (!(await sameTarget(root, rel))) throw new Error(m.canvas_err_target_moved());
		const snapshot = host.paperText(file) ?? toLf(await fileService.readText(file));
		if (!isCurrent()) return;
		const span = paperSpan(snapshot, region);
		if (!span || (region.source !== undefined && region.source !== snapshot)) throw new Error(m.canvas_err_selection_changed());
		const before = snapshot.slice(span.from, span.to);
		if (!before.trim()) throw new Error(m.canvas_err_selection_empty());
		const result = await bridge.run(
			id,
			paperProposalPrompt(snapshot, span, intent, file),
			PAPER_PROPOSAL_SYSTEM,
			'dsh',
			settings.current.selectionEditModel
		);
		if (!isCurrent()) return;
		if (!result.ok) {
			if (result.cancelled) return;
			throw new Error(localizeMainResultError(result, m.canvas_err_proposal_invalid()));
		}
		const after = paperReplacement(result.text);
		if (after === null) throw new Error(m.canvas_err_proposal_invalid());
		if (before === after) {
			toaster.info({ title: m.canvas_no_suggested_change(), duration: 5000 });
			return;
		}
		const next = snapshot.slice(0, span.from) + after + snapshot.slice(span.to);
		pendingPaperEdit.current = {
			file: rel,
			fromLine,
			toLine,
			intent,
			before,
			after,
			isCurrent,
			accept: async () => (await sameTarget(root, rel)) && host.applyPaperProposal(file, snapshot, next, isCurrent)
		};
	} catch (error) {
		if (highlight && agentRegion.current?.rect === highlight) finishAgentRegion('failed');
		throw error;
	} finally {
		toaster.dismiss(toast);
		if (highlight && agentRegion.current?.rect === highlight && agentRegion.current.phase === 'working') finishAgentRegion('done');
		running = false;
	}
}
