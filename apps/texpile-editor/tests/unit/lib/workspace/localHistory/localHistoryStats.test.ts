// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { diffWords } from 'diff';
import { readLocalHistoryBatch } from '$lib/workspace/localHistory/localHistoryBatch';
import { copyStats, type CopyStats } from '$lib/workspace/localHistory/localHistoryStats';

vi.mock('diff', { spy: true });

const path = '/paper/main.typ';
const entries = Array.from({ length: 31 }, (_, i) => ({ id: String(i), timestamp: 1000 - i }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.clearAllMocks();
});

it('uses the native batch reader, keeping missing copies and falling back only for malformed results', async () => {
	const localHistoryRead = vi.fn(async () => 'fallback');
	const localHistoryReadBatch = vi.fn(async () => ({ a: '', b: null }));
	vi.stubGlobal('texpileNative', { localHistoryReadBatch, localHistoryRead });
	const ids = ['a', 'b', 'c'];
	expect(await readLocalHistoryBatch(path, ids)).toEqual(['', null, 'fallback']);
	expect(localHistoryReadBatch).toHaveBeenCalledWith(path, ids);
	expect(localHistoryRead).toHaveBeenCalledExactlyOnceWith(path, 'c');
});

it('uses RPC batch reads if exposed and falls back on older hosts without repeatedly probing', async () => {
	const invoke = vi.fn().mockResolvedValueOnce(['first', 'second']).mockRejectedValueOnce(new Error('unknown channel'));
	const localHistoryRead = vi.fn(async (_path, id) => id);
	vi.stubGlobal('texpileNative', { invoke, localHistoryRead });
	expect(await readLocalHistoryBatch(path, ['a', 'b'])).toEqual(['first', 'second']);
	expect(invoke).toHaveBeenCalledWith('history:readBatch', path, ['a', 'b']);
	expect(await readLocalHistoryBatch(path, ['c'])).toEqual(['c']);
	expect(await readLocalHistoryBatch(path, ['d'])).toEqual(['d']);
	expect(invoke).toHaveBeenCalledTimes(2);
	expect(localHistoryRead).toHaveBeenCalledTimes(2);
});

it('yields before counting and between batches, reading every copy once including across the 25th row', async () => {
	vi.useFakeTimers();
	const localHistoryReadBatch = vi.fn(async (_path: string, ids: string[]) => ids);
	vi.stubGlobal('texpileNative', { localHistoryReadBatch });
	const stats = new Map<string, CopyStats>();
	const done = copyStats(path, entries, '0', stats, new AbortController().signal);
	expect(localHistoryReadBatch).not.toHaveBeenCalled();
	await vi.advanceTimersToNextTimerAsync();
	expect(stats.size).toBe(5);
	expect(stats.get('0')).toEqual({ same: true, words: 2 });
	await vi.advanceTimersByTimeAsync(10);
	expect(stats.size).toBe(25);
	expect(stats.get('24')).toEqual({ same: false, words: 2 });
	await vi.runAllTimersAsync();
	await done;
	expect(stats.get('30')).toEqual({ same: false, words: null });
	expect(localHistoryReadBatch.mock.calls.flatMap(([, ids]) => ids)).toEqual(entries.map((e) => e.id));
});

it('caches pair diffs independently of the current file, invalidating both neighbours of a rewritten copy', async () => {
	const localHistoryRead = vi.fn(async (_path: string, id: string) => id);
	vi.stubGlobal('texpileNative', { localHistoryRead });
	const rows = entries.slice(0, 4);
	const stats = new Map<string, CopyStats>();
	const signal = new AbortController().signal;
	const other = '/paper/other.typ';
	await copyStats(other, rows, '0', stats, signal);
	await copyStats(other, rows, '1', stats, signal);
	expect(stats.get('0')?.same).toBe(false);
	expect(stats.get('1')?.same).toBe(true);
	expect(diffWords).toHaveBeenCalledTimes(3);
	rows[1] = { ...rows[1], timestamp: 2000 };
	await copyStats(other, rows, null, stats, signal);
	expect(diffWords).toHaveBeenCalledTimes(5);
});

it('ignores an in-flight batch and stops reading when the panel closes', async () => {
	const pending = Promise.withResolvers<string[]>();
	const localHistoryReadBatch = vi.fn(() => pending.promise);
	vi.stubGlobal('texpileNative', { localHistoryReadBatch });
	const stats = new Map<string, CopyStats>();
	const controller = new AbortController();
	const done = copyStats(path, entries, null, stats, controller.signal);
	await vi.waitFor(() => expect(localHistoryReadBatch).toHaveBeenCalledOnce());
	controller.abort();
	pending.resolve(['a', 'b', 'c', 'd', 'e', 'f']);
	await done;
	expect(stats.size).toBe(0);
	expect(localHistoryReadBatch).toHaveBeenCalledOnce();
});
