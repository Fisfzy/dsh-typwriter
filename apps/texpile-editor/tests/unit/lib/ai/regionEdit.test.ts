// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { regionEditBusy, scopeMessage, startTempRegionEdit, usesTempAgent, type RegionEditStatus } from '$lib/ai/regionEdit';
import { provideAgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { fileService } from '$lib/files/service/fileService';
import { toaster } from '$lib/modals/toaster-svelte';
import { settings } from '$lib/settings';
import { setLocale } from '$lib/paraglide/runtime';

type ToastOptions = {
	id?: string;
	type?: string;
	title?: string;
	description?: string;
	closable?: boolean;
	action?: { label: string; onClick: () => void };
	meta?: { secondary?: { label: string; onClick: () => void } };
};

const BEFORE = '= Intro\nThe quick alpha fox.\nLine three stays.\n';
const scope = { file: '/paper/main.typ', fromLine: 2, toLine: 2, intent: 'alpha -> beta' };

function status(over: Partial<RegionEditStatus>): RegionEditStatus {
	return {
		ok: true,
		editId: 'region-1',
		state: 'working',
		reason: null,
		agent: 'antigravity',
		model: 'gemini-4-hydrogen',
		reasoningEffort: 'medium',
		effortDropped: false,
		lastMessage: null,
		screen: null,
		files: [],
		partial: false,
		...over
	};
}

let toasts: ToastOptions[];
let disk: string;
let next: RegionEditStatus;
let release: () => void;
const gateway = {
	regionEdit: vi.fn(async (_opts: { cwd: string; text: string }) => status({})),
	regionEditStatus: vi.fn(async (_id: string) => next),
	regionEditFinish: vi.fn(async (_id: string, _keep: boolean) => ({ ok: true, reverted: [] as string[] })),
	regionEditOpen: vi.fn(async (_id: string) => ({ ok: true }))
};
const host = {
	openCompareTab: vi.fn(),
	openFile: vi.fn(),
	writeText: vi.fn(async (_path: string, _content: string) => {}),
	paperText: () => null,
	applyPaperProposal: vi.fn(async () => true),
	flushPendingSave: vi.fn(async () => {}),
	selection: () => null
};

const last = () => toasts[toasts.length - 1];

beforeEach(() => {
	// the toasts are catalogued since 1.10: what they say is checked in the catalog's own words
	setLocale('zh-Hans', { reload: false });
	vi.useFakeTimers();
	toasts = [];
	disk = BEFORE;
	next = status({});
	vi.spyOn(toaster, 'create').mockImplementation(((o: ToastOptions) => {
		toasts.push(o);
		return o.id ?? 'toast';
	}) as never);
	vi.spyOn(toaster, 'dismiss').mockImplementation((() => {}) as never);
	vi.spyOn(fileService, 'readText').mockImplementation(async () => disk);
	vi.stubGlobal('texpileSession', gateway);
	release = provideAgentHost(host);
	settings.current = { ...settings.current, regionEditTarget: undefined } as never;
});

afterEach(async () => {
	// leave no edit pending for the next test
	if (regionEditBusy()) {
		next = status({ state: 'done' });
		await vi.advanceTimersByTimeAsync(1000);
		last()?.action?.onClick();
		await vi.advanceTimersByTimeAsync(0);
	}
	release();
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	setLocale('en', { reload: false });
});

it('says when a change leaves the selected lines or characters', () => {
	const after = BEFORE.replace('alpha', 'beta');
	expect(scopeMessage(scope, BEFORE, after)).toBeNull();
	expect(scopeMessage(scope, BEFORE, after.replace('Line three', 'Line 3'))).toMatch(/圈选范围 L2–2 之外/);
	const chars = { ...scope, fromChar: 18, toChar: 23 }; // "alpha"
	expect(scopeMessage(chars, BEFORE, after)).toBeNull();
	expect(scopeMessage(chars, BEFORE, BEFORE.replace('The quick alpha fox.', 'A rewritten line.'))).toMatch(/超出了选中的第 18..23 个字符/);
});

it('uses the temporary agent only when the host offers it and the settings do not send edits to the chat', () => {
	expect(usesTempAgent()).toBe(true);
	settings.current = { ...settings.current, regionEditTarget: 'chat' } as never;
	expect(usesTempAgent()).toBe(false);
	settings.current = { ...settings.current, regionEditTarget: 'temp' } as never;
	vi.stubGlobal('texpileSession', { modelCatalog: async () => ({}) });
	expect(usesTempAgent()).toBe(false);
});

it('runs the edit, brings the change in, asks keep or revert, and reverting closes the agent', async () => {
	const ends: unknown[] = [];
	const onEnd = (e: Event) => ends.push((e as CustomEvent).detail);
	window.addEventListener('typwriter:agent-turn-end', onEnd);
	try {
		await startTempRegionEdit(scope, '[AG-EDIT] file:///paper/main.typ#L2:2', '/paper');
		expect(host.flushPendingSave).toHaveBeenCalledOnce();
		expect(gateway.regionEdit).toHaveBeenCalledWith({ cwd: '/paper', text: '[AG-EDIT] file:///paper/main.typ#L2:2' });
		expect(last()).toMatchObject({ type: 'loading', closable: false, action: { label: '取消' } });
		expect(last().description).toContain('antigravity · gemini-4-hydrogen · medium');
		expect(regionEditBusy()).toBe(true);
		// one edit at a time: the next selection waits for this one's decision
		await expect(startTempRegionEdit(scope, 'x', '/paper')).rejects.toThrow(/还没确认/);

		disk = BEFORE.replace('alpha', 'beta');
		next = status({ state: 'done', lastMessage: 'SPIKE-DONE', files: [{ path: 'main.typ', status: 'modified', added: 1, removed: 1 }] });
		await vi.advanceTimersByTimeAsync(1000);
		await vi.waitFor(() => expect(last().title).toBe('圈选修改完成'));
		expect(host.writeText).toHaveBeenCalledWith('/paper/main.typ', disk);
		expect(ends).toMatchObject([{ type: 'turn/end', sessionId: 'region-1', regionEdit: true }]);
		expect(last()).toMatchObject({
			type: 'success',
			closable: false,
			action: { label: '确认保留' },
			meta: { secondary: { label: '回退' } }
		});
		expect(last().description).toContain('main.typ +1 −1');
		expect(last().description).toContain('AGENT: SPIKE-DONE');

		gateway.regionEditFinish.mockResolvedValueOnce({ ok: true, reverted: ['main.typ'] });
		disk = BEFORE;
		last().meta!.secondary!.onClick();
		await vi.waitFor(() => expect(last().title).toBe('已回退圈选修改'));
		expect(gateway.regionEditFinish).toHaveBeenCalledWith('region-1', false);
		expect(host.writeText).toHaveBeenLastCalledWith('/paper/main.typ', BEFORE);
		expect(regionEditBusy()).toBe(false);
	} finally {
		window.removeEventListener('typwriter:agent-turn-end', onEnd);
	}
});

it('flags a change outside the selection, and keeping it closes the agent without reverting', async () => {
	await startTempRegionEdit(scope, 'edit', '/paper');
	disk = BEFORE.replace('alpha', 'beta').replace('Line three', 'Line 3');
	next = status({ state: 'done', files: [{ path: 'main.typ', status: 'modified', added: 2, removed: 2 }] });
	await vi.advanceTimersByTimeAsync(1000);
	await vi.waitFor(() => expect(last().title).toBe('修改超出了圈选范围'));
	expect(last().type).toBe('warning');
	expect(last().description).toMatch(/之外/);

	last().action!.onClick();
	await vi.waitFor(() => expect(last().title).toBe('已保留圈选修改'));
	expect(gateway.regionEditFinish).toHaveBeenCalledWith('region-1', true);
	expect(regionEditBusy()).toBe(false);
});

it('an agent waiting in its terminal can be opened in Orca or cancelled', async () => {
	const ends: unknown[] = [];
	const onEnd = (e: Event) => ends.push((e as CustomEvent).detail);
	window.addEventListener('typwriter:agent-turn-end', onEnd);
	try {
		await startTempRegionEdit(scope, 'edit', '/paper');
		next = status({
			state: 'attention',
			reason: 'terminal-prompt',
			screen: ['WARNING: Claude Code running in Bypass Permissions mode', '  ❯ No, exit']
		});
		await vi.advanceTimersByTimeAsync(1000);
		await vi.waitFor(() => expect(last().title).toBe('临时 AGENT 在等你处理'));
		expect(last().description).toContain('Bypass Permissions mode');
		expect(last()).toMatchObject({ type: 'warning', action: { label: '在 Orca 中打开' }, meta: { secondary: { label: '取消' } } });

		last().action!.onClick();
		expect(gateway.regionEditOpen).toHaveBeenCalledWith('region-1');

		last().meta!.secondary!.onClick();
		await vi.waitFor(() => expect(gateway.regionEditFinish).toHaveBeenCalledWith('region-1', false));
		expect(ends).toMatchObject([{ type: 'turn/aborted', stopReason: 'cancelled' }]);
		await vi.waitFor(() => expect(regionEditBusy()).toBe(false));
	} finally {
		window.removeEventListener('typwriter:agent-turn-end', onEnd);
	}
});

it('a launch the host refuses is reported to the caller and leaves nothing pending', async () => {
	gateway.regionEdit.mockResolvedValueOnce({ ok: false, error: 'Agent claude model haiku does not support effort low.' } as never);
	await expect(startTempRegionEdit(scope, 'edit', '/paper')).rejects.toThrow(/does not support effort/);
	expect(regionEditBusy()).toBe(false);
	expect(toasts).toHaveLength(0);
});
