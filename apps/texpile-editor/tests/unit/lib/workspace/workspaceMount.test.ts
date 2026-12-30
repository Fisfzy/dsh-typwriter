// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EditSession } from '$lib/collab/editSession';
import { FileChangesEvent } from '$lib/files/changes/fileChanges';
import { fileUriOf } from '$lib/files/identity/fileUris';
import { fileService } from '$lib/files/service/fileService';
import { diskProvider } from '$lib/workspace/diskProvider';
import { refreshGitStatus } from '$lib/workspace/scm/gitStore';
import { refreshTree } from '$lib/workspace/treeRefresh';
import { attachWindowListeners } from '$lib/workspace/workspaceMount';
import { workspaceRoot } from '$lib/workspace/workspaceStore';

vi.mock('$lib/workspace/scm/gitStore', () => ({ refreshGitStatus: vi.fn(async () => ({ missingGit: false })) }));

function focus() {
	window.dispatchEvent(new Event('focus'));
}

const deps = {
	refreshTree: () =>
		refreshTree({ provider: diskProvider, session: { syncTree: vi.fn() } as unknown as EditSession, isEditingTree: () => false }),
	refreshScm: vi.fn(),
	reloadReferences: vi.fn(),
	isHost: () => true,
	syncBuffers: vi.fn(),
	runCompile: vi.fn(),
	onWindowResize: vi.fn(),
	reloadProjectState: vi.fn(),
	loadExternalPdf: vi.fn()
};
let detach: () => void;
let changed: (event: FileChangesEvent) => void;

beforeEach(() => {
	vi.useFakeTimers();
	workspaceRoot.current = '/ws';
	vi.spyOn(fileService, 'scanTreeAndFiles').mockResolvedValue({ children: [], files: [] });
	vi.spyOn(fileService, 'onDidFilesChange').mockImplementation((fn) => {
		changed = fn;
		return vi.fn();
	});
	detach = attachWindowListeners(deps);
});

afterEach(() => {
	detach();
	workspaceRoot.current = null;
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

it('runs the first focus burst immediately and coalesces subsequent bursts for 1500 ms', async () => {
	focus();
	expect(fileService.scanTreeAndFiles).toHaveBeenCalledTimes(1);
	focus();
	await vi.advanceTimersByTimeAsync(1499);
	focus();
	const burst = [
		fileService.scanTreeAndFiles,
		refreshGitStatus,
		deps.syncBuffers,
		deps.loadExternalPdf,
		deps.reloadReferences,
		deps.reloadProjectState
	];
	for (const fn of burst) expect(fn).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	focus();
	await vi.advanceTimersByTimeAsync(0);
	for (const fn of burst) expect(fn).toHaveBeenCalledTimes(2);
});

it('leaves manual and watcher refreshes immediate inside the cooldown', async () => {
	focus();
	await deps.refreshTree();
	expect(fileService.scanTreeAndFiles).toHaveBeenCalledTimes(2);
	expect(refreshGitStatus).toHaveBeenCalledTimes(2);
	changed(new FileChangesEvent([{ type: 'added', resource: fileUriOf('/ws/new.typ') }]));
	await vi.advanceTimersByTimeAsync(0);
	expect(fileService.scanTreeAndFiles).toHaveBeenCalledTimes(3);
	expect(refreshGitStatus).toHaveBeenCalledTimes(3);
	expect(deps.reloadReferences).toHaveBeenCalledTimes(2);
	focus();
	expect(fileService.scanTreeAndFiles).toHaveBeenCalledTimes(3);
});

it('refreshes a different root immediately and removes its listener on detach', async () => {
	focus();
	await vi.advanceTimersByTimeAsync(0);
	workspaceRoot.current = '/other';
	focus();
	expect(fileService.scanTreeAndFiles).toHaveBeenLastCalledWith('/other');
	detach();
	await vi.advanceTimersByTimeAsync(1500);
	focus();
	expect(fileService.scanTreeAndFiles).toHaveBeenCalledTimes(2);
});
