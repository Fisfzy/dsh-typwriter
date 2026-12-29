// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { McpManagerState, type McpApi, type McpSetItem, type McpSaveRequest } from '$lib/modals/window/mcpManagerState.svelte';

beforeEach(() => {
	setLocale('en', { reload: false });
});
afterEach(() => {
	setLocale('en', { reload: false });
});

const existing = { name: 'lit', url: 'http://127.0.0.1:9000/mcp', hasToken: true };
const NEW_SERVER_URL = 'http://localhost:1234/mcp';

type SaveArg = McpSetItem[] | McpSaveRequest;

function makeApi(over: Partial<McpApi> = {}): McpApi {
	return {
		mcpList: vi.fn(async () => ({ ok: true, servers: [existing], revision: 1 })),
		mcpSet: vi.fn(async (input: SaveArg) => {
			const servers = Array.isArray(input) ? input : input.servers;
			const prevRev = Array.isArray(input) ? 1 : input.expectedRevision;
			return {
				ok: true,
				revision: Number(prevRev) + 1,
				servers: servers.map((s) => ({ name: s.name, url: s.url, hasToken: !!s.token || s.name === 'lit' }))
			};
		}),
		mcpTest: vi.fn(async () => ({ ok: true, tools: 4, serverInfo: { name: 'lit-mcp' } })),
		zoteroToken: vi.fn(async () => ({ ok: true, token: null })),
		...over
	};
}

function setCalls(api: McpApi): SaveArg[] {
	return (api.mcpSet as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as SaveArg);
}

function instanceData(m: McpManagerState): string {
	const { api: _api, ...rest } = m as unknown as Record<string, unknown>;
	return JSON.stringify(rest);
}

describe('McpManagerState', () => {
	it('distinguishes an unsupported host from an explicit empty server list and allows first add on empty', async () => {
		const m = new McpManagerState(() => ({}));
		await m.load();
		expect(m.status).toBe('unsupported');
		expect(m.canMutate).toBe(false);
		expect(m.unsupported).toContain('mcpList');
		expect(m.servers).toBeNull();

		const api = makeApi({
			mcpList: vi.fn(async () => ({ ok: true, servers: [], revision: 5 })),
			mcpSet: vi.fn(async (input: SaveArg) => {
				const servers = Array.isArray(input) ? input : input.servers;
				return {
					ok: true,
					revision: 6,
					servers: servers.map((s) => ({ name: s.name, url: s.url, hasToken: !!s.token }))
				};
			})
		});
		const ok = new McpManagerState(() => api);
		expect(ok.status).toBe('idle');
		expect(ok.canMutate).toBe(false);
		await ok.load();
		expect(ok.status).toBe('ready');
		expect(ok.unsupported).toBe('');
		expect(ok.servers).toEqual([]);
		expect(ok.canMutate).toBe(true);

		expect(await ok.add('first', 'https://mcp.example.com/http', '')).toBeNull();
		expect(setCalls(api)[0]).toEqual({
			servers: [{ name: 'first', url: 'https://mcp.example.com/http' }],
			expectedRevision: 5
		});
		expect(ok.servers).toEqual([{ name: 'first', url: 'https://mcp.example.com/http', hasToken: false }]);
		expect(ok.revision).toBe(6);
	});

	it('keeps only name/url/hasToken in server state and never retains plaintext tokens after load or save', async () => {
		const api = makeApi({
			mcpList: vi.fn(async () => ({ ok: true, servers: [{ ...existing, token: 'tok-secret-123' }], revision: 'r1' }))
		});
		const m = new McpManagerState(() => api);
		await m.load();
		expect(m.servers).toEqual([{ name: 'lit', url: existing.url, hasToken: true }]);
		expect(JSON.stringify(m.servers)).not.toContain('tok-secret-123');
		expect(instanceData(m)).not.toContain('tok-secret-123');

		await m.add('papers', NEW_SERVER_URL, 'fresh-token-456');
		expect(instanceData(m)).not.toContain('fresh-token-456');
		expect(m.servers?.every((s) => Object.keys(s).sort().join(',') === 'hasToken,name,url')).toBe(true);
	});

	it('enters error on failed, rejected or malformed reads and blocks every write entry point', async () => {
		const api = makeApi({
			mcpList: vi.fn(async () => ({ ok: false, error: 'config unreadable', servers: [] }))
		});
		const m = new McpManagerState(() => api);
		await m.load();
		expect(m.status).toBe('error');
		expect(m.loadError).toBe('config unreadable');
		expect(m.canMutate).toBe(false);
		expect(m.servers).toBeNull();

		expect(await m.add('papers', NEW_SERVER_URL, 'secret')).toBeTruthy();
		await m.remove('lit');
		await m.addOrRefreshZotero();
		expect(await m.persist([])).toBe(false);
		expect(api.mcpSet).not.toHaveBeenCalled();
		expect(api.zoteroToken).not.toHaveBeenCalled();

		for (const badList of [
			vi.fn(async () => ({ ok: true })),
			vi.fn(async () => ({ ok: true, servers: [{ name: 'x' }] })),
			vi.fn(async () => ({
				ok: true,
				servers: [
					{ name: 'a', url: 'http://a' },
					{ name: 'a', url: 'http://b' }
				]
			}))
		]) {
			const bad = new McpManagerState(() => makeApi({ mcpList: badList }));
			await bad.load();
			expect(bad.status).toBe('error');
			expect(bad.canMutate).toBe(false);
			expect(bad.servers).not.toEqual([]);
		}

		const throwing = new McpManagerState(() => makeApi({ mcpList: vi.fn(async () => Promise.reject(new Error('ipc down'))) }));
		await throwing.load();
		expect(throwing.status).toBe('error');
		expect(throwing.loadError).toBe('ipc down');
		expect(throwing.canMutate).toBe(false);
	});

	it('keeps the last successful list read-only on later read failure and forbids writes until a successful retry', async () => {
		let healthy = true;
		const api = makeApi({
			mcpList: vi.fn(async () => {
				if (!healthy) return { ok: false, error: 'secure storage locked' };
				return { ok: true, servers: [existing], revision: 3 };
			})
		});
		const m = new McpManagerState(() => api);
		await m.load();
		expect(m.status).toBe('ready');

		healthy = false;
		await m.load();
		expect(m.status).toBe('error');
		expect(m.servers).toEqual([{ name: 'lit', url: existing.url, hasToken: true }]);
		expect(m.canMutate).toBe(false);

		// Underlying storage recovers, but the user has not retried load yet.
		healthy = true;
		expect(m.canMutate).toBe(false);
		expect(await m.add('papers', NEW_SERVER_URL, '')).toBeTruthy();
		await m.remove('lit');
		await m.addOrRefreshZotero();
		expect(api.mcpSet).not.toHaveBeenCalled();

		await m.load();
		expect(m.status).toBe('ready');
		expect(m.loadError).toBe('');
		expect(m.canMutate).toBe(true);
		expect(await m.add('papers', NEW_SERVER_URL, '')).toBeNull();
		expect(m.servers?.map((s) => s.name)).toEqual(['lit', 'papers']);
	});

	it('surfaces real save failures, preserves the confirmed list and requires a successful reload before writing again', async () => {
		const api = makeApi();
		const m = new McpManagerState(() => api);
		await m.load();
		(api.mcpSet as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: 'secure storage unavailable' });

		const err = await m.add('papers', NEW_SERVER_URL, 'tok-save-fail-789');
		expect(err).toBe('secure storage unavailable');
		expect(m.saveError).toBe('secure storage unavailable');
		expect(m.status).toBe('error');
		expect(m.canMutate).toBe(false);
		expect(m.changed).toBe(false);
		expect(m.servers).toEqual([{ name: 'lit', url: existing.url, hasToken: true }]);
		expect(instanceData(m)).not.toContain('tok-save-fail-789');

		// While in post-save error state, further writes are blocked until retry succeeds.
		expect(await m.add('again', NEW_SERVER_URL, '')).toBe('secure storage unavailable');
		await m.remove('lit');
		await m.addOrRefreshZotero();
		expect(api.mcpSet).toHaveBeenCalledTimes(1);

		(api.mcpSet as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: SaveArg) => {
			const servers = Array.isArray(input) ? input : input.servers;
			return {
				ok: true,
				revision: 2,
				servers: servers.map((s) => ({ name: s.name, url: s.url, hasToken: !!s.token }))
			};
		});
		await m.load();
		expect(m.status).toBe('ready');
		expect(m.servers?.map((s) => s.name)).toEqual(['lit']);
		expect(await m.add('papers', NEW_SERVER_URL, 'tok-retry-ok')).toBeNull();
		expect(m.servers?.map((s) => s.name)).toEqual(['lit', 'papers']);

		expect(instanceData(m)).not.toContain('tok-retry-ok');

		// remove failure also preserves the list and scrubs leaked Authorization headers.
		(api.mcpSet as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('write failed Authorization: Bearer header-secret'));
		await m.remove('lit');
		expect(m.status).toBe('error');
		expect(m.servers?.map((s) => s.name)).toEqual(['lit', 'papers']);
		expect(m.saveError).not.toContain('header-secret');
		expect(m.saveError).not.toContain('Bearer');
	});

	it('detects revision conflicts between two windows, never overwrites and requires reload before further writes', async () => {
		let stored = [existing];
		let revision = 1;
		const mainSet = vi.fn(async (input: SaveArg) => {
			if (Array.isArray(input)) throw new Error('new main expects revisioned request');
			if (input.expectedRevision !== revision) {
				return { ok: false, code: 'conflict', error: 'MCP settings changed. Reload before saving.' };
			}
			stored = input.servers.map((s) => ({ name: s.name, url: s.url, hasToken: !!s.token }));
			revision += 1;
			return { ok: true, servers: stored, revision };
		});
		const api = makeApi({
			mcpList: vi.fn(async () => ({ ok: true, servers: stored, revision })),
			mcpSet: mainSet
		});
		const w1 = new McpManagerState(() => api);
		const w2 = new McpManagerState(() => api);
		await w1.load();
		await w2.load();

		expect(await w1.add('w1-server', 'http://localhost:1111/mcp', '')).toBeNull();
		expect(revision).toBe(2);

		const err = await w2.add('w2-server', 'http://localhost:2222/mcp', '');
		expect(err).toBe(m.main_err_mcp_conflict());
		expect(w2.status).toBe('conflict');
		expect(w2.canMutate).toBe(false);
		expect(w2.servers?.map((s) => s.name)).toEqual(['lit']);
		expect(mainSet).toHaveBeenCalledTimes(2);

		// Blocked while in conflict: cannot mutate further.
		await w2.remove('lit');
		await w2.addOrRefreshZotero();
		expect(await w2.add('another', 'http://localhost:3333/mcp', '')).toBeTruthy();
		expect(mainSet).toHaveBeenCalledTimes(2);

		// Reload brings authoritative list and new revision, then writes are allowed again.
		await w2.load();
		expect(w2.status).toBe('ready');
		expect(w2.servers?.map((s) => s.name)).toEqual(['lit', 'w1-server']);
		expect(await w2.add('w2-server', 'http://localhost:2222/mcp', '')).toBeNull();
		expect(w2.servers?.map((s) => s.name)).toEqual(['lit', 'w1-server', 'w2-server']);
	});

	it('rechecks canMutate after async zoteroToken and discards stale results when state changed meanwhile', async () => {
		let release!: (v: { ok: boolean; token: string }) => void;
		const pending = new Promise<{ ok: boolean; token: string }>((res) => {
			release = res;
		});
		const api = makeApi({ zoteroToken: vi.fn(() => pending) });
		const m = new McpManagerState(() => api);
		await m.load();

		const importPromise = m.addOrRefreshZotero();
		// Force state into error via a failing reload while zoteroToken is still pending.
		(api.mcpList as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: 'read failed mid-import' });
		await m.load();
		release({ ok: true, token: 'zotero-temp-token' });
		await importPromise;

		expect(m.status).toBe('error');
		expect(api.mcpSet).not.toHaveBeenCalled();
		expect(instanceData(m)).not.toContain('zotero-temp-token');
	});

	it('falls back to array payload only for legacy main without revision and keeps legacy mcpTest safe', async () => {
		const api = makeApi({
			mcpList: vi.fn(async () => ({ ok: true, servers: [{ ...existing, token: 'legacy-secret-999' }] })),
			mcpSet: vi.fn(async (input: SaveArg) => {
				if (!Array.isArray(input)) throw new Error('legacy main requires array');
				return {
					ok: true,
					servers: input.map((s) => ({ name: s.name, url: s.url, hasToken: !!s.token || s.name === 'lit' }))
				};
			})
		});
		const m = new McpManagerState(() => api);
		await m.load();
		expect(m.revision).toBeNull();
		expect(m.canMutate).toBe(true);
		expect(await m.add('papers', NEW_SERVER_URL, 'legacy-new-tok')).toBeNull();
		expect(Array.isArray(setCalls(api)[0])).toBe(true);
		expect(m.servers).toEqual([
			{ name: 'lit', url: existing.url, hasToken: true },
			{ name: 'papers', url: NEW_SERVER_URL, hasToken: true }
		]);

		await m.test(m.servers![0]);
		expect(api.mcpTest).toHaveBeenCalledWith({ name: 'lit', url: existing.url });
		expect(JSON.stringify((api.mcpTest as ReturnType<typeof vi.fn>).mock.calls)).not.toContain('legacy-secret-999');
		expect(instanceData(m)).not.toContain('legacy-new-tok');
		expect(instanceData(m)).not.toContain('legacy-secret-999');
	});

	it('mcpTest only passes name/url, lets main supply credentials and scrubs leaked headers in results', async () => {
		const api = makeApi({
			mcpTest: vi
				.fn()
				.mockRejectedValueOnce(new Error('connect failed with header Authorization: Bearer abc'))
				.mockResolvedValueOnce({ ok: true, tools: 7 })
		});
		const m = new McpManagerState(() => api);
		await m.load();
		await m.test(m.servers![0]);
		expect(api.mcpTest).toHaveBeenNthCalledWith(1, { name: 'lit', url: existing.url });
		expect(m.results.lit.ok).toBe(false);
		expect(m.results.lit.text).not.toContain('Bearer abc');

		await m.test(m.servers![0]);
		expect(api.mcpTest).toHaveBeenNthCalledWith(2, { name: 'lit', url: existing.url });
		expect(m.results.lit).toEqual({ ok: true, text: 'Connected · 7 tools' });

		const noTest = new McpManagerState(() => makeApi({ mcpTest: undefined }));
		await noTest.load();
		await noTest.test(noTest.servers![0]);
		expect(noTest.results.lit.ok).toBe(false);
		expect(noTest.results.lit.text).toContain('mcpTest');
	});

	it('validates input and keeps omitted tokens out of mcpSet items when blank', async () => {
		const api = makeApi();
		const m = new McpManagerState(() => api);
		await m.load();
		expect(await m.add('bad', 'not-a-url', '')).toContain('http');
		expect(await m.add('texpile', 'http://localhost:1', '')).toContain('reserved');
		expect(await m.add('lit', 'http://localhost:1', '')).toContain('already exists');
		expect(api.mcpSet).not.toHaveBeenCalled();

		await m.add('papers', 'https://mcp.example.com/http', '');
		const req = setCalls(api)[0] as McpSaveRequest;
		expect(Array.isArray(req)).toBe(false);
		expect(req.servers).toHaveLength(2);
		expect('token' in req.servers[0]).toBe(false);
	});

	it('ignores stale async save results after a newer load starts', async () => {
		let finishSave!: (v: { ok: boolean; servers: (typeof existing)[]; revision: number }) => void;
		const slowSave = new Promise<{ ok: boolean; servers: (typeof existing)[]; revision: number }>((res) => {
			finishSave = res;
		});
		const api = makeApi({ mcpSet: vi.fn(() => slowSave) });
		const m = new McpManagerState(() => api);
		await m.load();
		const adding = m.add('papers', NEW_SERVER_URL, 'stale-save-tok');
		expect(m.status).toBe('saving');
		expect(m.canMutate).toBe(false);
		expect(await m.add('other', 'http://localhost:9/mcp', '')).toBeTruthy();

		await m.load();
		finishSave({ ok: true, servers: [], revision: 99 });
		await adding;
		expect(m.status).toBe('ready');
		expect(m.servers?.map((s) => s.name)).toEqual(['lit']);
	});
});
