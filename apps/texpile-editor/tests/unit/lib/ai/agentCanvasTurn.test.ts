// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fileMock = vi.hoisted(() => ({
	realRelative: vi.fn(async (_base: string, p: string) => p.replace('/paper/', '')),
	readText: vi.fn(async () => 'hello world')
}));

vi.mock('$lib/files/service/fileService', () => ({ fileService: fileMock }));
vi.mock('$lib/settings', () => ({
	settings: { current: { selectionEditModel: { provider: 'deepseek', model: 'deepseek-chat' } } }
}));
vi.mock('$lib/modals/toaster-svelte', () => ({
	toaster: Object.assign(
		vi.fn(() => ({ dismiss: vi.fn() })),
		{ dismiss: vi.fn(), info: vi.fn(), create: vi.fn(() => 'toast-1') }
	)
}));

import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { provideAgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { pendingPaperEdit, canProposePaperEdit, sendRegionEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
import { setLocale } from '$lib/paraglide/runtime';

const host = {
	openCompareTab: () => {},
	openFile: () => {},
	writeText: vi.fn(async () => {}),
	paperText: (p: string) => (p.endsWith('ch.typ') ? 'line one\nhello world\nline three' : null),
	applyPaperProposal: vi.fn(async () => true),
	flushPendingSave: async () => {},
	selection: () => null
};

let releaseHost: (() => void) | undefined;

beforeEach(() => {
	pendingPaperEdit.current = null;
	workspaceRoot.current = '/paper';
	releaseHost?.();
	releaseHost = provideAgentHost(host);
	fileMock.realRelative.mockImplementation(async (_base: string, p: string) => p.replace('/paper/', ''));
	delete (globalThis as { texpileAgent?: unknown }).texpileAgent;
});
afterEach(() => {
	releaseHost?.();
	pendingPaperEdit.current = null;
	workspaceRoot.current = null;
});

const region = { file: '/paper/ch.typ', fromLine: 2, toLine: 2 };

describe('review-only paper selection proposal', () => {
	it('is only available once a host is present and the bridge vouches for proposals (probe on desktop, flag on plugin hosts)', async () => {
		const { probePaperProposalCapability } = await import('$lib/languages/typst/preview/agentCanvas/paperProposalCapability.svelte');
		expect(canProposePaperEdit()).toBe(false);
		// the DSH / Orca plugin shim: the static flag is the whole contract, there is no probe API
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { supportsPaperProposals: true, run: vi.fn() };
		await probePaperProposalCapability({ force: true });
		expect(canProposePaperEdit()).toBe(true);

		// with the probe API the live answer rules, whatever the flag says: a host reporting not-ok is unavailable
		(globalThis as { texpileAgent?: unknown }).texpileAgent = {
			supportsPaperProposals: true,
			paperProposalStatus: vi.fn(async () => ({ ok: false, error: 'policy not loaded' })),
			run: vi.fn()
		};
		await probePaperProposalCapability({ force: true });
		expect(canProposePaperEdit()).toBe(false);

		(globalThis as { texpileAgent?: unknown }).texpileAgent = {
			supportsPaperProposals: false,
			paperProposalStatus: vi.fn(async () => ({ ok: true })),
			run: vi.fn()
		};
		await probePaperProposalCapability({ force: true });
		expect(canProposePaperEdit()).toBe(true);
	});

	it('waits for review and only applies through host.applyPaperProposal on accept, forwarding model selection', async () => {
		const run = vi.fn(async () => ({ ok: true as const, text: '{"replacement":"rewritten line"}' }));
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { supportsPaperProposals: true, run, cancel: vi.fn() };
		await sendRegionEdit(region, 'polish');
		expect(pendingPaperEdit.current).toMatchObject({ file: 'ch.typ', before: 'hello world', after: 'rewritten line' });
		expect(run).toHaveBeenCalledTimes(1);
		const args = (run as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(args[3]).toBe('dsh');
		expect(args[4]).toEqual({ provider: 'deepseek', model: 'deepseek-chat' });
		expect(host.applyPaperProposal).not.toHaveBeenCalled();

		const ok = await pendingPaperEdit.current!.accept();
		expect(ok).toBe(true);
		expect(host.applyPaperProposal).toHaveBeenCalledWith(
			'/paper/ch.typ',
			'line one\nhello world\nline three',
			'line one\nrewritten line\nline three',
			expect.any(Function)
		);
	});

	it('surfaces real host errors without proposing edits when run fails or returns invalid JSON', async () => {
		(globalThis as { texpileAgent?: unknown }).texpileAgent = {
			supportsPaperProposals: true,
			run: vi.fn(async () => ({ ok: false, error: 'DSH is not installed' })),
			cancel: vi.fn()
		};
		await expect(sendRegionEdit(region, 'polish')).rejects.toThrow('DSH is not installed');
		expect(pendingPaperEdit.current).toBeNull();

		(globalThis as { texpileAgent?: unknown }).texpileAgent = {
			supportsPaperProposals: true,
			run: vi.fn(async () => ({ ok: true, text: 'not json' })),
			cancel: vi.fn()
		};
		await expect(sendRegionEdit(region, 'polish')).rejects.toThrow('Agent did not return a valid edit proposal');
		expect(pendingPaperEdit.current).toBeNull();
	});

	it('rejects outside-workspace files before sending paper text', async () => {
		const run = vi.fn();
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { supportsPaperProposals: true, run, cancel: vi.fn() };
		fileMock.realRelative.mockResolvedValueOnce(null as unknown as string);
		await expect(sendRegionEdit({ ...region, file: '/outside/secret.typ' }, 'polish')).rejects.toThrow();
		expect(run).not.toHaveBeenCalled();
	});

	it('localizes intent and pending-edit validation errors per locale', async () => {
		try {
			for (const [locale, intentMsg, pendingMsg] of [
				['en', 'Write what you want the AI to do first', 'Please resolve the previous edit proposal first'],
				['zh-Hans', '先写一句你想让 AI 做什么', '请先处理上一条修改建议'],
				['zh-Hant', '先寫一句你想讓 AI 做什麼', '請先處理上一條修改建議']
			] as const) {
				setLocale(locale, { reload: false });
				await expect(sendRegionEdit(region, '   ')).rejects.toThrow(intentMsg);

				pendingPaperEdit.current = {
					file: 'ch.typ',
					fromLine: 1,
					toLine: 1,
					intent: 'x',
					before: 'a',
					after: 'b',
					isCurrent: () => true,
					accept: async () => true
				};
				try {
					await expect(sendRegionEdit(region, 'polish')).rejects.toThrow(pendingMsg);
				} finally {
					pendingPaperEdit.current = null;
				}
			}
		} finally {
			setLocale('en', { reload: false });
		}
	});
});
