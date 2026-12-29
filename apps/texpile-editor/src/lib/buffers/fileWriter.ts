// the buffers' writer by absolute path, for the workspace; a guest has no disk, so it does nothing there
import { toLf, type Eol } from '$lib/workspace/edits/lineEndings';
import { decodeEditableText } from '$lib/files/service/textLimit';
import { fileService } from '$lib/files/service/fileService';
import type { TextBuffers } from './textBuffers';
import { REVIEWED_EDIT_ORIGIN } from './fileUndo';

export type FileWriterDeps = {
	getLoadedPath(): string | null;
	isGuest(): boolean;
	/** the open folder's buffers, null while none is open */
	files(): TextBuffers | null;
	/** the path's place in that folder, or null when it is outside it */
	keyOf(path: string): string | null;
};

export class FileWriter {
	constructor(private deps: FileWriterDeps) {}

	private get files(): TextBuffers | null {
		return this.deps.isGuest() ? null : this.deps.files();
	}

	private target(path: string | null): { files: TextBuffers; rel: string } | null {
		const files = this.files;
		const rel = files && path ? this.deps.keyOf(path) : null;
		return files && rel && files.has(rel) ? { files, rel } : null;
	}

	/** the open file's change not yet on disk */
	get pending(): { path: string; content: string } | null {
		const path = this.deps.getLoadedPath();
		const t = this.target(path);
		if (!t || !t.files.isDirty(t.rel)) return null;
		return { path: path!, content: t.files.text(t.rel)!.toString() };
	}

	/** files whose edits are still not on disk after a flush, the open one too: leaving the folder asks about them */
	stranded(): string[] {
		const files = this.files;
		return files ? files.unwrittenFiles.map((rel) => files.abs(rel)) : [];
	}

	/** files an editor other than the focused one holds at or under these paths */
	heldUnder(paths: string[]): string[] {
		const files = this.files;
		if (!files) return [];
		const loaded = this.deps.getLoadedPath();
		const skip = loaded ? this.deps.keyOf(loaded) : null;
		const held = new Set<string>();
		for (const p of paths) {
			const key = this.deps.keyOf(p);
			if (key) for (const k of files.under(key)) if (k !== skip) held.add(k);
		}
		return [...held].map((k) => files.abs(k));
	}

	/** a file's edits that are not on disk, taken out: its text goes back to the disk as last known */
	take(path: string): { path: string; content: string } | null {
		const t = this.target(path);
		if (!t || !t.files.isDirty(t.rel)) return null;
		const content = t.files.text(t.rel)!.toString();
		t.files.revert(t.rel);
		return { path, content };
	}

	/** something at `path`, or under it, holds edits that are not on disk */
	unwrittenUnder(path: string): boolean {
		const files = this.files;
		const key = files ? this.deps.keyOf(path) : null;
		return !!key && files!.under(key).some((k) => files!.hasPending(k) || files!.isDirty(k));
	}

	/** `path` is deleted: what was held of it, and of everything under it, goes */
	dropUnder(path: string): void {
		const files = this.files;
		const key = files ? this.deps.keyOf(path) : null;
		if (key) for (const k of files!.under(key)) files!.drop(k);
	}

	/** the File Cache Conflict choice for a file */
	resolveConflict(path: string, choice: 'disk' | 'memory'): Promise<boolean> {
		const t = this.target(path);
		return t ? t.files.resolveConflict(t.rel, choice) : Promise.resolve(false);
	}

	textOf(path: string): string | null {
		const t = this.target(path);
		return t ? (t.files.text(t.rel)?.toString() ?? null) : null;
	}

	/** Accept a reviewed edit as one ordinary undoable buffer edit, never a forced disk write. */
	replaceIfUnchanged(path: string, expected: string, next: string, stillValid: () => boolean): Promise<boolean> {
		return this.replaceCore(path, expected, next, stillValid, false);
	}

	/** Agent 回退专用：磁盘、baseline 与缓冲区都必须仍等于轮末版本，且没有待写或冲突。 */
	revertIfUnchanged(path: string, expectedAfter: string, before: string, stillValid: () => boolean): Promise<boolean> {
		return this.replaceCore(path, expectedAfter, before, stillValid, true);
	}

	private async replaceCore(path: string, expected: string, next: string, stillValid: () => boolean, strict: boolean): Promise<boolean> {
		const files = this.files;
		const rel = files ? this.deps.keyOf(path) : null;
		if (!files || !rel || !stillValid()) return false;
		if (strict) {
			await files.whenIdle();
			if (!stillValid() || this.files !== files || this.deps.keyOf(path) !== rel) return false;
		}
		const buffer = files.text(rel) ?? (await files.ensure(rel));
		if (!buffer) return false;
		const baseline = files.baselineOf(rel);
		const raw = await files.fs.readBytes(files.abs(rel)).then(decodeEditableText, () => null);
		if (
			raw === null ||
			toLf(raw) !== baseline ||
			files.baselineOf(rel) !== baseline ||
			!stillValid() ||
			this.files !== files ||
			this.deps.keyOf(path) !== rel
		)
			return false;
		if (files.text(rel) !== buffer || files.conflictedFiles.includes(rel)) return false;
		if (strict) {
			const expectedLf = toLf(expected);
			if (
				baseline !== expectedLf ||
				toLf(raw) !== expectedLf ||
				buffer.toString() !== expectedLf ||
				files.hasPending(rel) ||
				files.isDirty(rel)
			)
				return false;
			const undo = files.undoOf(rel);
			undo?.stopCapturing();
			files.fold(rel, toLf(next), expectedLf, REVIEWED_EDIT_ORIGIN);
			undo?.stopCapturing();
			return true;
		}
		if (buffer.toString() !== expected) return false;
		const undo = files.undoOf(rel);
		undo?.stopCapturing();
		files.fold(rel, next, expected, REVIEWED_EDIT_ORIGIN);
		undo?.stopCapturing();
		return true;
	}

	/** 恢复被删除的文件：路径仍不存在、无待写或冲突缓冲，并用底层 wx 排他创建防止竞态覆盖。 */
	async restoreDeleted(path: string, before: string, stillValid: () => boolean): Promise<boolean> {
		const files = this.files;
		if (!files || !stillValid()) return false;
		const b = files;
		const rel = this.deps.keyOf(path);
		function clean(): boolean {
			return !rel || (!b.hasPending(rel) && !b.isDirty(rel) && !b.conflictedFiles.includes(rel));
		}
		if (!clean()) return false;
		if (rel) {
			const held = files.text(rel);
			if (held && toLf(held.toString()) !== toLf(before)) return false;
		}
		const stat = await fileService.stat(path).catch(() => null);
		if (!stat || stat.exists) return false;
		if (!clean() || !stillValid() || this.files !== files || this.deps.keyOf(path) !== rel) return false;
		try {
			await fileService.create(path, 'file', before);
			return true;
		} catch {
			return false;
		}
	}

	isDirty(path: string): boolean {
		const t = this.target(path);
		return !!t && t.files.isDirty(t.rel);
	}

	/** what is on disk as far as the writer knows, LF; null for a file it does not hold */
	baselineOf(path: string): string | null {
		const t = this.target(path);
		return t ? t.files.baselineOf(t.rel) : null;
	}

	eolOf(path: string): Eol {
		const t = this.target(path);
		return t ? t.files.eolOf(t.rel) : '\n';
	}

	/** write every pending change now */
	flush(): void {
		void this.files?.flushAll();
	}

	/** and wait for the writes to land (compiles need the on-disk copy current for SyncTeX) */
	async flushAndWait(): Promise<void> {
		await this.files?.flushAll();
	}

	whenIdle(): Promise<void> {
		return this.files?.whenIdle() ?? Promise.resolve();
	}

	/** Ctrl+S: write now */
	save(path: string, force = false): Promise<boolean> {
		const t = this.target(path);
		return t ? t.files.save(t.rel, force) : Promise.resolve(false);
	}

	/** the open file's unwritten change, taken out: its text goes back to what is on disk */
	detach(): { path: string; content: string } | null {
		const path = this.deps.getLoadedPath();
		return path ? this.take(path) : null;
	}

	/** drop a file's unwritten change: its text goes back to the disk as last known */
	revert(path: string): void {
		const t = this.target(path);
		if (t) t.files.revert(t.rel);
	}

	/** the file changed on disk and the buffer takes it in, as one undoable edit */
	adoptDisk(path: string, text: string, eol?: Eol): void {
		const t = this.target(path);
		if (t) t.files.adoptDisk(t.rel, text, eol);
	}

	/** catch every buffered file up with its disk, or the ones `changed` names */
	async syncFromDisk(changed?: (path: string) => boolean): Promise<void> {
		await this.files?.syncFromDisk(changed);
	}

	/** a rename moved a file or folder: its text and unwritten edits go along */
	retarget(from: string, to: string): void {
		const files = this.files;
		const a = this.deps.keyOf(from);
		const b = this.deps.keyOf(to);
		if (files && a && b) files.move(a, b);
	}
}
