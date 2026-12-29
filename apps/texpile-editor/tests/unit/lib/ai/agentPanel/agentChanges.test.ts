// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canRevert, revertChange } from '$lib/ai/agentPanel/changes/agentChanges';
import { keepBefore, readBefore } from '$lib/ai/agentPanel/changes/agentBefore';
import { agentHost, provideAgentHost, type AgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { toaster } from '$lib/modals/toaster-svelte';
import { setLocale } from '$lib/paraglide/runtime';
import type { ChangedFile, TurnChange } from '$lib/ai/agentPanel/agentPanel.types';

function hostMock(over: Partial<AgentHost> = {}): AgentHost {
	return {
		openCompareTab: vi.fn(),
		openFile: vi.fn(),
		writeText: vi.fn(async () => {}),
		paperText: () => null,
		applyPaperProposal: vi.fn(async () => false),
		revertFileIfUnchanged: vi.fn(async () => true),
		restoreDeletedFile: vi.fn(async () => true),
		flushPendingSave: async () => {},
		selection: () => null,
		...over
	};
}

function kept(change: Partial<TurnChange> & { path: string }): ChangedFile {
	const [file] = keepBefore([{ kind: 'modified', before: 'before', after: { kind: 'text', text: 'after' }, ...change }]);
	return file;
}

let release: () => void = () => {};

beforeEach(() => {
	(window as unknown as { texpileNative?: unknown }).texpileNative = { fsOp: vi.fn(async () => ({ ok: true })) };
});

afterEach(() => {
	setLocale('en', { reload: false });
	release();
	release = () => {};
	vi.restoreAllMocks();
	delete (window as unknown as { texpileNative?: unknown }).texpileNative;
});

describe('agentChanges safe revert', () => {
	it('only offers revert when before exists and the turn-end version is usable', () => {
		expect(canRevert(kept({ path: '/w/a.tex', after: undefined }))).toBe(false);
		expect(canRevert(kept({ path: '/w/a.tex', after: { kind: 'unknown' } }))).toBe(false);
		expect(canRevert(kept({ path: '/w/a.tex', after: { kind: 'missing' } }))).toBe(false);
		expect(canRevert(kept({ path: '/w/a.tex', kind: 'added', before: null }))).toBe(false);
		expect(canRevert(kept({ path: '/w/a.tex' }))).toBe(true);

		let live = true;
		const [stale] = keepBefore([{ path: '/w/b.tex', kind: 'modified', before: 'b0', after: { kind: 'text', text: 'b1' } }], {
			stillValid: () => live
		});
		expect(canRevert(stale)).toBe(true);
		live = false;
		expect(canRevert(stale)).toBe(false);
	});

	it('offers deleted restore only with missing turn-end version and an exclusive-create host', () => {
		const [file] = keepBefore([{ path: '/w/gone.tex', kind: 'deleted', before: 'content', after: { kind: 'missing' } }]);
		expect(canRevert(file)).toBe(true);
		delete (window as unknown as { texpileNative?: unknown }).texpileNative;
		expect(canRevert(file)).toBe(false);

		const [legacy] = keepBefore([{ path: '/w/legacy.tex', kind: 'deleted', before: 'c' }]);
		expect(canRevert(legacy)).toBe(false);
	});

	it('reverts through FileWriter strict entry with expectedAfter and before, never writeText', async () => {
		const host = hostMock();
		release = provideAgentHost(host);
		const file = kept({ path: '/w/a.tex' });
		const ref = file.ref!;
		expect(readBefore(ref)).toBe('before');
		expect(await revertChange(file)).toBe(true);
		expect(host.revertFileIfUnchanged).toHaveBeenCalledWith('/w/a.tex', 'after', 'before', expect.any(Function));
		expect(host.writeText).not.toHaveBeenCalled();
	});

	it('keeps user content and shows a reason when strict revert refuses', async () => {
		const err = vi.spyOn(toaster, 'error').mockImplementation(() => 'toast' as never);
		const host = hostMock({ revertFileIfUnchanged: vi.fn(async () => false) });
		release = provideAgentHost(host);
		expect(await revertChange(kept({ path: '/w/a.tex' }))).toBe(false);
		expect(host.writeText).not.toHaveBeenCalled();
		expect(err).toHaveBeenCalledTimes(1);
		expect(err.mock.calls[0][0].title).toBe('Could not revert file');
		expect(err.mock.calls[0][0].description).toContain('current content was kept');
		expect(err.mock.calls[0][0].duration).toBe(8000);
	});

	it('localizes revert failure titles and reasons across locales', async () => {
		const err = vi.spyOn(toaster, 'error').mockImplementation(() => 'toast' as never);
		const host = hostMock({ revertFileIfUnchanged: vi.fn(async () => false) });
		release = provideAgentHost(host);

		setLocale('zh-Hans', { reload: false });
		expect(await revertChange(kept({ path: '/w/a.tex' }))).toBe(false);
		expect(err.mock.lastCall?.[0]).toMatchObject({
			title: '无法回退文件',
			description: '文件在轮次结束后已有新变化、未保存编辑或保存冲突，已保留当前内容。'
		});

		setLocale('zh-Hant', { reload: false });
		expect(await revertChange(kept({ path: '/w/a.tex' }))).toBe(false);
		expect(err.mock.lastCall?.[0]).toMatchObject({
			title: '無法回復檔案',
			description: '檔案在回合結束後已有新變更、未儲存編輯或儲存衝突，已保留目前內容。'
		});
	});

	it('explains when a revert record is missing in the active locale', async () => {
		const err = vi.spyOn(toaster, 'error').mockImplementation(() => 'toast' as never);
		release = provideAgentHost(hostMock());
		setLocale('zh-Hans', { reload: false });
		expect(await revertChange({ path: '/w/no-ref.tex', change: 'modified', ref: undefined } as unknown as ChangedFile)).toBe(false);
		expect(err.mock.lastCall?.[0].description).toBe('没有可安全回退的版本记录。');
		setLocale('en', { reload: false });
		expect(await revertChange({ path: '/w/no-ref.tex', change: 'modified', ref: undefined } as unknown as ChangedFile)).toBe(false);
		expect(err.mock.lastCall?.[0].description).toBe('No safe revert version record is available.');
	});

	it('does not call the writer at all when the session is no longer current', async () => {
		const err = vi.spyOn(toaster, 'error').mockImplementation(() => 'toast' as never);
		const host = hostMock();
		release = provideAgentHost(host);
		const [file] = keepBefore([{ path: '/w/a.tex', kind: 'modified', before: 'b', after: { kind: 'text', text: 'a' } }], {
			stillValid: () => false
		});
		expect(await revertChange(file)).toBe(false);
		expect(host.revertFileIfUnchanged).not.toHaveBeenCalled();
		expect(host.writeText).not.toHaveBeenCalled();
		expect(err).toHaveBeenCalledTimes(1);
	});

	it('restores a deleted file exclusively and reports failure without overwriting', async () => {
		const host = hostMock({ restoreDeletedFile: vi.fn(async () => false) });
		release = provideAgentHost(host);
		const [file] = keepBefore([{ path: '/w/gone.tex', kind: 'deleted', before: 'old text', after: { kind: 'missing' } }]);
		expect(canRevert(file)).toBe(true);
		expect(await revertChange(file)).toBe(false);
		expect(host.restoreDeletedFile).toHaveBeenCalledWith('/w/gone.tex', 'old text', expect.any(Function));
		expect(host.writeText).not.toHaveBeenCalled();
	});

	it('exposes no agentHost fallback when a host lacks strict revert methods', async () => {
		const host = hostMock({ revertFileIfUnchanged: undefined });
		release = provideAgentHost(host);
		expect(agentHost.current?.revertFileIfUnchanged).toBeUndefined();
		expect(await revertChange(kept({ path: '/w/a.tex' }))).toBe(false);
		expect(host.writeText).not.toHaveBeenCalled();
	});
});
