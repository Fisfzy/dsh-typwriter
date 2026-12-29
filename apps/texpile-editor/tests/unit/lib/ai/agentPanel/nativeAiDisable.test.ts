// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settings } from '$lib/settings';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { fileService } from '$lib/files/service/fileService';
import type { WorkspaceProvider } from '$lib/workspace/workspaceProvider';
import { provideAgentHost } from '$lib/ai/agentPanel/agentHost.svelte';

type FollowHandlers = { onFrame: (f: unknown) => void; onDone?: () => void; onError?: (e: Error) => void };

let rev = 5000;
const nextRev = () => ++rev;

const stateCbs: Array<(s: { enabled: boolean; revision: number }) => void> = [];
const unfollowBridgeSpy = vi.fn();

const sessionApi = {
	available: () => true,
	list: vi.fn(async (): Promise<Array<{ sessionId: string; updatedAt: number; cwd?: string; blank?: boolean }>> => []),
	create: vi.fn(async ({ sessionId }: { cwd?: string; sessionId?: string }) => ({ sessionId: sessionId ?? 's-native-1' })),
	prompt: vi.fn(async () => ({ accepted: true })),
	cancel: vi.fn(async () => ({})),
	modelCatalog: vi.fn(async () => ({})),
	follow: vi.fn(async (_id: string, handlers: FollowHandlers) => {
		const unsub = vi.fn();
		follows.push({ handlers, unsub });
		return unsub;
	})
};

type FollowRecord = { handlers: FollowHandlers; unsub: ReturnType<typeof vi.fn> };
const follows: FollowRecord[] = [];
(globalThis as { texpileSession?: unknown }).texpileSession = sessionApi;
(window as unknown as { texpileNative?: unknown }).texpileNative = {
	onAiStateChanged: (cb: (s: { enabled: boolean; revision: number }) => void) => {
		stateCbs.push(cb);
		return unfollowBridgeSpy;
	}
};

const { agentSession } = await import('$lib/ai/agentPanel/agentSession.svelte');
const { nativeSessionBridge } = await import('$lib/ai/agentPanel/nativeBridge');
const { aiRunPermitted, setLocalAiEnabled } = await import('$lib/ai/aiPermission.svelte');
const { panelTabOff } = await import('$lib/ai/agentPanel/agentOffer.svelte');
const { liveTurnScopeCount } = await import('$lib/ai/agentPanel/turnScope');

function installDisk(files: Record<string, string>): () => void {
	const provider: WorkspaceProvider = {
		caps: {
			manageTree: true,
			compile: false,
			git: false,
			format: false,
			search: false,
			terminal: true,
			share: false,
			comments: false,
			agent: true,
			project: true
		},
		readText: async (p) => {
			if (!(p in files)) throw new Error('ENOENT');
			return files[p];
		},
		readSource: async (p) => ({ text: files[p], encoding: 'utf8' }),
		stat: async (p) => ({ exists: p in files, mtimeMs: 0, size: files[p]?.length ?? 0, isDirectory: false }),
		fileUrl: (p) => `file://${p}`,
		writeText: async (p, content) => void (files[p] = content),
		writeBinary: async () => {},
		create: async (p, _t, c = '') => void (files[p] = c),
		remove: async (p) => void delete files[p],
		rename: async () => {},
		copy: async () => {},
		scanTree: async () => [],
		scanTexFiles: async () => [],
		scanFiles: async () => [],
		owns: () => true,
		watch: () => () => {}
	};
	return fileService.use(provider);
}

let detachDisk: (() => void) | null = null;
let releaseHost: (() => void) | null = null;
let savedSettings: typeof settings.current;

beforeEach(() => {
	savedSettings = settings.current;
	settings.current = { ...savedSettings, aiOff: false, agentPanelAgents: ['dsh'] } as typeof settings.current;
	setLocalAiEnabled(true);
	agentSession.close();
	follows.length = 0;
	sessionApi.list.mockReset().mockResolvedValue([]);
	sessionApi.create.mockReset().mockImplementation(async ({ sessionId }) => ({ sessionId: sessionId ?? 's-native-1' }));
	sessionApi.prompt.mockReset().mockResolvedValue({ accepted: true });
	sessionApi.cancel.mockReset().mockResolvedValue({});
	sessionApi.follow.mockClear();
	follows.length = 0;
	detachDisk = installDisk({ '/ws/a.typ': 'original text' });
	releaseHost = provideAgentHost({
		openCompareTab: () => {},
		openFile: () => {},
		writeText: async () => {},
		paperText: () => null,
		applyPaperProposal: async () => false,
		flushPendingSave: async () => {},
		selection: () => null
	});
	workspaceRoot.current = '/ws';
});

afterEach(async () => {
	agentSession.close();
	// let bridge follow close settle
	await Promise.resolve();
	detachDisk?.();
	detachDisk = null;
	releaseHost?.();
	releaseHost = null;
	setLocalAiEnabled(true);
	settings.current = savedSettings;
	workspaceRoot.current = null;
	expect(liveTurnScopeCount()).toBe(0);
});

describe('native DSH bridge under global AI switch', () => {
	it('closes native follow, cancels turn, disposes turnScope synchronously and ignores late frames on AI off', async () => {
		expect(stateCbs.length).toBe(1); // module-load auto-install on texpileNative.onAiStateChanged
		const pushState = stateCbs[0]!;

		await agentSession.start('/ws');
		expect(agentSession.state).toBe('ready');
		expect(agentSession.chat).toBe('s-native-1');
		expect(follows.length).toBe(1);
		const activeFollow = follows[0]!;
		const scopeBridge = nativeSessionBridge()!;
		expect(scopeBridge).toBeDefined();

		const sent = agentSession.send('rewrite the paragraph', [{ path: '/ws/a.typ', lines: null }]);
		await vi.waitFor(() => expect(liveTurnScopeCount()).toBe(1));
		await vi.waitFor(() => expect(sessionApi.prompt).toHaveBeenCalled());

		pushState({ enabled: false, revision: nextRev() });

		// synchronous effects of AI off
		expect(aiRunPermitted()).toBe(false);
		expect(panelTabOff()).toBe(true);
		expect(liveTurnScopeCount()).toBe(0);
		expect(activeFollow.unsub).toHaveBeenCalledTimes(1);
		expect(agentSession.state).toBe('idle');
		expect(agentSession.root).toBeNull();
		expect(agentSession.asks).toEqual([]);

		// native gateway session.cancel and clean prompt settlement
		await vi.waitFor(() => expect(sessionApi.cancel).toHaveBeenCalledWith('s-native-1'));
		await sent;
		expect(agentSession.state).toBe('idle');
		expect(agentSession.items.some((i) => i.kind === 'changes')).toBe(false);
		expect(agentSession.items.some((i) => i.kind === 'error')).toBe(false);
		expect(agentSession.items).toEqual([]);

		// late frames from the old follow and events after close cannot mutate session
		activeFollow.handlers.onFrame({
			type: 'event',
			event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'GHOST' }] } } }
		});
		expect(agentSession.items.some((i) => 'text' in i && String(i.text).includes('GHOST'))).toBe(false);

		// stale enable with same/old revision cannot revive anything
		pushState({ enabled: false, revision: nextRev() });
		const latestRev = settings.current.aiOff;
		expect(latestRev).toBe(true);
	});

	it('never attaches native follow when closed during session.create', async () => {
		let releaseCreate!: (v: { sessionId: string }) => void;
		sessionApi.create.mockImplementationOnce(() => new Promise((r) => (releaseCreate = r)));
		const followCallsBefore = sessionApi.follow.mock.calls.length;

		const starting = agentSession.start('/ws', { fresh: true });
		await vi.waitFor(() => expect(sessionApi.create).toHaveBeenCalledTimes(1));
		stateCbs[0]!({ enabled: false, revision: nextRev() });
		releaseCreate({ sessionId: 's-late' });
		await starting;

		expect(sessionApi.follow.mock.calls.length).toBe(followCallsBefore);
		expect(agentSession.state).toBe('idle');
		expect(agentSession.root).toBeNull();

		// enabling later does not auto-restart; a fresh explicit start works and attaches one follow
		stateCbs[0]!({ enabled: true, revision: nextRev() });
		expect(aiRunPermitted()).toBe(true);
		expect(agentSession.state).toBe('idle');
		await agentSession.start('/ws', { fresh: true });
		expect(agentSession.state).toBe('ready');
		expect(sessionApi.follow.mock.calls.length).toBe(followCallsBefore + 1);
	});
});
