// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryFs, memoryStamps, openMemoryFolder, type MemoryDisk } from '../workspace/memoryFolder';
import { fileService } from '$lib/files/service/fileService';
import type { WorkspaceProvider } from '$lib/workspace/workspaceProvider';

const PATH = '/w/a.tex';

async function setup(initial: string) {
	const disk: MemoryDisk = { [PATH]: initial };
	const { hooks } = memoryStamps(disk);
	const folder = await openMemoryFolder('/w', memoryFs(disk), { open: [PATH], hooks });
	await folder.buffers.whenIdle();
	return { ...folder, disk };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('FileWriter.revertIfUnchanged', () => {
	it('reverts a modified file as its own Undo step and Redo returns to the agent version', async () => {
		const f = await setup('U');
		f.disk[PATH] = 'A';
		f.writer.adoptDisk(PATH, 'A');
		expect(f.writer.baselineOf(PATH)).toBe('A');
		const um = f.buffers.undoOf('a.tex')!;
		const depth = um.undoStack.length;

		expect(await f.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(true);
		expect(f.textOf(PATH)).toBe('U');
		expect(f.writer.isDirty(PATH)).toBe(true);
		expect(um.undoStack.length).toBe(depth + 1);

		um.undo();
		expect(f.textOf(PATH)).toBe('A');
		um.redo();
		expect(f.textOf(PATH)).toBe('U');
		await f.writer.flushAndWait();
		expect(f.disk[PATH]).toBe('U');
	});

	it('keeps replaceIfUnchanged proposal semantics (dirty buffer matching expected is allowed there, not for revert)', async () => {
		const f = await setup('D');
		f.type(PATH, 'E');
		expect(f.writer.baselineOf(PATH)).toBe('D');
		expect(await f.writer.revertIfUnchanged(PATH, 'E', 'B', () => true)).toBe(false);
		expect(f.textOf(PATH)).toBe('E');
		expect(await f.writer.replaceIfUnchanged(PATH, 'E', 'N', () => true)).toBe(true);
		expect(f.textOf(PATH)).toBe('N');
	});

	it('rejects when the user saved again after the turn ended', async () => {
		const f = await setup('U');
		f.disk[PATH] = 'A';
		f.writer.adoptDisk(PATH, 'A');
		f.type(PATH, 'U2');
		expect(await f.writer.save(PATH)).toBe(true);
		expect(f.disk[PATH]).toBe('U2');

		expect(await f.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);
		expect(f.textOf(PATH)).toBe('U2');
		expect(f.disk[PATH]).toBe('U2');
	});

	it('rejects when the user only has unsaved edits in the buffer', async () => {
		const f = await setup('U');
		f.disk[PATH] = 'A';
		f.writer.adoptDisk(PATH, 'A');
		f.type(PATH, 'unsaved edit');

		expect(await f.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);
		expect(f.textOf(PATH)).toBe('unsaved edit');
		expect(f.disk[PATH]).toBe('A');
	});

	it('rejects while a write is pending or the file is in conflict', async () => {
		const pending = await setup('A');
		pending.type(PATH, 'A!');
		expect(await pending.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);

		const conflicted = await setup('A');
		vi.spyOn(conflicted.buffers, 'conflictedFiles', 'get').mockReturnValue(['a.tex']);
		expect(await conflicted.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);
		expect(conflicted.textOf(PATH)).toBe('A');
	});

	it('re-checks disk, baseline, buffer and session identity after async reads finish', async () => {
		const f = await setup('A');
		const bytes = new TextEncoder().encode('A');
		const spy = vi.spyOn(f.buffers.fs, 'readBytes').mockImplementation(async () => {
			f.disk[PATH] = 'disk moved';
			f.writer.adoptDisk(PATH, 'disk moved');
			return bytes;
		});
		expect(await f.writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);
		expect(spy).toHaveBeenCalled();
		expect(f.textOf(PATH)).toBe('disk moved');

		const invalid = await setup('A');
		let valid = true;
		vi.spyOn(invalid.buffers.fs, 'readBytes').mockImplementation(async () => {
			valid = false;
			return new TextEncoder().encode('A');
		});
		expect(await invalid.writer.revertIfUnchanged(PATH, 'A', 'U', () => valid)).toBe(false);
		expect(invalid.textOf(PATH)).toBe('A');

		const switched = await setup('A');
		const other = await setup('A');
		let current: typeof switched.buffers | null = switched.buffers;
		vi.spyOn(switched.buffers.fs, 'readBytes').mockImplementation(async (p) => {
			current = other.buffers;
			return new TextEncoder().encode(switched.disk[p]);
		});
		const writer = new (switched.writer.constructor as typeof import('$lib/buffers/fileWriter').FileWriter)({
			getLoadedPath: () => null,
			isGuest: () => false,
			files: () => current,
			keyOf: (p) => (p.startsWith('/w/') ? p.slice(3) : null)
		});
		expect(await writer.revertIfUnchanged(PATH, 'A', 'U', () => true)).toBe(false);
		expect(switched.textOf(PATH)).toBe('A');
	});
});

describe('FileWriter.restoreDeleted', () => {
	function useProvider(disk: MemoryDisk, over: Partial<WorkspaceProvider> = {}) {
		const provider: WorkspaceProvider = {
			caps: {
				manageTree: true,
				compile: false,
				git: false,
				format: false,
				search: false,
				terminal: false,
				share: false,
				comments: false,
				agent: false,
				project: false
			},
			readText: async (p) => disk[p],
			readSource: async (p) => ({ text: disk[p], encoding: 'utf8' }),
			stat: async (p) => ({ exists: p in disk, mtimeMs: 0, size: disk[p]?.length ?? 0, isDirectory: false }),
			fileUrl: (p) => `file://${p}`,
			writeText: async (p, content) => void (disk[p] = content),
			writeBinary: async () => {},
			create: async (p, _type, content = '') => {
				if (p in disk) throw new Error(`EEXIST: ${p}`);
				disk[p] = content;
			},
			remove: async (p) => void delete disk[p],
			rename: async (from, to) => void (disk[to] = disk[from]),
			copy: async (from, to) => void (disk[to] = disk[from]),
			scanTree: async () => [],
			scanTexFiles: async () => [],
			scanFiles: async () => [],
			owns: () => true,
			...over
		};
		return fileService.use(provider);
	}

	it('restores a deleted file only while its path stays absent', async () => {
		const f = await setup('U');
		delete f.disk[PATH];
		const detach = useProvider(f.disk);
		try {
			f.buffers.drop('a.tex');
			expect(await f.writer.restoreDeleted(PATH, 'before deleted', () => true)).toBe(true);
			expect(f.disk[PATH]).toBe('before deleted');
		} finally {
			detach();
		}
	});

	it('refuses to overwrite a same-name file the user recreated', async () => {
		const f = await setup('U');
		f.disk[PATH] = 'user rebuilt';
		const detach = useProvider(f.disk);
		try {
			expect(await f.writer.restoreDeleted(PATH, 'old', () => true)).toBe(false);
			expect(f.disk[PATH]).toBe('user rebuilt');
		} finally {
			detach();
		}
	});

	it('loses no content when a file appears between the check and exclusive create', async () => {
		const f = await setup('old');
		f.buffers.drop('a.tex');
		let raced = false;
		const detach = useProvider(f.disk, {
			stat: async (p) => {
				if (!raced) {
					raced = true;
					f.disk[p] = 'raced in';
				}
				return { exists: false, mtimeMs: 0, size: 0, isDirectory: false };
			}
		});
		try {
			expect(await f.writer.restoreDeleted(PATH, 'old', () => true)).toBe(false);
			expect(f.disk[PATH]).toBe('raced in');
		} finally {
			detach();
		}
	});

	it('refuses when a held buffer has unsaved or differing content or session is invalid', async () => {
		const dirty = await setup('kept in buffer');
		dirty.type(PATH, 'unsaved in held buffer');
		const detach = useProvider(dirty.disk);
		try {
			expect(await dirty.writer.restoreDeleted(PATH, 'old', () => true)).toBe(false);
		} finally {
			detach();
		}

		const gone = await setup('old');
		delete gone.disk[PATH];
		const detach2 = useProvider(gone.disk);
		try {
			expect(await gone.writer.restoreDeleted(PATH, 'old', () => false)).toBe(false);
			expect(PATH in gone.disk).toBe(false);
		} finally {
			detach2();
		}
	});
});
