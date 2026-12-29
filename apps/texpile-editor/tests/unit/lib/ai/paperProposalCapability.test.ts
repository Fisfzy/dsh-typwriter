// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/files/service/fileService', () => ({
	fileService: {
		realRelative: vi.fn(async (_base: string, p: string) => p.replace('/paper/', '')),
		readText: vi.fn(async () => 'hello world')
	}
}));
vi.mock('$lib/modals/toaster-svelte', () => ({
	toaster: Object.assign(
		vi.fn(() => 'toast'),
		{ dismiss: vi.fn(), info: vi.fn(), create: vi.fn(() => 'toast-1') }
	)
}));

import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { provideAgentHost, type AgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { applyAiStateChanged } from '$lib/ai/aiPermission.svelte';
import { canProposePaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
import {
	paperProposalActionLabel,
	paperProposalCapability,
	paperProposalCapabilityReady,
	paperProposalTooltip,
	probePaperProposalCapability,
	retryPaperProposalProbe
} from '$lib/languages/typst/preview/agentCanvas/paperProposalCapability.svelte';
import PaperProposalStatusNote from '$lib/languages/typst/preview/agentCanvas/PaperProposalStatusNote.svelte';
import { setLocale } from '$lib/paraglide/runtime';

const hostA: AgentHost = {
	openCompareTab: () => {},
	openFile: () => {},
	writeText: async () => {},
	paperText: () => 'hello world',
	applyPaperProposal: async () => true,
	flushPendingSave: async () => {},
	selection: () => null
};
const hostB: AgentHost = { ...hostA, paperText: () => 'other host' };

let releaseHost: (() => void) | undefined;
let rev = 40_000;
const aiState = (enabled: boolean) => {
	applyAiStateChanged({ enabled, revision: ++rev });
	flushSync();
};
const bridgeWith = (paperProposalStatus: () => Promise<{ ok: boolean; error?: string; cancelled?: boolean }>) => ({
	paperProposalStatus,
	supportsPaperProposals: false,
	run: vi.fn(),
	cancel: vi.fn(),
	detect: vi.fn(async () => ({})),
	models: vi.fn()
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

beforeEach(() => {
	aiState(true);
	workspaceRoot.current = '/paper';
	releaseHost?.();
	releaseHost = undefined;
	releaseHost = provideAgentHost(hostA);
	delete (globalThis as { texpileAgent?: unknown }).texpileAgent;
	paperProposalCapability.status = 'idle';
	paperProposalCapability.reason = '';
});

afterEach(() => {
	aiState(true);
	releaseHost?.();
	releaseHost = undefined;
	workspaceRoot.current = null;
	delete (globalThis as { texpileAgent?: unknown }).texpileAgent;
});

describe('shared paper proposal capability probe', () => {
	it('honors a flag-only plugin bridge, rejects a bridge with no signal, and lets the probe win over a stale flag', async () => {
		// the DSH / Orca plugin shim advertises supportsPaperProposals and has no probe API: that flag is the
		// capability, so the paper-proposal entry must stay usable there (as before the probe existed)
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { supportsPaperProposals: true, run: vi.fn() };
		await probePaperProposalCapability({ force: true });
		flushSync();
		expect(paperProposalCapability.status).toBe('ready');
		expect(paperProposalCapabilityReady()).toBe(true);
		expect(canProposePaperEdit()).toBe(true);
		expect(paperProposalTooltip()).toBe(paperProposalActionLabel());

		// neither a flag nor a probe: nothing vouches for the host
		(globalThis as { texpileAgent?: unknown }).texpileAgent = { run: vi.fn() };
		await probePaperProposalCapability({ force: true });
		flushSync();
		expect(paperProposalCapability.status).toBe('unavailable');
		expect(canProposePaperEdit()).toBe(false);

		// with the probe API the live answer replaces the non-reactive flag (false here, yet the host is ready)
		const status = vi.fn(async () => ({ ok: true }));
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(status);
		await probePaperProposalCapability({ force: true });
		flushSync();
		expect(status).toHaveBeenCalledTimes(1);
		expect(paperProposalCapability.status).toBe('ready');
		expect(paperProposalCapabilityReady()).toBe(true);
		expect(canProposePaperEdit()).toBe(true);
		expect(paperProposalTooltip()).toBe(paperProposalActionLabel());
	});

	it('shares one in-flight Promise between callers and reactively reaches ready', async () => {
		const d = deferred<{ ok: boolean }>();
		const status = vi.fn(() => d.promise);
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(status);
		const p1 = probePaperProposalCapability({ force: true });
		const p2 = probePaperProposalCapability();
		expect(p1).toBe(p2);
		flushSync();
		expect(paperProposalCapability.status).toBe('probing');
		expect(status).toHaveBeenCalledTimes(1);
		d.resolve({ ok: true });
		await p1;
		flushSync();
		expect(paperProposalCapability.status).toBe('ready');
		expect(canProposePaperEdit()).toBe(true);
	});

	it('surfaces real failure reasons, supports retry, and updates mounted UI reactively', async () => {
		const status = vi
			.fn()
			.mockResolvedValueOnce({ ok: false, error: 'DSH did not load the review-only policy' })
			.mockResolvedValueOnce({ ok: true });
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(status);
		const app = mount(PaperProposalStatusNote, { target: document.body });
		try {
			await retryPaperProposalProbe();
			flushSync();
			expect(paperProposalCapability.status).toBe('unavailable');
			expect(paperProposalCapability.reason).toBe('DSH did not load the review-only policy');
			expect(paperProposalTooltip()).toContain('DSH did not load the review-only policy');
			expect(canProposePaperEdit()).toBe(false);
			expect(document.querySelector('[data-paper-proposal-reason]')?.textContent).toContain('DSH did not load the review-only policy');

			(document.querySelector('[data-paper-proposal-retry]') as HTMLButtonElement).click();
			await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));
			await vi.waitFor(() => expect(paperProposalCapability.status).toBe('ready'));
			flushSync();
			expect(document.querySelector('[data-paper-proposal-reason]')).toBeNull();
			expect(canProposePaperEdit()).toBe(true);
		} finally {
			await unmount(app);
		}
	});

	it('reports a rejected probe as unavailable with its real error message', async () => {
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(async () => {
			throw new Error('Agent services not ready');
		});
		await probePaperProposalCapability({ force: true });
		expect(paperProposalCapability.status).toBe('unavailable');
		expect(paperProposalCapability.reason).toBe('Agent services not ready');
	});

	it('invalidates an in-flight probe on AI off and revision change so late success cannot resurrect ready', async () => {
		const d = deferred<{ ok: boolean }>();
		const status = vi.fn(() => d.promise);
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(status);
		const old = probePaperProposalCapability({ force: true });
		flushSync();
		expect(paperProposalCapability.status).toBe('probing');

		aiState(false);
		expect(paperProposalCapability.status).toBe('disabled');
		expect(canProposePaperEdit()).toBe(false);
		d.resolve({ ok: true });
		await old;
		flushSync();
		expect(paperProposalCapability.status).toBe('disabled');

		aiState(true);
		const d2 = deferred<{ ok: boolean }>();
		status.mockReturnValueOnce(d2.promise);
		const staleRev = probePaperProposalCapability({ force: true });
		aiState(false);
		aiState(true);
		const freshStatus = vi.fn(async () => ({ ok: true }));
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(freshStatus);
		await vi.waitFor(() => expect(freshStatus).toHaveBeenCalled());
		d2.resolve({ ok: true });
		await staleRev;
		flushSync();
		await vi.waitFor(() => expect(paperProposalCapability.status).toBe('ready'));
		expect(paperProposalCapability.reason).toBe('');
	});

	it('invalidates an old probe when the host changes so its late result is ignored', async () => {
		const firstCall = deferred<{ ok: boolean }>();
		const secondCall = deferred<{ ok: boolean }>();
		const status = vi.fn().mockReturnValueOnce(firstCall.promise).mockReturnValueOnce(secondCall.promise);
		(globalThis as { texpileAgent?: unknown }).texpileAgent = bridgeWith(status);
		const first = probePaperProposalCapability({ force: true });
		flushSync();

		releaseHost?.();
		releaseHost = undefined;
		releaseHost = provideAgentHost(hostB);
		flushSync();
		await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));
		firstCall.resolve({ ok: true });
		await first;
		flushSync();
		expect(paperProposalCapability.status).toBe('probing');
		expect(canProposePaperEdit()).toBe(false);

		secondCall.resolve({ ok: true });
		await probePaperProposalCapability();
		flushSync();
		expect(paperProposalCapability.status).toBe('ready');
	});

	it('localizes action label, tooltip suffixes, and AI-disabled bridge reasons per locale', async () => {
		try {
			paperProposalCapability.status = 'idle';
			paperProposalCapability.reason = '';

			setLocale('en', { reload: false });
			expect(paperProposalActionLabel()).toBe('Propose edit for selection');
			expect(paperProposalTooltip()).toBe('Propose edit for selection (not checked yet)');
			paperProposalCapability.status = 'probing';
			expect(paperProposalTooltip()).toBe('Propose edit for selection (checking…)');

			paperProposalCapability.status = 'unavailable';
			paperProposalCapability.reason = 'AI is disabled';
			expect(paperProposalTooltip()).toBe('Propose edit for selection: AI is disabled.');
			expect(paperProposalTooltip()).not.toContain('AI is disabled:');

			setLocale('zh-Hans', { reload: false });
			expect(paperProposalActionLabel()).toBe('圈选生成修改建议，审阅后应用');
			paperProposalCapability.status = 'disabled';
			expect(paperProposalTooltip()).toBe('圈选生成修改建议，审阅后应用（AI 已关闭）');
			paperProposalCapability.status = 'idle';
			expect(paperProposalTooltip()).toBe('圈选生成修改建议，审阅后应用（待检测）');

			setLocale('zh-Hant', { reload: false });
			expect(paperProposalActionLabel()).toBe('圈選產生修改建議，審閱後套用');
			expect(paperProposalTooltip()).toBe('圈選產生修改建議，審閱後套用（待偵測）');
		} finally {
			setLocale('en', { reload: false });
		}
	});
});
