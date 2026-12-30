// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import {
	releaseTypstLsp,
	retryMissingTinymist,
	runningTypstClient,
	stopTypstClient,
	streamTypstDocument,
	typstClient,
	typstServerGen
} from '$lib/languages/typst/intellisense/lspClient';
import { settings } from '$lib/settings';
import { mainFile } from '$lib/workspace/workspaceStore';

const start = vi.fn<TexpileTypstBridge['startLsp']>();
const resolve = vi.fn<TexpileTypstBridge['resolve']>();
let exit: (event: number | null) => void;
let error: (event: unknown) => void;
let backend: (state: { enabled: boolean }) => void;
let receive: (json: string) => void;
let answer = true;

beforeAll(() => {
	window.texpileTypst = {
		startLsp: start,
		stopLsp: vi.fn(),
		resolve,
		onExit: (cb: typeof exit) => (exit = cb),
		onError: (cb: typeof error) => (error = cb),
		onBackendSettings: (cb: typeof backend) => (backend = cb),
		onMessage: (cb: typeof receive) => {
			receive = cb;
			return () => {};
		},
		send(json: string) {
			const msg = JSON.parse(json);
			if (!answer || msg.id === undefined) return;
			const result = msg.method === 'initialize' ? { capabilities: {} } : null;
			receive(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
		}
	} as unknown as TexpileTypstBridge;
});

beforeEach(() => {
	vi.useFakeTimers();
	start.mockReset().mockResolvedValue({ ok: true });
	resolve.mockReset().mockResolvedValue(null);
	answer = true;
});

afterEach(() => {
	stopTypstClient();
	streamTypstDocument(null, null, '');
	mainFile.current = null;
	vi.useRealTimers();
});

it('does not re-arm on exits racing a missing executable, even after idle cleanup', async () => {
	const gen = typstServerGen.current;
	start.mockImplementation(async () => {
		await Promise.resolve();
		exit(null);
		return { ok: false, error: 'Executable not found in $PATH: "tinymist"' };
	});
	for (let i = 0; i < 12; i++) {
		expect(await typstClient('/project')).toBeNull();
		exit(null);
		await vi.advanceTimersByTimeAsync(4);
	}
	releaseTypstLsp();
	await vi.advanceTimersByTimeAsync(30_001);
	expect(await typstClient('/project')).toBeNull();
	expect(start).toHaveBeenCalledTimes(1);
	expect(typstServerGen.current).toBe(gen);
	expect(runningTypstClient('/project')).toBeNull();

	retryMissingTinymist();
	expect(await typstClient('/project')).toBeNull();
	expect(await typstClient('/project')).toBeNull();
	expect(start).toHaveBeenCalledTimes(2);
	start.mockResolvedValue({ ok: true });
	retryMissingTinymist();
	const [first, second] = await Promise.all([typstClient('/project'), typstClient('/project')]);
	expect(first).not.toBeNull();
	expect(second).toBe(first);
	expect(start).toHaveBeenCalledTimes(3);
});

it('handles a rejected spawn and allows a new workspace to start', async () => {
	start.mockRejectedValueOnce(Object.assign(new Error('spawn tinymist'), { code: 'ENOENT' }));
	expect(await typstClient(null)).toBeNull();
	exit(null);
	expect(await typstClient(null)).toBeNull();
	expect(await typstClient('/other')).not.toBeNull();
	expect(start).toHaveBeenCalledTimes(2);
});

it('retries after a real tool directory change or a backend re-enable', async () => {
	const original = settings.current;
	try {
		start.mockResolvedValueOnce({ ok: false, error: 'tinymist missing' }).mockRejectedValueOnce(new Error('tinymist not found'));
		expect(await typstClient('/project')).toBeNull();
		settings.current = { ...original, toolDirs: [...original.toolDirs] };
		flushSync();
		expect(await typstClient('/project')).toBeNull();
		expect(start).toHaveBeenCalledTimes(1);
		settings.current = { ...original, toolDirs: ['/tools'] };
		flushSync();
		expect(await typstClient('/project')).toBeNull();
		backend({ enabled: false });
		expect(await typstClient('/project')).toBeNull();
		expect(start).toHaveBeenCalledTimes(2);
		backend({ enabled: true });
		expect(await typstClient('/project')).not.toBeNull();
		expect(start).toHaveBeenCalledTimes(3);
	} finally {
		backend({ enabled: true });
		settings.current = original;
		flushSync();
	}
});

it('settles queued requests and notifications when tinymist disappears during initialize', async () => {
	answer = false;
	streamTypstDocument('/project', '/project/main.typ', '= Draft');
	const client = await typstClient('/project');
	const pending = client!.request('textDocument/hover', {});
	mainFile.current = '/project/main.typ';
	flushSync();
	await vi.advanceTimersByTimeAsync(0);
	error({ message: 'tinymist executable missing' });
	exit(null);
	await expect(pending).rejects.toMatchObject({ message: expect.stringContaining('tinymist') });
	await vi.advanceTimersByTimeAsync(10_001);
	expect(await typstClient('/project')).toBeNull();
	expect(start).toHaveBeenCalledTimes(1);
});

it('stops on a bare spawn exit when resolution fails, but restarts after a real server crash', async () => {
	answer = false;
	await typstClient('/project');
	exit(null);
	await vi.advanceTimersByTimeAsync(0);
	expect(await typstClient('/project')).toBeNull();
	expect(start).toHaveBeenCalledTimes(1);
	answer = true;
	retryMissingTinymist();
	const client = await typstClient('/project');
	await client!.initializing;
	const gen = typstServerGen.current;
	exit(1);
	await vi.advanceTimersByTimeAsync(0);
	expect(typstServerGen.current).toBe(gen + 1);
	expect(await typstClient('/project')).not.toBeNull();
	expect(start).toHaveBeenCalledTimes(3);
});

it('bounds anonymous startup exits even if the host resolves a stale executable path', async () => {
	answer = false;
	resolve.mockResolvedValue({ command: 'tinymist' } as TinymistInfo);
	for (let i = 0; i < 6; i++) {
		await typstClient('/project');
		exit(null);
		await vi.advanceTimersByTimeAsync(4);
	}
	expect(start).toHaveBeenCalledTimes(2);
	expect(await typstClient('/project')).toBeNull();
});

it('cancels outstanding requests when the executable disappears, while ignoring unrelated errors', async () => {
	const client = await typstClient('/project');
	await client!.initializing;
	await vi.advanceTimersByTimeAsync(0);
	error({ message: 'package not found' });
	expect(runningTypstClient('/project')).toBe(client);
	answer = false;
	const pending = client!.request('textDocument/hover', {});
	// A view disposed before its reply arrives no longer awaits its request.
	void client!.request('textDocument/completion', {});
	await vi.advanceTimersByTimeAsync(0);
	error('spawn tinymist ENOENT');
	await expect(pending).rejects.toMatchObject({ code: -32800 });
	await vi.advanceTimersByTimeAsync(10_001);
	expect(await typstClient('/project')).toBeNull();
	expect(start).toHaveBeenCalledTimes(1);
});
