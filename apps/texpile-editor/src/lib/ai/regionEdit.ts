// 圈选 → 单独的临时 AGENT（Typwriter-Orca 宿主）。
// 每次圈选在论文文件夹对应的 Orca 工作区里启动一个只做这一处修改的 Agent（模型按「AI 助手 › 圈选编辑」）；
// 它做完后先把改动拉回编辑器并检查有没有改出圈选范围，再由用户「确认保留」或「回退」，
// 选完宿主就把这个 Agent 关掉（终端连同进程一起关闭），不留在 Orca 的会话里，也不进 AGENT 面板。
import { toaster } from '$lib/modals/toaster-svelte';
import { agentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { fileService } from '$lib/files/service/fileService';
import { settings } from '$lib/settings';
import { outOfRange } from '$lib/ai/agentPanel/scopeGuard';
import { m } from '$lib/paraglide/messages';

export type RegionEditFile = { path: string; status: 'modified' | 'created' | 'deleted'; added: number; removed: number };

export type RegionEditStatus = {
	ok: boolean;
	error?: string;
	editId: string;
	state: 'working' | 'attention' | 'done' | 'failed';
	reason: 'agent-waiting' | 'terminal-prompt' | 'terminal-closed' | 'timeout' | null;
	agent: string;
	model: string | null;
	reasoningEffort: string | null;
	effortDropped: boolean;
	lastMessage: string | null;
	screen: string[] | null;
	files: RegionEditFile[];
	partial: boolean;
};

type RegionEditApi = {
	regionEdit(opts: { cwd: string; text: string }): Promise<RegionEditStatus>;
	regionEditStatus(editId: string): Promise<RegionEditStatus>;
	regionEditFinish(editId: string, keep: boolean): Promise<{ ok: boolean; error?: string; reverted?: string[] }>;
	regionEditOpen(editId: string): Promise<{ ok: boolean; error?: string }>;
};

/** 圈选在哪改：Orca 宿主支持时默认临时 AGENT；「AI 助手 › 圈选编辑」可改回发到当前对话 */
export type RegionEditTarget = 'temp' | 'chat';

export type RegionScope = {
	file: string;
	fromLine: number;
	toLine: number;
	fromChar?: number;
	toChar?: number;
	intent: string;
};

const TOAST_ID = 'typwriter-region-edit';
const POLL_MS = 1000;

function api(): RegionEditApi | null {
	const s = (globalThis as { texpileSession?: Partial<RegionEditApi> }).texpileSession;
	return s && typeof s.regionEdit === 'function' && typeof s.regionEditStatus === 'function' && typeof s.regionEditFinish === 'function'
		? (s as RegionEditApi)
		: null;
}

export function regionEditTarget(): RegionEditTarget {
	return (settings.current as Record<string, unknown>).regionEditTarget === 'chat' ? 'chat' : 'temp';
}

/** 这一处圈选是否走临时 AGENT：宿主得有这条通道，设置也没改成「当前对话」 */
export function usesTempAgent(): boolean {
	return api() !== null && regionEditTarget() === 'temp';
}

/** 一处在跑或等确认的圈选；closed / shown 随进度变，只经这里的方法改 */
class Pending {
	/** 已确认保留/回退（或取消）：之后的轮询结果、toast 关闭都不再理会 */
	closed = false;
	/** 右下角此刻挂着的是哪条提示（'' = 没挂）：同一状态不重复弹 */
	shown = '';
	constructor(
		readonly editId: string,
		readonly scope: RegionScope,
		readonly paperRoot: string,
		readonly before: string | null
	) {}

	close(): void {
		this.closed = true;
	}
	/** 宿主没办成（断连、重启）：留在原地，用户还能再点一次 */
	reopen(): void {
		this.closed = false;
	}
	markShown(key: string): void {
		this.shown = key;
	}
}

let pending: Pending | null = null;

/** 有一处圈选还在跑或等确认 */
export function regionEditBusy(): boolean {
	return pending !== null && !pending.closed;
}

function baseName(p: string): string {
	const parts = p.split(/[\\/]/);
	return parts[parts.length - 1] || p;
}

function where(scope: RegionScope): string {
	return `${baseName(scope.file)} L${scope.fromLine}–${scope.toLine}`;
}

function modelText(s: Pick<RegionEditStatus, 'agent' | 'model' | 'reasoningEffort'>): string {
	const model = s.model ? s.model : m.agent_model_default_name();
	return s.reasoningEffort ? `${s.agent} · ${model} · ${s.reasoningEffort}` : `${s.agent} · ${model}`;
}

function absolute(paperRoot: string, rel: string): string {
	const sep = paperRoot.includes('\\') ? '\\' : '/';
	return paperRoot.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep);
}

async function readDisk(path: string): Promise<string | null> {
	try {
		return await fileService.readText(path);
	} catch {
		return null;
	}
}

/** agent 写在磁盘上的改动拉回打开的缓冲（写同内容经 fileService 触发同步），编辑器与预览即刻可见 */
async function refreshBuffers(paths: string[]): Promise<void> {
	const host = agentHost.current;
	if (!host) return;
	for (const p of [...new Set(paths)]) {
		const disk = await readDisk(p);
		if (disk === null) continue;
		try {
			await host.writeText(p, disk);
		} catch {
			/* 单个文件刷新失败不拦整轮 */
		}
	}
}

/** 改动是否越出圈选：行范围之外，或有精确字符范围时改到了范围外的字符 */
export function scopeMessage(scope: RegionScope, before: string, after: string): string | null {
	const violation = outOfRange(before, after, scope.fromLine, scope.toLine);
	let charOut = false;
	const { fromChar, toChar } = scope;
	if (fromChar !== undefined && toChar !== undefined) {
		let p = 0;
		while (p < before.length && p < after.length && before[p] === after[p]) p++;
		let sfx = 0;
		while (sfx < before.length - p && sfx < after.length - p && before[before.length - 1 - sfx] === after[after.length - 1 - sfx]) sfx++;
		charOut = before !== after && (p < fromChar || before.length - sfx > toChar);
	}
	if (!violation && !charOut) return null;
	const name = baseName(scope.file);
	if (charOut) return m.region_edit_scope_chars({ file: name, from: String(fromChar), to: String(toChar) });
	const lo = Math.min(violation!.oldStart, violation!.oldEnd);
	const hi = Math.max(violation!.oldStart, violation!.oldEnd);
	const at = violation!.oldStart <= violation!.oldEnd ? `L${lo}–${hi}` : m.region_edit_scope_near({ line: violation!.newStart });
	return m.region_edit_scope_lines({ file: name, from: scope.fromLine, to: scope.toLine, at });
}

/** 高亮动效与可视化页的选区标记都在「一轮结束」时收起 */
function endTurn(editId: string, outcome: 'done' | 'failed' | 'cancelled', error?: string): void {
	try {
		window.dispatchEvent(
			new CustomEvent('typwriter:agent-turn-end', {
				detail: {
					type: outcome === 'cancelled' ? 'turn/aborted' : outcome === 'failed' ? 'turn/error' : 'turn/end',
					sessionId: editId,
					stopReason: outcome === 'cancelled' ? 'cancelled' : outcome === 'failed' ? 'error' : 'end_turn',
					error: outcome === 'failed' ? error || m.region_edit_turn_failed() : undefined,
					regionEdit: true
				}
			})
		);
	} catch {
		/* ignore */
	}
}

function toast(options: Parameters<typeof toaster.create>[0]): void {
	try {
		toaster.dismiss(TOAST_ID);
		toaster.create({ id: TOAST_ID, ...options });
	} catch {
		/* toast 不可用时不影响主流程 */
	}
}

function note(type: 'success' | 'info' | 'error', title: string, description = ''): void {
	toast({ type, title, description, duration: type === 'error' ? 8000 : 3000, closable: true });
}

/** 一个改动文件在提示里的样子：新建 / 删除，或增删行数 */
function fileStatus(f: RegionEditFile): string {
	if (f.status === 'created') return m.region_edit_file_created();
	if (f.status === 'deleted') return m.region_edit_file_deleted();
	return `+${f.added} −${f.removed}`;
}

function filesText(files: RegionEditFile[]): string {
	return files
		.slice(0, 3)
		.map((f) => `${baseName(f.path)} ${fileStatus(f)}`)
		.join(', ');
}

async function finish(p: Pending, keep: boolean, files: RegionEditFile[] = []): Promise<void> {
	if (p.closed) return;
	p.close();
	const a = api();
	try {
		const r = a ? await a.regionEditFinish(p.editId, keep) : { ok: false, error: m.region_edit_host_unavailable() };
		if (!r.ok) {
			p.reopen();
			note('error', keep ? m.region_edit_keep_failed() : m.region_edit_revert_failed(), r.error ?? '');
			return;
		}
		const touched = [
			p.scope.file,
			...files.map((f) => absolute(p.paperRoot, f.path)),
			...(r.reverted ?? []).map((f) => absolute(p.paperRoot, f))
		];
		if (!keep) await refreshBuffers(touched);
		note('success', keep ? m.region_edit_kept() : m.region_edit_reverted(), where(p.scope));
	} catch (e) {
		p.reopen();
		note('error', m.region_edit_operation_failed(), e instanceof Error ? e.message : String(e));
		return;
	} finally {
		if (p.closed && pending === p) pending = null;
	}
}

function showWorking(p: Pending, s: RegionEditStatus): void {
	p.markShown('working');
	const intent = p.scope.intent.trim().slice(0, 40);
	toast({
		type: 'loading',
		title: m.region_edit_working_title(),
		description: `${intent ? `${where(p.scope)} · ${intent}` : where(p.scope)}\n${modelText(s)}`,
		duration: 0,
		closable: false,
		action: {
			label: m.ai_refine_cancel(),
			onClick: () => {
				endTurn(p.editId, 'cancelled');
				void finish(p, false);
			}
		}
	});
}

function showAttention(p: Pending, s: RegionEditStatus): void {
	const key = `attention:${s.reason}`;
	if (p.shown === key) return;
	p.markShown(key);
	const screen = s.screen?.length
		? `: ${s.screen
				.map((l) => l.trim())
				.filter(Boolean)
				.slice(0, 2)
				.join(' / ')
				.slice(0, 90)}`
		: '';
	const hint =
		s.reason === 'terminal-prompt' ? `${m.region_edit_attention_hint_prompt()}${screen}` : m.region_edit_attention_hint_permission();
	toast({
		type: 'warning',
		title: m.region_edit_attention_title(),
		description: `${hint}${m.region_edit_attention_tail()}`,
		duration: 0,
		closable: false,
		action: {
			label: m.region_edit_open_in_orca(),
			onClick: () => {
				p.markShown('');
				void api()?.regionEditOpen(p.editId);
			}
		},
		meta: {
			secondary: {
				label: m.ai_refine_cancel(),
				onClick: () => {
					endTurn(p.editId, 'cancelled');
					void finish(p, false);
				}
			}
		}
	});
}

function showResult(p: Pending, s: RegionEditStatus, outside: string | null): void {
	p.markShown('result');
	const reply = (s.lastMessage ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
	const changed = s.files.length > 0;
	const failed = s.state === 'failed';
	const why = s.reason === 'timeout' ? m.region_edit_reason_timeout() : s.reason === 'terminal-closed' ? m.region_edit_reason_closed() : '';
	const lines = [
		outside,
		changed ? filesText(s.files) : m.region_edit_no_files_changed(),
		reply ? `AGENT: ${reply}` : '',
		failed && why ? `(${why})` : ''
	].filter(Boolean);
	const keepAction = {
		label: changed ? m.region_edit_keep() : m.region_edit_close(),
		onClick: () => void finish(p, true, s.files)
	};
	toast({
		type: failed ? 'error' : outside ? 'warning' : 'success',
		title: failed ? m.region_edit_turn_failed() : outside ? m.region_edit_outside_title() : m.region_edit_done_title(),
		description: lines.join('\n'),
		duration: 0,
		closable: false,
		action: keepAction,
		...(changed ? { meta: { secondary: { label: m.region_edit_revert(), onClick: () => void finish(p, false, s.files) } } } : {})
	});
}

async function watch(p: Pending): Promise<void> {
	const a = api();
	for (;;) {
		await new Promise((r) => setTimeout(r, POLL_MS));
		if (p.closed || !a) return;
		let s: RegionEditStatus | null;
		try {
			s = await a.regionEditStatus(p.editId);
		} catch {
			s = null;
		}
		if (p.closed) return;
		if (!s || !s.ok) {
			// 宿主重启或写作台被关掉：临时 AGENT 已被宿主收掉，改动保持原样
			p.close();
			if (pending === p) pending = null;
			endTurn(p.editId, 'failed', m.region_edit_gone_error());
			note('error', m.region_edit_ended_title(), m.region_edit_ended_note());
			return;
		}
		if (s.state === 'working') {
			if (p.shown !== 'working') showWorking(p, s);
			continue;
		}
		if (s.state === 'attention') {
			showAttention(p, s);
			continue;
		}
		await refreshBuffers([p.scope.file, ...s.files.map((f) => absolute(p.paperRoot, f.path))]);
		endTurn(p.editId, s.state === 'done' ? 'done' : 'failed');
		let outside: string | null = null;
		if (p.before !== null) {
			const after = await readDisk(p.scope.file);
			if (after !== null) outside = scopeMessage(p.scope, p.before, after);
		}
		if (!p.closed) showResult(p, s, outside);
		return;
	}
}

/**
 * 启动一处圈选修改的临时 AGENT。启动失败抛错（调用方显示在圈选卡上）；
 * 启动成功即返回，之后的进度、确认保留/回退都在右下角的提示里完成。
 */
export async function startTempRegionEdit(scope: RegionScope, prompt: string, paperRoot: string): Promise<void> {
	const a = api();
	if (!a) throw new Error(m.region_edit_unsupported());
	if (regionEditBusy()) throw new Error(m.region_edit_busy());
	await agentHost.current?.flushPendingSave();
	const before = await readDisk(scope.file);
	const started = await a.regionEdit({ cwd: paperRoot, text: prompt });
	if (!started?.ok) throw new Error(started?.error || m.region_edit_start_failed());
	const p = new Pending(started.editId, scope, paperRoot, before);
	pending = p;
	showWorking(p, started);
	void watch(p);
}
