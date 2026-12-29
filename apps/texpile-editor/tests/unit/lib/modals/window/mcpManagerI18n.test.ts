// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import { McpManagerState, type McpApi } from '$lib/modals/window/mcpManagerState.svelte';

const server = { name: 'lit', url: 'http://127.0.0.1:9000/mcp', hasToken: false };

function readyApi(over: Partial<McpApi> = {}): McpApi {
	return {
		mcpList: vi.fn(async () => ({ ok: true, servers: [server], revision: 1 })),
		mcpSet: vi.fn(async () => ({ ok: true, servers: [server], revision: 2 })),
		...over
	};
}

afterEach(() => {
	setLocale('en', { reload: false });
});

describe('McpManagerState main-error localization', () => {
	it.each([
		['en', 'MCP settings changed in another window. Reload before saving.'],
		['zh-Hans', 'MCP 配置已被其他窗口修改，请重新加载后再保存。'],
		['zh-Hant', 'MCP 配置已被其他視窗修改，請重新載入後再儲存。']
	] as const)('localizes main conflict errors in %s by code and by exact main string', async (locale, expected) => {
		setLocale(locale, { reload: false });
		for (const result of [
			{ ok: false, code: 'conflict', error: 'some raw conflict detail' },
			{ ok: false, code: 'conflict', error: 'MCP settings changed. Reload before saving.' },
			{ ok: false, conflict: true, error: 'MCP settings changed. Reload before saving.' }
		]) {
			const state = new McpManagerState(() => readyApi({ mcpSet: vi.fn(async () => result) }));
			await state.load();
			expect(await state.add('papers', 'http://localhost:1234/mcp', '')).toBe(expected);
			expect(state.status).toBe('conflict');
			expect(state.saveError).toBe(expected);
		}
	});

	it('maps English main conflict text without a code through localizeMainResultError', async () => {
		setLocale('zh-Hans', { reload: false });
		const state = new McpManagerState(() =>
			readyApi({ mcpSet: vi.fn(async () => ({ ok: false, error: 'MCP settings changed. Reload before saving.' })) })
		);
		await state.load();
		await state.add('papers', 'http://localhost:1234/mcp', '');
		expect(state.saveError).toBe(m.main_err_mcp_conflict());
		expect(state.status).toBe('error');
	});

	it.each([
		['en', 'Cannot read MCP settings or credentials from secure storage.'],
		['zh-Hans', '无法从安全存储读取 MCP 设置或凭据。'],
		['zh-Hant', '無法從安全儲存讀取 MCP 設定或憑證。']
	] as const)('localizes unreadable secure-storage errors on load in %s', async (locale, expected) => {
		setLocale(locale, { reload: false });
		const byCode = new McpManagerState(() =>
			readyApi({ mcpList: vi.fn(async () => ({ ok: false, code: 'unreadable', error: 'raw detail' })) })
		);
		await byCode.load();
		expect(byCode.status).toBe('error');
		expect(byCode.loadError).toBe(expected);

		const byText = new McpManagerState(() =>
			readyApi({ mcpList: vi.fn(async () => ({ ok: false, error: 'Cannot read MCP settings or credentials from secure storage' })) })
		);
		await byText.load();
		expect(byText.loadError).toBe(expected);
	});

	it('localizes zotero and mcpTest bridge errors via main error map', async () => {
		setLocale('zh-Hant', { reload: false });
		const state = new McpManagerState(() =>
			readyApi({
				zoteroToken: vi.fn(async () => ({ ok: false, error: 'Zotero token unavailable' })),
				mcpTest: vi.fn(async () => ({ ok: false, error: 'Invalid or duplicate HTTP MCP server' }))
			})
		);
		await state.load();
		await state.addOrRefreshZotero();
		expect(state.zoteroNote).toBe(m.main_err_zotero_token_unavailable());

		await state.test(server);
		expect(state.results.lit.text).toBe(localizeMainError('Invalid or duplicate HTTP MCP server'));
	});

	it('still redacts secrets and Authorization headers after localizing and caps length at 240', async () => {
		const secret = 'super-secret-token-value';
		const longDetail = `${secret} ${'x'.repeat(300)} Authorization: Bearer ${secret}`;
		const state = new McpManagerState(() => readyApi({ mcpSet: vi.fn(async () => ({ ok: false, error: longDetail })) }));
		await state.load();
		const err = await state.add('papers', 'http://localhost:1234/mcp', secret);
		expect(err).not.toContain(secret);
		expect(err).not.toContain('Bearer');
		expect(err!.length).toBeLessThanOrEqual(240);
		expect(state.saveError.length).toBeLessThanOrEqual(240);
	});

	it('localizes add() validation messages in English and Simplified Chinese', async () => {
		const state = new McpManagerState(() => readyApi());
		await state.load();

		setLocale('en', { reload: false });
		expect(await state.add('   ', 'http://localhost:1/mcp', '')).toBe('Name and URL are required');
		expect(await state.add('texpile', 'http://localhost:1/mcp', '')).toBe('Name texpile is reserved for the built-in MCP server');
		expect(await state.add('ok', 'ftp://localhost:1/mcp', '')).toBe('URL must be an address starting with http:// or https://');
		expect(await state.add('lit', 'http://localhost:1/mcp', '')).toBe('A server named lit already exists');

		setLocale('zh-Hans', { reload: false });
		expect(await state.add('', '', '')).toBe('名称和 URL 不能为空');
		expect(await state.add('texpile', 'http://localhost:1/mcp', '')).toBe('名称 texpile 为内置 MCP 保留');
		expect(await state.add('ok', 'ftp://localhost:1/mcp', '')).toBe('URL 必须是 http:// 或 https:// 开头的地址');
		expect(await state.add('lit', 'http://localhost:1/mcp', '')).toBe('同名服务器 lit 已存在');
	});
});
