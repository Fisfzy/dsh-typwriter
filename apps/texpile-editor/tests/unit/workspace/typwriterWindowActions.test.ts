// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

const shimPath = '../../../../../plugin/dsh-typwriter/src/browser/shim.js';
const shim = await readFile(new URL(shimPath, import.meta.url), 'utf8');

afterEach(() => {
	document.body.replaceChildren();
	document.documentElement.lang = '';
});

it.each(['newWindow', 'openFolderNewWindow'] as const)('shows feedback when DSH cannot perform %s', async (action) => {
	document.documentElement.lang = 'zh-Hans';
	const window = {} as { texpileNative: Record<typeof action, () => Promise<void | null>> };
	const fetch = vi.fn();
	runInNewContext(shim, { window, document, fetch, setTimeout: vi.fn() });

	await expect(window.texpileNative[action]()).resolves.toBe(action === 'newWindow' ? undefined : null);
	expect(document.querySelector('[role="status"]')?.textContent).toBe('DSH 不支持打开新的写作台窗口。请使用「文件 → 打开文件夹」。');
	expect(fetch).not.toHaveBeenCalled();
});
