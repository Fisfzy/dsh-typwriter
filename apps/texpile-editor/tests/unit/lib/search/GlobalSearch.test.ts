// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import GlobalSearch from '$lib/search/GlobalSearch.svelte';
import { fileService } from '$lib/files/service/fileService';
import { collabHost } from '$lib/collab/hostStore.svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/files/service/fileService', () => ({ fileService: { search: vi.fn() } }));
vi.mock('$lib/collab/hostStore.svelte', () => ({ collabHost: { unsavedFiles: vi.fn(() => []) } }));

type Response = Awaited<ReturnType<typeof fileService.search>>;
const search = vi.mocked(fileService.search);
let app: Record<string, unknown> | undefined;

function matches(text: string): Response {
	return { results: [{ file: '/ws/a.typ', rel: 'a.typ', matches: [{ line: 1, text }] }], truncated: false };
}

function typeQuery(value: string) {
	const input = document.querySelector('input')!;
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

beforeEach(() => {
	vi.useFakeTimers();
	app = mount(GlobalSearch, { target: document.body, props: { root: '/ws', onOpen: vi.fn(), onClose: vi.fn() } });
	flushSync();
});

afterEach(async () => {
	if (app) await unmount(app);
	vi.useRealTimers();
	vi.clearAllMocks();
});

it('keeps the latest results when the first search finishes last', async () => {
	const first = Promise.withResolvers<Response>();
	search.mockReturnValueOnce(first.promise).mockResolvedValueOnce(matches('second result'));
	typeQuery('first');
	await vi.advanceTimersByTimeAsync(250);
	typeQuery('second');
	await vi.advanceTimersByTimeAsync(250);
	expect(document.body.textContent).toContain('second result');

	first.resolve({ ...matches('first result'), truncated: true, error: 'old error' });
	await vi.advanceTimersByTimeAsync(0);
	expect(document.body.textContent).toContain('second result');
	expect(document.body.textContent).not.toMatch(/first result|old error/);
	expect(collabHost.unsavedFiles).toHaveBeenCalledTimes(1);
});

it('invalidates in-flight work during debounce and clears loading and results on an empty query', async () => {
	const first = Promise.withResolvers<Response>();
	const second = Promise.withResolvers<Response>();
	search.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
	typeQuery('first');
	await vi.advanceTimersByTimeAsync(250);
	typeQuery('second');
	first.reject(new Error('obsolete failure'));
	await vi.advanceTimersByTimeAsync(100);
	expect(document.body.textContent).toContain(m.globalsearch_searching());
	expect(document.body.textContent).not.toContain('obsolete failure');
	await vi.advanceTimersByTimeAsync(150);
	typeQuery('  ');
	second.resolve(matches('second result'));
	await vi.advanceTimersByTimeAsync(250);
	expect(document.body.textContent).not.toContain(m.globalsearch_searching());
	expect(document.body.textContent).not.toContain('second result');
	expect(search).toHaveBeenCalledTimes(2);
	expect(collabHost.unsavedFiles).not.toHaveBeenCalled();
});

it('drops the pending debounce on clear or unmount', async () => {
	typeQuery('cleared');
	typeQuery('');
	await vi.advanceTimersByTimeAsync(250);
	expect(search).not.toHaveBeenCalled();
	typeQuery('debounced');
	await unmount(app!);
	app = undefined;
	await vi.advanceTimersByTimeAsync(250);
	expect(search).not.toHaveBeenCalled();
});

it('ignores a response arriving after unmount', async () => {
	const pending = Promise.withResolvers<Response>();
	search.mockReturnValueOnce(pending.promise);
	typeQuery('pending');
	await vi.advanceTimersByTimeAsync(250);
	await unmount(app!);
	app = undefined;
	pending.resolve(matches('pending result'));
	await vi.advanceTimersByTimeAsync(250);
	expect(search).toHaveBeenCalledTimes(1);
	expect(collabHost.unsavedFiles).not.toHaveBeenCalled();
});
