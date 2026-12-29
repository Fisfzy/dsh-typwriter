// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { settings, setMcpEnabled } from '$lib/settings';

beforeEach(() => {
	settings.current = { ...settings.current, mcpEnabled: false };
});
afterEach(() => {
	delete (window as unknown as { texpileNative?: unknown }).texpileNative;
});

describe('setMcpEnabled', () => {
	it('throws without changing state when the host lacks mcpSetEnabled (e.g. DSH shim)', async () => {
		(window as unknown as { texpileNative?: unknown }).texpileNative = {};
		await expect(setMcpEnabled(true)).rejects.toThrow('mcpSetEnabled');
		expect(settings.current.mcpEnabled).toBe(false);
	});

	it('rolls back when main rejects or reports a different effective enabled state', async () => {
		(window as unknown as { texpileNative?: unknown }).texpileNative = {
			mcpSetEnabled: vi.fn(async () => ({ enabled: false, error: 'port 19876 busy' }))
		};
		await expect(setMcpEnabled(true)).rejects.toThrow('port 19876 busy');
		expect(settings.current.mcpEnabled).toBe(false);

		(window as unknown as { texpileNative?: unknown }).texpileNative = {
			mcpSetEnabled: vi.fn(async () => {
				throw new Error('EADDRINUSE');
			})
		};
		await expect(setMcpEnabled(true)).rejects.toThrow('EADDRINUSE');
		expect(settings.current.mcpEnabled).toBe(false);
	});

	it('keeps enabled when main confirms the effective state', async () => {
		(window as unknown as { texpileNative?: unknown }).texpileNative = {
			mcpSetEnabled: vi.fn(async () => ({ enabled: true, running: true, port: 19876, error: null }))
		};
		await setMcpEnabled(true);
		expect(settings.current.mcpEnabled).toBe(true);
	});
});
