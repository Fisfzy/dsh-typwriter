import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteExplicitSave } from '$lib/languages/typst/compile/compileOnSave';
import { nativeBridge } from '$lib/workspace/fileSystem';

vi.mock('$lib/workspace/fileSystem', () => ({ nativeBridge: vi.fn() }));
vi.mock('$lib/modals/toaster-svelte', () => ({ toaster: { success: vi.fn(), error: vi.fn() } }));
vi.mock('$lib/ai/agentPanel/agentHost.svelte', () => ({ agentHost: {} }));

describe('Typst explicit-save compile', () => {
	const compileProject = vi.fn<(path: string) => Promise<void>>();

	beforeEach(() => {
		vi.useFakeTimers();
		compileProject.mockReset().mockResolvedValue(undefined);
		vi.mocked(nativeBridge).mockReturnValue({ compileProject } as unknown as ReturnType<typeof nativeBridge>);
	});

	afterEach(() => vi.useRealTimers());

	it('passes the last saved Typst path in a batch', async () => {
		noteExplicitSave('/paper/first.typ');
		noteExplicitSave('/paper/second.typ');
		noteExplicitSave('/paper/references.bib');
		await vi.advanceTimersByTimeAsync(300);
		expect(compileProject.mock.calls).toEqual([['/paper/second.typ']]);
	});

	it('passes the latest pending save to the next compile while one is running', async () => {
		const first = Promise.withResolvers<void>();
		compileProject.mockReturnValueOnce(first.promise);
		noteExplicitSave('/paper/first.typ');
		await vi.advanceTimersByTimeAsync(300);
		noteExplicitSave('/paper/second.typ');
		await vi.advanceTimersByTimeAsync(300);
		noteExplicitSave('/paper/third.typ');
		await vi.advanceTimersByTimeAsync(300);
		expect(compileProject.mock.calls).toEqual([['/paper/first.typ']]);
		first.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(compileProject.mock.calls).toEqual([['/paper/first.typ'], ['/paper/third.typ']]);
	});
});
