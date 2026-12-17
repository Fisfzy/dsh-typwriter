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
	return !!agentHost.current && agentBridge()?.supportsPaperProposals === true;
}

export async function sendRegionEdit(region: RegionPayload, intent: string, highlight?: AgentRegionRect): Promise<void> {
	if (!intent.trim()) throw new Error('先写一句你想让 AI 做什么');
	if (running || pendingPaperEdit.current) throw new Error('请先处理上一条修改建议');
	const root = workspaceRoot.current;
	const host = agentHost.current;
	const bridge = agentBridge();
	if (!root || !host || !bridge?.supportsPaperProposals) throw new Error('当前工作区不支持 AGENT 修改建议');
	const { file, fromLine, toLine } = region;
	const rel = relativeInside(root, file);
	if (!rel || !/\.typ$/i.test(file)) throw new Error('只能为工作区内的 Typst 文件生成修改建议');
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
		title: '正在生成修改建议…',
		duration: Infinity,
		action: { label: '取消', onClick: () => bridge.cancel(id) }
	});
	try {
		if (!(await sameTarget(root, rel))) throw new Error('目标文件已移动或不在工作区内');
		const snapshot = host.paperText(file) ?? toLf(await fileService.readText(file));
		if (!isCurrent()) return;
		const span = paperSpan(snapshot, region);
		if (!span || (region.source !== undefined && region.source !== snapshot)) throw new Error('选区已变化，请重新选择');
		const before = snapshot.slice(span.from, span.to);
		if (!before.trim()) throw new Error('请选择有内容的区域');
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
			throw new Error(result.error);
		}
		const after = paperReplacement(result.text);
		if (after === null) throw new Error('AGENT 没有返回有效的修改建议，请重试');
		if (before === after) {
			toaster.info({ title: 'AGENT 没有建议修改', duration: 5000 });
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
