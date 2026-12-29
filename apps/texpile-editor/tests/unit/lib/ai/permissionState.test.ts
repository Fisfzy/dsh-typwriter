// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import {
	permissionState,
	patchState,
	loadPermission,
	selectPermission,
	permLabel,
	permissionOptions
} from '$lib/ai/agentPanel/permissionState.svelte';

beforeEach(() => {
	setLocale('en', { reload: false });
	patchState({ preset: 'workspace-write', loaded: false, available: false, error: '', confirming: false, pending: null });
});
afterEach(() => {
	setLocale('en', { reload: false });
	delete (window as unknown as { texpileAgent?: unknown }).texpileAgent;
});

describe('permissionState', () => {
	it('stays unavailable when permissionGet or permissionSet is missing, so no fake preset menu shows', async () => {
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { permissionGet: vi.fn(async () => ({ preset: 'read-only' })) };
		loadPermission();
		expect(permissionState.current.available).toBe(false);

		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {};
		patchState({ loaded: false });
		loadPermission();
		expect(permissionState.current).toMatchObject({ loaded: true, available: false });
	});

	it('marks available only after a successful permissionGet and keeps preset unchanged on failed permissionSet', async () => {
		const permissionGet = vi.fn(async () => ({ ok: true, preset: 'read-only' }));
		const permissionSet = vi.fn(async () => ({ ok: false, error: 'no profile file' }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = { permissionGet, permissionSet };
		loadPermission(true);
		await vi.waitFor(() => expect(permissionState.current.loaded).toBe(true));
		expect(permissionState.current).toMatchObject({ available: true, preset: 'read-only' });

		selectPermission('danger-full-access');
		expect(permissionState.current.confirming).toBe(true);
		// commit path for non-danger preset
		selectPermission('read-only');
		selectPermission('workspace-write');
		await vi.waitFor(() => expect(permissionState.current.error).toBe('no profile file'));
		expect(permissionState.current.preset).toBe('read-only');
	});

	it('labels presets in English by default and switches with locale', () => {
		expect(permLabel('read-only')).toBe('Read-only');
		expect(permLabel('workspace-write')).toBe('Edit within workspace');
		expect(permLabel('danger-full-access')).toBe('Full access');
		expect(permLabel('custom-preset')).toBe('custom-preset');
		expect(permissionOptions().map((o) => o.value)).toEqual(['read-only', 'workspace-write', 'danger-full-access']);
		expect(permissionOptions().find((o) => o.value === 'workspace-write')?.checked).toBe(true);

		setLocale('zh-Hans', { reload: false });
		expect(permLabel('read-only')).toBe('仅可查看');
		expect(permLabel('workspace-write')).toBe('工作区内修改');
		expect(permLabel('danger-full-access')).toBe('完全权限');

		setLocale('zh-Hant', { reload: false });
		expect(permLabel('read-only')).toBe('僅可查看');
		expect(permLabel('danger-full-access')).toBe('完整權限');
	});

	it('localizes permission write errors and localizes known bridge error codes', async () => {
		const permissionSet = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: false }));
		(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
			permissionGet: vi.fn(async () => ({ ok: true, preset: 'read-only' })),
			permissionSet
		};
		selectPermission('read-only');
		await vi.waitFor(() =>
			expect(permissionState.current.error).toBe('Could not write the permission preset (no writable DSH profile configuration found)')
		);

		setLocale('zh-Hans', { reload: false });
		permissionSet.mockResolvedValueOnce({ ok: false, error: 'Unknown permission preset' });
		selectPermission('read-only');
		await vi.waitFor(() => expect(permissionState.current.error).toBe('未知的权限预设。'));
	});
});
