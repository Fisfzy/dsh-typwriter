// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type ListItem = {
	sessionId: string;
	updatedAt: number;
	cwd?: string;
	blank?: boolean;
	title?: string | null;
	agent?: string | null;
	model?: string | null;
	reasoningEffort?: string | null;
	launched?: boolean;
};

let list: ListItem[];
const gateway = {
	list: vi.fn(async () => list),
	create: vi.fn(async (opts: { cwd?: string; sessionId?: string }) => ({ sessionId: opts.sessionId ?? 'fresh-draft' })),
	follow: vi.fn(async () => () => {}),
	prompt: vi.fn(async () => ({ accepted: true })),
	cancel: vi.fn(async () => ({})),
	renameSession: vi.fn(async (_id: string, title: string) => ({ ok: true, title })),
	forgetSession: vi.fn(async (_id: string) => ({ ok: true }))
};

/** a fresh nativeBridge module: it reads the saved pins when it loads, as on a page reload */
async function reload() {
	vi.resetModules();
	return (await import('$lib/ai/agentPanel/nativeBridge')).nativeSessionBridge()!;
}

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal('texpileSession', gateway);
	list = [
		{ sessionId: 'chat-new', updatedAt: 20, cwd: '/paper', title: 'newest', agent: 'claude', model: null, launched: true },
		{
			sessionId: 'chat-old',
			updatedAt: 10,
			cwd: '/paper',
			title: 'older',
			agent: 'antigravity',
			model: 'gemini-x',
			reasoningEffort: 'medium',
			launched: true
		},
		{ sessionId: 'other-1', updatedAt: 30, cwd: '/other', title: 'other paper', agent: 'claude', launched: true }
	];
});

afterEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

it('returns to the chat last open for this paper after a reload, migrating the old single pin', async () => {
	// what older builds saved, and then could never match again after a reload
	localStorage.setItem('texpile:agent-session-pin', JSON.stringify({ root: '/paper', id: 'chat-old' }));
	let bridge = await reload();
	await bridge.start({ cwd: '/paper' });
	expect(gateway.create).toHaveBeenLastCalledWith({ cwd: '/paper', sessionId: 'chat-old' });
	expect(JSON.parse(localStorage.getItem('texpile:agent-session-pins')!)).toEqual({ '/paper': 'chat-old' });
	expect(localStorage.getItem('texpile:agent-session-pin')).toBeNull();

	// each paper keeps its own: opening another paper does not move this one's
	await bridge.start({ cwd: '/other' });
	expect(gateway.create).toHaveBeenLastCalledWith({ cwd: '/other', sessionId: 'other-1' });
	bridge.close();
	bridge = await reload();
	await bridge.start({ cwd: '/paper' });
	expect(gateway.create).toHaveBeenLastCalledWith({ cwd: '/paper', sessionId: 'chat-old' });
	bridge.close();
});

it('falls back to the newest chat when the pinned one is gone, and a fresh start pins the new draft', async () => {
	localStorage.setItem('texpile:agent-session-pins', JSON.stringify({ '/paper': 'deleted-chat' }));
	const bridge = await reload();
	await bridge.start({ cwd: '/paper' });
	expect(gateway.create).toHaveBeenLastCalledWith({ cwd: '/paper', sessionId: 'chat-new' });
	await bridge.start({ cwd: '/paper', fresh: true });
	expect(gateway.create).toHaveBeenLastCalledWith({ cwd: '/paper', sessionId: undefined });
	expect(JSON.parse(localStorage.getItem('texpile:agent-session-pins')!)).toEqual({ '/paper': 'fresh-draft' });
	bridge.close();
});

/** the chat list as the session reads it: a structured result since 1.10, an error when the host gave none */
async function chatsOf(bridge: Awaited<ReturnType<typeof reload>>): Promise<Array<{ id: string; title: string | null }>> {
	const r = await bridge.chats();
	if (!Array.isArray(r)) {
		expect(r.ok).toBe(true);
		return r.ok ? r.chats : [];
	}
	return r;
}

it("lists this paper's chats with the agent and model each runs, and renames or drops them", async () => {
	const bridge = await reload();
	await bridge.start({ cwd: '/paper' });
	// Orca's host lists Typwriter's conversations only, none marked in this page's storage yet: all of them show
	const chats = await chatsOf(bridge);
	expect(chats.map((c) => c.id)).toEqual(['chat-new', 'chat-old']);
	expect(chats[1]).toMatchObject({ title: 'older', agent: 'antigravity', model: 'gemini-x', reasoningEffort: 'medium', launched: true });

	expect(await bridge.renameChat!('chat-old', '  Methods pass ')).toEqual({ ok: true });
	expect(gateway.renameSession).toHaveBeenCalledWith('chat-old', 'Methods pass');
	expect((await chatsOf(bridge)).find((c) => c.id === 'chat-old')?.title).toBe('Methods pass');

	expect(await bridge.forgetChat!('chat-old')).toEqual({ ok: true });
	expect(gateway.forgetSession).toHaveBeenCalledWith('chat-old');
	// the one open is never dropped, and a refusal by the host is passed on as it was given
	expect(await bridge.forgetChat!('chat-new')).toMatchObject({ ok: false });
	expect(gateway.forgetSession).toHaveBeenCalledTimes(1);
	gateway.renameSession.mockResolvedValueOnce({ ok: false, error: 'Unknown conversation' } as never);
	expect(await bridge.renameChat!('nope', 'x')).toEqual({ ok: false, error: 'Unknown conversation' });
	bridge.close();
});

it("keeps DSH's rule where the host lists every chat in the folder: only the ones Typwriter opened show", async () => {
	// no `launched` on the items: DSH's list, where Typwriter's own mark is what keeps the others out
	list = [
		{ sessionId: 'mine', updatedAt: 20, cwd: '/paper', blank: false },
		{ sessionId: 'someone-elses', updatedAt: 10, cwd: '/paper', blank: false }
	];
	const bridge = await reload();
	await bridge.start({ cwd: '/paper' });
	expect((await chatsOf(bridge)).map((c) => c.id)).toEqual(['mine']);
	expect(JSON.parse(localStorage.getItem('texpile:agent-session-metadata')!)).toMatchObject({ mine: { typwriter: true } });
	bridge.close();
});
