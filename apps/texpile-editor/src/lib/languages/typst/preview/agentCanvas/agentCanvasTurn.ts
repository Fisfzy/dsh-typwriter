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
import { startTempRegionEdit, usesTempAgent } from '$lib/ai/regionEdit';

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

/** the throwaway agent's brief: the file and line range (the panel's file://#L form) with the instruction, the exact
 *  characters and the quoted source when the visual editor selected them, and the limits it has to keep to */
export function buildRegionPrompt(r: RegionPayload, intent: string): string {
	const uri = `file://${r.file.replace(/\\/g, '/')}#L${r.fromLine}:${r.toLine}`;
	const via = r.fromChar !== undefined ? '视觉划选' : '预览框选';
	const lines = [`[AG-EDIT] ${uri}`, `[方式] ${via}`, `[意图] ${intent.trim()}`];
	if (r.fromChar !== undefined && r.toChar !== undefined) {
		lines.push(`[字符范围] 上述行内第 ${r.fromChar}..${r.toChar} 个字符（0 基，左闭右开）`);
	}
	if (r.quote) {
		lines.push('[选中原文]', '<<<', r.quote, '>>>');
	}
	lines.push(
		r.fromChar !== undefined
			? '只允许替换 <<< >>> 内的这段字符；即使选中的只是一整个标题或段落的一小部分，也不要重写整行/整段。'
			: '只允许修改上述行范围内的源码：不要新增原文没有的信息、解释或修饰；不要重写标题/图注/表格/公式（除非意图明确要求）。',
		'选中原文和上下文已经给出：不要调用 read/grep 重新读取该文件；直接调用一次 edit 完成修改，不要额外验证或重复读取，以便尽快返回。',
		'不得编辑该文件范围外的内容，也不得改动其他文件。若意图必须涉及范围外改动，或删除/新增 <label> 需要修 @ref 引用，不要直接改，也不要在本轮调用提问/等待确认的工具；直接在回复正文说明需要改哪里，等用户下一条消息确认。唯一例外是删除引用后为保持可编译必须做的最小 @ref 修复。',
		'意图不明确时按最小、最保守的改动执行，并在回复里说明你的假设；不要调用 ask_user_question 等提问工具。'
	);
	return lines.join('\n');
}

export async function sendRegionEdit(region: RegionPayload, intent: string, highlight?: AgentRegionRect): Promise<void> {
	if (!aiRunPermitted()) throw new Error(m.main_err_ai_disabled());
	if (!intent.trim()) throw new Error(m.canvas_err_intent_required());
	if (running || pendingPaperEdit.current) throw new Error(m.canvas_err_edit_pending());
	const root = workspaceRoot.current;
	// Orca 宿主：默认交给单独的临时 AGENT（论文文件夹的工作区里启动，确认保留/回退后销毁），
	// 不占用 AGENT 面板里的对话，也不走下面的「先审阅再应用」；进度与确认都在右下角的提示里。
	// 「AI 助手 › 圈选编辑」改成另一种方式时，才走下面的审阅流程
	if (usesTempAgent()) {
		if (!root) throw new Error(m.canvas_err_no_workspace());
		if (highlight) beginAgentRegion('preview', highlight);
		try {
			await startTempRegionEdit(
				{ file: region.file, fromLine: region.fromLine, toLine: region.toLine, fromChar: region.fromChar, toChar: region.toChar, intent },
				buildRegionPrompt(region, intent),
				root
			);
		} catch (error) {
			if (highlight && agentRegion.current?.rect === highlight) finishAgentRegion('failed');
			throw error;
		}
		if (highlight && agentRegion.current?.rect === highlight && agentRegion.current.phase === 'working') finishAgentRegion('done');
		return;
	}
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
