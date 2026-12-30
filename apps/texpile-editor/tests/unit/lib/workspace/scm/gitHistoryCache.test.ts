import { beforeEach, expect, it, vi } from 'vitest';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { gitLog, gitStatus, type GitLogResult } from '$lib/workspace/scm/git';
import {
	ensureGitHistory,
	gitHistory,
	gitHistoryError,
	gitHistoryHasMore,
	gitHistoryLoaded,
	refreshGitHistory,
	refreshGitStatus,
	showMoreGitHistory
} from '$lib/workspace/scm/gitStore';

vi.mock('$lib/workspace/scm/git', () => ({ gitStatus: vi.fn(), gitLog: vi.fn() }));
vi.mock('$lib/workspace/workspaceStore', () => ({ workspaceRoot: { current: null } }));

const entry = { hash: 'abc', short: 'abc', subject: 'Save', author: 'test', date: '', parentCount: 1 };
const status = { ok: true, branch: 'main', head: 'abc' };
const root = '/paper';

beforeEach(async () => {
	await refreshGitStatus(null);
	workspaceRoot.current = root;
	vi.mocked(gitStatus).mockReset().mockResolvedValue(status);
	vi.mocked(gitLog)
		.mockReset()
		.mockImplementation(async () => ({ ok: true, entries: [{ ...entry }], hasMore: true }));
	await refreshGitStatus(root);
});

it('shares a pending log, reuses it across panel opens and preserves identical rows on explicit refresh', async () => {
	expect(gitLog).not.toHaveBeenCalled();
	await Promise.all([ensureGitHistory(root), ensureGitHistory(root)]);
	const rows = gitHistory.current;
	await refreshGitStatus(root);
	await ensureGitHistory(root);
	expect(gitLog).toHaveBeenCalledExactlyOnceWith(root, 100);
	expect(gitHistoryHasMore.current).toBe(true);
	await refreshGitHistory(root);
	expect(gitLog).toHaveBeenCalledTimes(2);
	expect(gitHistory.current).toBe(rows);
	vi.mocked(gitLog).mockResolvedValueOnce({ ok: true, entries: [{ ...entry, body: 'Updated description' }] });
	await refreshGitHistory(root);
	expect(gitHistory.current[0].body).toBe('Updated description');
	expect(gitHistoryHasMore.current).toBe(false);
});

it('invalidates on HEAD and branch changes including checkout at the same commit', async () => {
	await ensureGitHistory(root);
	for (const branch of ['main', 'new-branch']) {
		vi.mocked(gitStatus).mockResolvedValueOnce({ ...status, head: 'def', branch });
		await refreshGitStatus(root);
		await ensureGitHistory(root);
	}
	expect(gitLog).toHaveBeenCalledTimes(3);
});

it('retains pagination for this root and drops it when another root has the same HEAD', async () => {
	await ensureGitHistory(root);
	await showMoreGitHistory(root);
	await ensureGitHistory(root);
	expect(vi.mocked(gitLog).mock.calls).toEqual([
		[root, 100],
		[root, 200]
	]);
	workspaceRoot.current = '/second';
	await refreshGitStatus('/second');
	expect(gitHistoryLoaded.current).toBe(false);
	expect(gitHistory.current).toEqual([]);
	await ensureGitHistory('/second');
	expect(gitLog).toHaveBeenLastCalledWith('/second', 100);
});

it('drops a late read after manual refresh and retries failures on the next open', async () => {
	const pending = Promise.withResolvers<GitLogResult>();
	vi.mocked(gitLog).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: false, error: 'busy' });
	const stale = ensureGitHistory(root);
	await refreshGitHistory(root);
	expect(gitHistoryError.current).toBe('busy');
	await ensureGitHistory(root);
	pending.resolve({ ok: true, entries: [] });
	await stale;
	expect(gitHistoryError.current).toBeNull();
	expect(gitHistory.current).toEqual([entry]);
	expect(gitLog).toHaveBeenCalledTimes(3);
});
