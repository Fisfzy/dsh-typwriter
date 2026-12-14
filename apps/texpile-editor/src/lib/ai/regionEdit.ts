// 圈选 → 单独的临时 AGENT（Typwriter-Orca 宿主）。
// 每次圈选在论文文件夹对应的 Orca 工作区里启动一个只做这一处修改的 Agent（模型按「AI 助手 › 圈选编辑」）；
// 它做完后先把改动拉回编辑器并检查有没有改出圈选范围，再由用户「确认保留」或「回退」，
// 选完宿主就把这个 Agent 关掉（终端连同进程一起关闭），不留在 Orca 的会话里，也不进 AGENT 面板。
import { toaster } from '$lib/modals/toaster-svelte';
import { agentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { fileService } from '$lib/files/service/fileService';
import { settings } from '$lib/settings';
import { outOfRange } from '$lib/ai/agentPanel/scopeGuard';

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

type Pending = {
	editId: string;
	scope: RegionScope;
	paperRoot: string;
	before: string | null;
	/** 已确认保留/回退（或取消）：之后的轮询结果、toast 关闭都不再理会 */
	closed: boolean;
	shown: string;
};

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
	const model = s.model ? s.model : '默认模型';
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
	if (scope.fromChar !== undefined && scope.toChar !== undefined) {
		let p = 0;
		while (p < before.length && p < after.length && before[p] === after[p]) p++;
		let sfx = 0;
		while (sfx < before.length - p && sfx < after.length - p && before[before.length - 1 - sfx] === after[after.length - 1 - sfx]) sfx++;
		charOut = before !== after && (p < scope.fromChar || before.length - sfx > scope.toChar);
	}
	if (!violation && !charOut) return null;
	const name = baseName(scope.file);
	if (charOut) return `${name} 的改动超出了选中的第 ${scope.fromChar}..${scope.toChar} 个字符（整行/整段被重写）`;
	const lo = Math.min(violation!.oldStart, violation!.oldEnd);
	const hi = Math.max(violation!.oldStart, violation!.oldEnd);
	const at = violation!.oldStart <= violation!.oldEnd ? `L${lo}–${hi}` : `在第 ${violation!.newStart} 行附近`;
	return `${name} 在圈选范围 L${scope.fromLine}–${scope.toLine} 之外（${at}）被改动`;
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
					error: outcome === 'failed' ? error || '圈选修改没有完成' : undefined,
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

function filesText(files: RegionEditFile[]): string {
	return files
		.slice(0, 3)
		.map((f) => `${baseName(f.path)} ${f.status === 'created' ? '新建' : f.status === 'deleted' ? '删除' : `+${f.added} −${f.removed}`}`)
		.join('，');
}

async function finish(p: Pending, keep: boolean, files: RegionEditFile[] = []): Promise<void> {
	if (p.closed) return;
	p.closed = true;
	const a = api();
	try {
		const r = a ? await a.regionEditFinish(p.editId, keep) : { ok: false, error: '宿主不可用' };
		if (!r.ok) {
			p.closed = false;
			note('error', keep ? '没能关闭临时 AGENT' : '回退失败', r.error ?? '');
			return;
		}
		const touched = [p.scope.file, ...files.map((f) => absolute(p.paperRoot, f.path)), ...(r.reverted ?? []).map((f) => absolute(p.paperRoot, f))];
		if (!keep) await refreshBuffers(touched);
		note('success', keep ? '已保留圈选修改' : '已回退圈选修改', where(p.scope));
	} catch (e) {
		p.closed = false;
		note('error', '操作失败', e instanceof Error ? e.message : String(e));
		return;
	} finally {
		if (p.closed && pending === p) pending = null;
	}
}

function showWorking(p: Pending, s: RegionEditStatus): void {
	p.shown = 'working';
	const intent = p.scope.intent.trim().slice(0, 40);
	toast({
		type: 'loading',
		title: '临时 AGENT 正在修改…',
		description: `${intent ? `${where(p.scope)} · ${intent}` : where(p.scope)}\n${modelText(s)}`,
		duration: 0,
		closable: false,
		action: {
			label: '取消',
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
	p.shown = key;
	const hint =
		s.reason === 'terminal-prompt'
			? `它停在 Orca 终端里的一个确认提示上${s.screen?.length ? `：${s.screen.map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' / ').slice(0, 90)}` : ''}`
			: '它在等你批准权限或回答问题';
	toast({
		type: 'warning',
		title: '临时 AGENT 在等你处理',
		description: `${hint}。在 Orca 里处理后会继续。`,
		duration: 0,
		closable: false,
		action: {
			label: '在 Orca 中打开',
			onClick: () => {
				p.shown = '';
				void api()?.regionEditOpen(p.editId);
			}
		},
		meta: {
			secondary: {
				label: '取消',
				onClick: () => {
					endTurn(p.editId, 'cancelled');
					void finish(p, false);
				}
			}
		}
	});
}

function showResult(p: Pending, s: RegionEditStatus, outside: string | null): void {
	p.shown = 'result';
	const reply = (s.lastMessage ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
	const changed = s.files.length > 0;
	const failed = s.state === 'failed';
	const why = s.reason === 'timeout' ? '超时没有完成' : s.reason === 'terminal-closed' ? '它的终端被关掉了' : '';
	const lines = [
		outside,
		changed ? filesText(s.files) : '没有改动文件',
		reply ? `AGENT：${reply}` : '',
		failed && why ? `（${why}）` : ''
	].filter(Boolean);
	const keepAction = {
		label: changed ? '确认保留' : '关闭',
		onClick: () => void finish(p, true, s.files)
	};
	toast({
		type: failed ? 'error' : outside ? 'warning' : 'success',
		title: failed ? '圈选修改没有完成' : outside ? '修改超出了圈选范围' : '圈选修改完成',
		description: lines.join('\n'),
		duration: 0,
		closable: false,
		action: keepAction,
		...(changed ? { meta: { secondary: { label: '回退', onClick: () => void finish(p, false, s.files) } } } : {})
	});
}

async function watch(p: Pending): Promise<void> {
	const a = api();
	for (;;) {
		await new Promise((r) => setTimeout(r, POLL_MS));
		if (p.closed || !a) return;
		let s: RegionEditStatus | null = null;
		try {
			s = await a.regionEditStatus(p.editId);
		} catch {
			s = null;
		}
		if (p.closed) return;
		if (!s || !s.ok) {
			// 宿主重启或写作台被关掉：临时 AGENT 已被宿主收掉，改动保持原样
			p.closed = true;
			if (pending === p) pending = null;
			endTurn(p.editId, 'failed', '临时 AGENT 已不在了');
			note('error', '临时 AGENT 已结束', '写作台重启或关闭时，它会被一并关闭；文件改动保持原样');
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
	if (!a) throw new Error('当前宿主不支持临时 AGENT');
	if (regionEditBusy()) throw new Error('上一处圈选修改还没确认：请先在右下角选择「确认保留」或「回退」');
	await agentHost.current?.flushPendingSave();
	const before = await readDisk(scope.file);
	const started = await a.regionEdit({ cwd: paperRoot, text: prompt });
	if (!started?.ok) throw new Error(started?.error || '临时 AGENT 启动失败');
	const p: Pending = { editId: started.editId, scope, paperRoot, before, closed: false, shown: '' };
	pending = p;
	showWorking(p, started);
	void watch(p);
}
