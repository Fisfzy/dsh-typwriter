// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import { nativeSessionBridge } from '$lib/ai/agentPanel/nativeBridge';
import type { AcpBridge } from '$lib/ai/agentPanel/acpBridge';
import type { PromptResult } from '$lib/ai/agentPanel/agentPanel.types';
import { createTurnScope, liveTurnScopeCount, noteTurnScopeAfterWrite } from '$lib/ai/agentPanel/turnScope';
import { provideAgentHost } from '$lib/ai/agentPanel/agentHost.svelte';
import { readBefore, readRevertRecord } from '$lib/ai/agentPanel/changes/agentBefore';
import { revertChange } from '$lib/ai/agentPanel/changes/agentChanges';
import { FileWriter } from '$lib/buffers/fileWriter';
import { toaster } from '$lib/modals/toaster-svelte';
import { fileService } from '$lib/files/service/fileService';
import { fileUriOf } from '$lib/files/identity/fileUris';
import type { FileChange } from '$lib/files/changes/fileChanges';
import type { WorkspaceProvider } from '$lib/workspace/workspaceProvider';
import { TextBuffers } from '$lib/buffers/textBuffers';
import { workspaceRoot } from '$lib/workspace/workspaceStore';

const ROOT = '/ws';
const FILE = '/ws/a.typ';

(globalThis as { texpileSession?: unknown }).texpileSession = {
	available: () => true,
	create: async () => ({ sessionId: 's1' }),
	prompt: async () => ({ accepted: true }),
	cancel: async () => {},
	list: async () => [],
	page: async () => null,
	follow: async () => () => {}
};

const nativeBridge = nativeSessionBridge()!;

type DiskEnv = {
	disk: Record<string, string>;
	detach: () => void;
	emitWatch: (path: string) => void;
	readCounts: Map<string, number>;
	setReadGate: (gate: ((path: string, count: number) => Promise<void> | void) | null) => void;
};

function installDisk(initial: Record<string, string>): DiskEnv {
	const disk = { ...initial };
	const readCounts = new Map<string, number>();
	let watchFn: ((changes: FileChange[]) => void) | null = null;
	let gate: ((path: string, count: number) => Promise<void> | void) | null = null;
	const provider: WorkspaceProvider = {
		caps: {
			manageTree: true,
			compile: false,
			git: false,
			format: false,
			search: false,
			terminal: false,
			share: false,
			comments: false,
			agent: true,
			project: true
		},
		readText: async (p) => {
			const count = (readCounts.get(p) ?? 0) + 1;
			readCounts.set(p, count);
			if (gate) await gate(p, count);
			if (!(p in disk)) throw new Error(`ENOENT: ${p}`);
			return disk[p];
		},
		readSource: async (p) => ({ text: disk[p], encoding: 'utf8' }),
		stat: async (p) => ({ exists: p in disk, mtimeMs: 0, size: disk[p]?.length ?? 0, isDirectory: false }),
		fileUrl: (p) => `file://${p}`,
		writeText: async (p, content) => void (disk[p] = content),
		writeBinary: async () => {},
		create: async (p, _type, content = '') => {
			if (p in disk) throw new Error(`EEXIST: ${p}`);
			disk[p] = content;
		},
		remove: async (p) => void delete disk[p],
		rename: async (from, to) => {
			if (!(from in disk)) throw new Error(`ENOENT: ${from}`);
			if (to in disk) throw new Error(`EEXIST: ${to}`);
			disk[to] = disk[from];
			delete disk[from];
		},
		copy: async (from, to) => {
			if (to in disk) throw new Error(`EEXIST: ${to}`);
			disk[to] = disk[from];
		},
		scanTree: async () => [],
		scanTexFiles: async () => [],
		scanFiles: async () => [],
		owns: () => true,
		watch: (cb) => {
			watchFn = cb;
			return () => {
				watchFn = null;
			};
		}
	};
	const detach = fileService.use(provider);
	return {
		disk,
		detach,
		readCounts,
		setReadGate: (g) => {
			gate = g;
		},
		emitWatch: (p) => watchFn?.([{ type: 'updated', resource: fileUriOf(p) }])
	};
}

function makeAcpBridge(over: Partial<AcpBridge> = {}): AcpBridge {
	return {
		detect: vi.fn(async () => ({})),
		start: vi.fn(async () => ({ ok: true as const, agent: 'codex' as const })),
		prompt: vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: [] })),
		cancel: vi.fn(),
		answer: () => {},
		setConfig: vi.fn(async () => {}),
		chats: vi.fn(async () => []),
		openChat: vi.fn(async () => ({ ok: true })),
		close: vi.fn(),
		onEvent: vi.fn(() => () => {}),
		...over
	};
}

function changesItems(s: AgentSession) {
	return s.items.filter((i) => i.kind === 'changes');
}

function hostFor(flushPendingSave: () => Promise<void> = async () => {}) {
	return provideAgentHost({
		openCompareTab: () => {},
		openFile: () => {},
		writeText: async () => {},
		paperText: () => null,
		applyPaperProposal: async () => false,
		flushPendingSave,
		selection: () => null
	});
}

async function startReadySession(bridge: AcpBridge, root = ROOT) {
	const s = new AgentSession(() => bridge);
	await s.start(root);
	s.receive({ type: 'state', state: 'ready', chat: 'c1' });
	return s;
}

let cleanups: Array<() => void> = [];
function track<T extends { detach: () => void }>(env: T): T {
	cleanups.push(() => env.detach());
	return env;
}
function trackRelease(release: () => void): void {
	cleanups.push(release);
}

beforeEach(() => {
	workspaceRoot.current = ROOT;
	vi.spyOn(nativeBridge, 'start').mockResolvedValue({ ok: true, agent: 'dsh' });
});

afterEach(() => {
	for (const fn of cleanups.reverse()) fn();
	cleanups = [];
	vi.restoreAllMocks();
	workspaceRoot.current = null;
});

describe('change source per host', () => {
	it('Electron ACP uses only main r.changes (even empty after excluding a user save) and never arms turnScope', async () => {
		const env = track(installDisk({ [FILE]: 'before' }));
		let scopesDuringPrompt = -1;
		const bridge = makeAcpBridge({
			prompt: vi.fn(async (): Promise<PromptResult> => {
				scopesDuringPrompt = liveTurnScopeCount();
				env.disk[FILE] = 'user save excluded by main';
				return { ok: true, stopReason: 'end_turn', changes: [] };
			})
		});
		trackRelease(hostFor());
		const s = await startReadySession(bridge);
		await s.send('edit', [{ path: FILE, lines: null }]);
		expect(scopesDuringPrompt).toBe(0);
		expect(liveTurnScopeCount()).toBe(0);
		expect(changesItems(s)).toHaveLength(0);

		const mainChanges = [
			{ path: '/ws/b.typ', kind: 'modified' as const, before: 'B0', after: { kind: 'text' as const, text: 'B-main-end' } }
		];
		bridge.prompt = vi.fn(async () => ({ ok: true, stopReason: 'end_turn', changes: mainChanges }));
		await s.send('edit again', [{ path: FILE, lines: null }]);
		const cards = changesItems(s);
		expect(cards).toHaveLength(1);
		if (cards[0].kind !== 'changes') throw new Error('expected changes item');
		expect(cards[0].files.map((f) => f.path)).toEqual(['/ws/b.typ']);
		const ref = cards[0].files[0].ref!;
		expect(readBefore(ref)).toBe('B0');
		expect(readRevertRecord(ref)?.after).toEqual({ kind: 'text', text: 'B-main-end' });
	});

	it('native DSH keeps renderer supplementary snapshot with before and turn-end after from collect', async () => {
		const env = track(installDisk({ [FILE]: 'U0' }));
		const prompt = vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			expect(liveTurnScopeCount()).toBe(1);
			env.disk[FILE] = 'A1';
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		await s.send('rewrite', [{ path: FILE, lines: null }]);
		expect(prompt).toHaveBeenCalledTimes(1);
		expect(liveTurnScopeCount()).toBe(0);
		const cards = changesItems(s);
		expect(cards).toHaveLength(1);
		if (cards[0].kind !== 'changes') throw new Error('expected changes item');
		expect(cards[0].files[0]).toMatchObject({ path: FILE, change: 'modified' });
		const ref = cards[0].files[0].ref!;
		expect(readBefore(ref)).toBe('U0');
		expect(readRevertRecord(ref)?.after).toEqual({ kind: 'text', text: 'A1' });
	});

	it('native DSH advances baseline through afterWrite so a user-only save is excluded', async () => {
		const env = track(installDisk({ [FILE]: 'U0' }));
		const buffers = new TextBuffers(
			ROOT,
			{
				readBytes: async (p) => new TextEncoder().encode(env.disk[p]),
				writeText: async (p, content) => fileService.writeText(p, content),
				listFiles: async () => []
			},
			(r, rel) => `${r}/${rel}`
		);
		buffers.hooks = { afterWrite: noteTurnScopeAfterWrite, diskChanged: async () => false };
		await buffers.ensure('a.typ');
		cleanups.push(() => buffers.destroy());

		vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			buffers.fold('a.typ', 'user saved U');
			expect(await buffers.save('a.typ')).toBe(true);
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		await s.send('edit', [{ path: FILE, lines: null }]);
		expect(env.disk[FILE]).toBe('user saved U');
		expect(changesItems(s)).toHaveLength(0);
		expect(liveTurnScopeCount()).toBe(0);
	});

	it('native DSH reports before as the user last saved U when the agent writes A after it', async () => {
		const env = track(installDisk({ [FILE]: 'U0' }));
		vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			env.disk[FILE] = 'user U';
			noteTurnScopeAfterWrite(FILE, 'user U');
			env.disk[FILE] = 'agent A';
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		await s.send('edit', [{ path: FILE, lines: null }]);
		const cards = changesItems(s);
		expect(cards).toHaveLength(1);
		if (cards[0].kind !== 'changes') throw new Error('expected changes item');
		expect(readBefore(cards[0].files[0].ref!)).toBe('user U');
		expect(readRevertRecord(cards[0].files[0].ref!)?.after).toEqual({ kind: 'text', text: 'agent A' });
	});

	it('native DSH handles window file operations via onDidRunOperation without treating ordinary watcher events as user saves', async () => {
		const env = track(installDisk({ [FILE]: '0', '/ws/moved.typ': 'm0' }));
		vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			// user moves /ws/a.typ away and a new unrelated write lands at the old name: candidate excluded
			await fileService.rename(FILE, '/ws/renamed-by-user.typ');
			env.disk[FILE] = 'recreated by user';
			// agent edits another candidate; a plain watcher event arrives (not an afterWrite)
			env.disk['/ws/moved.typ'] = 'agent edit';
			env.emitWatch('/ws/moved.typ');
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		await s.send('edit', [
			{ path: FILE, lines: null },
			{ path: '/ws/moved.typ', lines: null }
		]);
		const cards = changesItems(s);
		expect(cards).toHaveLength(1);
		if (cards[0].kind !== 'changes') throw new Error('expected changes item');
		expect(cards[0].files.map((f) => f.path)).toEqual(['/ws/moved.typ']);
	});

	it('end-to-end native card reverts to the user-saved text through FileWriter and refuses a later save', async () => {
		const env = track(installDisk({ [FILE]: 'U' }));
		const buffers = new TextBuffers(
			ROOT,
			{
				readBytes: async (p) => new TextEncoder().encode(env.disk[p]),
				writeText: async (p, content) => fileService.writeText(p, content),
				listFiles: async () => []
			},
			(r, rel) => `${r}/${rel}`
		);
		const relOf = (p: string) => (p.startsWith(ROOT + '/') ? p.slice(ROOT.length + 1) : null);
		const writer = new FileWriter({
			getLoadedPath: () => null,
			isGuest: () => false,
			files: () => buffers,
			keyOf: relOf
		});
		buffers.hooks = { afterWrite: noteTurnScopeAfterWrite, diskChanged: async () => false };
		await buffers.ensure('a.typ');
		cleanups.push(() => buffers.destroy());

		trackRelease(
			provideAgentHost({
				openCompareTab: () => {},
				openFile: () => {},
				writeText: async (p, c) => fileService.writeText(p, c),
				paperText: (p) => writer.textOf(p),
				applyPaperProposal: (p, expected, next, stillValid) => writer.replaceIfUnchanged(p, expected, next, stillValid),
				revertFileIfUnchanged: (p, expectedAfter, before, stillValid) => writer.revertIfUnchanged(p, expectedAfter, before, stillValid),
				restoreDeletedFile: (p, before, stillValid) => writer.restoreDeleted(p, before, stillValid),
				flushPendingSave: async () => {},
				selection: () => null
			})
		);

		vi.spyOn(nativeBridge, 'prompt').mockImplementationOnce(async () => {
			env.disk[FILE] = 'A';
			writer.adoptDisk(FILE, 'A');
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		const s = await startReadySession(nativeBridge);
		await s.send('edit', [{ path: FILE, lines: null }]);
		const first = changesItems(s)[0];
		if (first.kind !== 'changes') throw new Error('expected changes item');

		// 正常回退恢复 U，然后用户再次保存 U3：第二张卡若再有轮次也回退不了新保存内容
		expect(await revertChange(first.files[0])).toBe(true);
		expect(writer.textOf(FILE)).toBe('U');
		await writer.flushAndWait();
		expect(env.disk[FILE]).toBe('U');

		const secondPrompt = vi.spyOn(nativeBridge, 'prompt').mockImplementationOnce(async () => {
			env.disk[FILE] = 'A2';
			writer.adoptDisk(FILE, 'A2');
			return { ok: true, stopReason: 'end_turn', changes: [] };
		});
		await s.send('edit again', [{ path: FILE, lines: null }]);
		expect(secondPrompt).toHaveBeenCalledTimes(2);
		const cards = changesItems(s);
		const second = cards.at(-1)!;
		if (second.kind !== 'changes') throw new Error('expected second changes item');
		buffers.fold(relOf(FILE)!, 'user U3');
		expect(await writer.save(FILE)).toBe(true);
		const err = vi.spyOn(toaster, 'error').mockImplementation(() => 'toast' as never);
		expect(await revertChange(second.files[0])).toBe(false);
		expect(writer.textOf(FILE)).toBe('user U3');
		expect(err).toHaveBeenCalledTimes(1);
	});

	it('turnScope collect produces missing after for deleted candidates and disposes listeners', async () => {
		const env = track(installDisk({ [FILE]: 'D0' }));
		const bridge = makeAcpBridge();
		const scope = createTurnScope({
			conversation: 1,
			turnId: 1,
			bridge,
			root: ROOT,
			paths: [FILE],
			isValid: () => true
		});
		try {
			await scope.ready;
			// agent deletes directly on disk (not through the window's fileService operation)
			delete env.disk[FILE];
			const changes = await scope.collect();
			expect(changes).toEqual([{ path: FILE, kind: 'deleted', before: 'D0', after: { kind: 'missing' } }]);
		} finally {
			scope.dispose();
			scope.dispose();
		}
		expect(liveTurnScopeCount()).toBe(0);
	});
});

describe('single-turn lifecycle and cancellation timing', () => {
	it('cancel during flushPendingSave never builds a scope or calls prompt', async () => {
		const env = track(installDisk({ [FILE]: '0' }));
		const gate = Promise.withResolvers<void>();
		const flush = vi.fn(() => gate.promise);
		trackRelease(hostFor(flush));
		const prompt = vi.spyOn(nativeBridge, 'prompt');
		const s = await startReadySession(nativeBridge);

		const pending = s.send('edit', [{ path: FILE, lines: null }]);
		s.cancel();
		gate.resolve();
		await pending;

		expect(prompt).not.toHaveBeenCalled();
		expect(liveTurnScopeCount()).toBe(0);
		expect(changesItems(s)).toHaveLength(0);
		expect(env.disk[FILE]).toBe('0');
	});

	it('cancel or fresh during snapshot build disposes scope and never calls prompt', async () => {
		for (const action of ['cancel', 'fresh'] as const) {
			const env = track(installDisk({ [FILE]: '0' }));
			const gate = Promise.withResolvers<void>();
			const entered = Promise.withResolvers<void>();
			env.setReadGate(async () => {
				entered.resolve();
				await gate.promise;
			});
			trackRelease(hostFor());
			const prompt = vi.spyOn(nativeBridge, 'prompt');
			const s = await startReadySession(nativeBridge);
			const pending = s.send('edit', [{ path: FILE, lines: null }]);
			await entered.promise;
			expect(liveTurnScopeCount()).toBe(1);
			if (action === 'cancel') s.cancel();
			else await s.start(ROOT, { fresh: true });
			expect(liveTurnScopeCount()).toBe(0);
			env.setReadGate(null);
			gate.resolve();
			await pending;
			expect(prompt).not.toHaveBeenCalled();
			expect(changesItems(s)).toHaveLength(0);
			s.close();
		}
	});

	it('cancel during prompt never collects native supplementary changes', async () => {
		const env = track(installDisk({ [FILE]: '0' }));
		const gate = Promise.withResolvers<void>();
		vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			await gate.promise;
			return { ok: true, stopReason: 'cancelled', changes: [] };
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		const pending = s.send('edit', [{ path: FILE, lines: null }]);
		await vi.waitFor(() => expect(liveTurnScopeCount()).toBe(1));
		s.cancel();
		expect(liveTurnScopeCount()).toBe(0);
		env.disk[FILE] = 'half-written by cancelled turn';
		gate.resolve();
		await pending;
		expect(changesItems(s)).toHaveLength(0);
		expect(liveTurnScopeCount()).toBe(0);
	});

	it('cancel during collect drops old changes and old finally never disposes the next turn scope', async () => {
		const env = track(installDisk({ [FILE]: '0' }));
		const collectGate = Promise.withResolvers<void>();
		const collectEntered = Promise.withResolvers<void>();
		const prompt2 = Promise.withResolvers<PromptResult>();
		let promptCalls = 0;
		vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
			promptCalls += 1;
			if (promptCalls === 1) {
				env.disk[FILE] = 'A1';
				return { ok: true, stopReason: 'end_turn', changes: [] };
			}
			return prompt2.promise;
		});
		env.setReadGate(async (_p, count) => {
			if (count === 2) {
				collectEntered.resolve();
				await collectGate.promise;
			}
		});
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		const send1 = s.send('turn 1', [{ path: FILE, lines: null }]);
		await collectEntered.promise;

		s.cancel();
		expect(liveTurnScopeCount()).toBe(0);
		s.receive({ type: 'state', state: 'ready', chat: 'c1' });
		const send2 = s.send('turn 2', [{ path: FILE, lines: null }]);
		await vi.waitFor(() => expect(liveTurnScopeCount()).toBe(1));
		await vi.waitFor(() => expect(promptCalls).toBe(2));

		// let turn 1's collect read finish: its finally must only release its own scope
		env.setReadGate(null);
		collectGate.resolve();
		await send1;
		expect(changesItems(s)).toHaveLength(0);
		expect(liveTurnScopeCount()).toBe(1);

		env.disk[FILE] = 'A2';
		prompt2.resolve({ ok: true, stopReason: 'end_turn', changes: [] });
		await send2;
		expect(changesItems(s)).toHaveLength(1);
		if (changesItems(s)[0].kind !== 'changes') throw new Error('expected changes');
		expect(readRevertRecord(changesItems(s)[0].files[0].ref!)?.after).toEqual({ kind: 'text', text: 'A2' });
		expect(liveTurnScopeCount()).toBe(0);
	});

	it('prompt exception invalidates the scope and releases resources in finally', async () => {
		track(installDisk({ [FILE]: '0' }));
		vi.spyOn(nativeBridge, 'prompt').mockRejectedValue(new Error('gateway gone'));
		trackRelease(hostFor());
		const s = await startReadySession(nativeBridge);
		await s.send('edit', [{ path: FILE, lines: null }]);
		expect(liveTurnScopeCount()).toBe(0);
		expect(changesItems(s)).toHaveLength(0);
		expect(s.items.some((i) => i.kind === 'error' && i.text === 'gateway gone')).toBe(true);
		expect(s.state).toBe('ready');
	});

	it('closing the session or losing the workspace during prompt invalidates native changes', async () => {
		for (const how of ['close', 'workspace'] as const) {
			const env = track(installDisk({ [FILE]: '0' }));
			const gate = Promise.withResolvers<void>();
			vi.spyOn(nativeBridge, 'prompt').mockImplementation(async () => {
				await gate.promise;
				return { ok: true, stopReason: 'end_turn', changes: [] };
			});
			trackRelease(hostFor());
			const s = await startReadySession(nativeBridge);
			const pending = s.send('edit', [{ path: FILE, lines: null }]);
			await vi.waitFor(() => expect(liveTurnScopeCount()).toBe(1));
			env.disk[FILE] = 'agent wrote before close';
			if (how === 'close') s.close();
			else {
				workspaceRoot.current = null;
				env.detach(); // workspace unmount releases its file provider
			}
			expect(liveTurnScopeCount()).toBe(0);
			gate.resolve();
			await pending;
			expect(changesItems(s)).toHaveLength(0);
			expect(liveTurnScopeCount()).toBe(0);
			workspaceRoot.current = ROOT;
		}
	});
});
