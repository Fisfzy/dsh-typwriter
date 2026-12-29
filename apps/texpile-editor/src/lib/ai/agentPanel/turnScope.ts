// 原生 DSH Gateway 的客户端补充快照：一个 send() 轮次持有一个实例，固定 conversation、
// turnId、bridge 与 root。轮次结束（collect）时拿本轮读到的文本作为 after 版本；
// 取消、异常、切换会话、关闭工作区都会 dispose 掉对应实例，finally 只释放自己那一个。
import { fileService } from '$lib/files/service/fileService';
import type { FileOperationEvent } from '$lib/files/changes/fileOperations';
import { fileIdentityKey, isFileInside, isSameFile } from '$lib/files/identity/fileUris';
import { toLf } from '$lib/workspace/edits/lineEndings';
import type { AcpBridge } from './acpBridge';
import type { TurnChange, TurnEndVersion } from './agentPanel.types';

export type TurnScopeOptions = {
	conversation: number;
	turnId: number;
	bridge: AcpBridge;
	root: string | null;
	paths: string[];
	isValid: () => boolean;
};

type Candidate = { path: string; before: string; excluded: boolean };

export type TurnScope = {
	readonly conversation: number;
	readonly turnId: number;
	readonly bridge: AcpBridge;
	readonly root: string | null;
	readonly paths: string[];
	readonly ready: Promise<void>;
	readonly disposed: boolean;
	collect(): Promise<TurnChange[]>;
	dispose(): void;
	noteSave(path: string, content: string): void;
};

const liveScopes = new Set<TurnScopeImpl>();

/** 本窗口一次真实保存落盘后由 workspaceEditFlow 的 afterWrite 调用，推进用户保存基线。 */
export function noteTurnScopeAfterWrite(path: string, content: string): void {
	for (const scope of [...liveScopes]) scope.noteSave(path, content);
}

/** 当前存活的快照数，用于确认失效与 finally 后没有残留。 */
export function liveTurnScopeCount(): number {
	return liveScopes.size;
}

class TurnScopeImpl implements TurnScope {
	readonly conversation: number;
	readonly turnId: number;
	readonly bridge: AcpBridge;
	readonly root: string | null;
	readonly paths: string[];
	readonly ready: Promise<void>;
	private disposedFlag = false;
	private collected = false;
	private files = new Map<string, Candidate>();
	private readonly offOperations: () => void;
	private readonly offProvider: () => void;

	constructor(private readonly opts: TurnScopeOptions) {
		this.conversation = opts.conversation;
		this.turnId = opts.turnId;
		this.bridge = opts.bridge;
		this.root = opts.root;
		this.paths = [...new Set(opts.paths.filter((p) => typeof p === 'string' && !!p))];
		liveScopes.add(this);
		this.offOperations = fileService.onDidRunOperation((e) => this.onOperation(e));
		this.offProvider = fileService.onDidUseProvider(() => this.dispose());
		this.ready = this.arm();
	}

	get disposed(): boolean {
		return this.disposedFlag;
	}

	private active(): boolean {
		return !this.disposedFlag && this.opts.isValid();
	}

	private async arm(): Promise<void> {
		for (const path of this.paths) {
			if (!this.active()) break;
			try {
				const text = await fileService.readText(path);
				if (!this.active()) return;
				if (typeof text === 'string') {
					this.files.set(fileIdentityKey(path), { path, before: toLf(text), excluded: false });
				}
			} catch {
				// 轮次前不存在或读不到的文件不做补充归因（新增文件本来也没有 before 可回退）
			}
		}
	}

	noteSave(path: string, content: string): void {
		if (!this.active()) {
			this.dispose();
			return;
		}
		const entry = this.files.get(fileIdentityKey(path));
		if (entry && !entry.excluded) entry.before = toLf(content);
	}

	private onOperation(e: FileOperationEvent): void {
		if (this.disposedFlag) return;
		if (!this.opts.isValid()) {
			this.dispose();
			return;
		}
		if (e.operation === 'write') return;
		const sources = [e.resource.fsPath];
		const targets = e.operation === 'move' || e.operation === 'copy' ? (e.target ? [e.target.fsPath] : []) : [];
		for (const entry of this.files.values()) {
			const hit =
				sources.some((p) => isSameFile(entry.path, p) || isFileInside(p, entry.path)) ||
				targets.some((p) => isSameFile(entry.path, p) || isFileInside(entry.path, p));
			if (hit) entry.excluded = true;
		}
	}

	async collect(): Promise<TurnChange[]> {
		await this.ready;
		if (this.collected) return [];
		this.collected = true;
		if (!this.active()) return [];
		const changes: TurnChange[] = [];
		for (const entry of [...this.files.values()]) {
			if (!this.active()) return [];
			if (entry.excluded) continue;
			let after: TurnEndVersion = { kind: 'unknown' };
			let now: string | null = null;
			let missing = false;
			try {
				const text = await fileService.readText(entry.path);
				if (typeof text === 'string') {
					now = toLf(text);
					after = { kind: 'text', text: now };
				}
			} catch {
				const stat = await fileService.stat(entry.path).catch(() => null);
				missing = stat !== null && !stat.exists;
			}
			if (!this.active()) return [];
			if (missing && now === null) {
				changes.push({ path: entry.path, kind: 'deleted', before: entry.before, after: { kind: 'missing' } });
			} else if (now !== null && now !== entry.before) {
				changes.push({ path: entry.path, kind: 'modified', before: entry.before, after });
			}
		}
		return changes;
	}

	dispose(): void {
		if (this.disposedFlag) return;
		this.disposedFlag = true;
		this.offOperations();
		this.offProvider();
		liveScopes.delete(this);
		this.files.clear();
	}
}

export function createTurnScope(opts: TurnScopeOptions): TurnScope {
	return new TurnScopeImpl(opts);
}
