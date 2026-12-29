// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { DshPresetStatus, McpSessionStatus } from '$lib/ai/agentPanel/agentPanel.types';

vi.mock('$lib/ai/agentPanel/nativeBridge', () => ({ nativeSessionBridge: () => undefined }));

import McpSessionNotice from '$lib/ai/agentPanel/ui/McpSessionNotice.svelte';
import DshPresetStatusNote from '$lib/ai/agentPanel/ui/DshPresetStatusNote.svelte';
import McpManager from '$lib/modals/window/McpManager.svelte';
import { agentSession } from '$lib/ai/agentPanel/agentSession.svelte';
import { normalizeDshPresets, mcpSecureStorageFailure } from '$lib/ai/agentPanel/dshPresets';
import { resetAgentConversationFields } from '$lib/ai/agentPanel/agentDisableCleanup';

const cleanups: (() => Promise<void>)[] = [];
async function mountAndTrack<S extends Record<string, unknown>>(component: never, props: S): Promise<HTMLElement> {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = mount(component, { target, props });
	cleanups.push(async () => {
		await unmount(app);
		target.remove();
	});
	return target;
}

beforeEach(() => {
	agentSession.mcp = null;
	agentSession.dshPresets = null;
	(window as unknown as { texpileAgent?: unknown }).texpileAgent = {
		mcpList: vi.fn(async () => ({ ok: true, servers: [{ name: 'lit', url: 'http://127.0.0.1:9000/mcp', hasToken: true }], revision: 1 })),
		mcpSet: vi.fn()
	};
});

afterEach(async () => {
	while (cleanups.length) await cleanups.pop()!();
	agentSession.mcp = null;
	agentSession.dshPresets = null;
	delete (window as unknown as { texpileAgent?: unknown }).texpileAgent;
});

const presets: DshPresetStatus = {
	persona: { requested: 1, forwarded: 1 },
	skills: { requested: 2, forwarded: 2, promptOnly: true, verified: false },
	plugins: { requested: 3, forwarded: 0, supported: false, reason: 'DSH plugin preloading unavailable over ACP' }
};

describe('structured MCP session status', () => {
	it('shows secure-storage read failure separately from HTTP support and counts, with reason even when counts match, and no token', async () => {
		const mcp: McpSessionStatus & { token?: string } = {
			supported: true,
			configured: 2,
			active: 2,
			readFailed: true,
			reason: 'Cannot read MCP credentials from secure storage',
			token: 'super-secret-token-value'
		};
		const el = await mountAndTrack(McpSessionNotice as never, { mcp });
		flushSync();
		expect(el.querySelector('[data-mcp-read-failed]')?.textContent).toContain('Secure storage read failed');
		expect(el.querySelector('[data-mcp-unsupported]')).toBeNull();
		expect(el.querySelector('[data-mcp-counts]')?.textContent).toContain('2');
		expect(el.querySelector('[data-mcp-reason]')?.textContent).toContain('secure storage');
		expect(el.textContent).not.toContain('super-secret-token-value');
		expect(el.innerHTML).not.toContain('super-secret-token-value');
	});

	it('shows unsupported HTTP MCP and still shows reason whenever present even if active equals configured', async () => {
		const el = await mountAndTrack(McpSessionNotice as never, {
			mcp: {
				supported: false,
				configured: 4,
				active: 0,
				readFailed: false,
				reason: 'agent did not advertise HTTP MCP support'
			} satisfies McpSessionStatus
		});
		flushSync();
		expect(el.querySelector('[data-mcp-unsupported]')?.textContent).toContain('does not support HTTP MCP');
		expect(el.querySelector('[data-mcp-counts]')?.textContent).toContain('4');
		expect(el.querySelector('[data-mcp-counts]')?.textContent).toContain('0');
		expect(el.querySelector('[data-mcp-reason]')?.textContent).toContain('did not advertise HTTP MCP support');

		const same = await mountAndTrack(McpSessionNotice as never, {
			mcp: { supported: true, configured: 3, active: 3, readFailed: false, reason: 'MCP credentials rotated' } satisfies McpSessionStatus
		});
		flushSync();
		expect(same.querySelector('[data-mcp-reason]')?.textContent).toContain('MCP credentials rotated');
		expect(mcpSecureStorageFailure({ supported: true, configured: 1, active: 1, reason: 'MCP credentials rotated' })).toBe(false);
	});

	it('also surfaces session mount facts inside the Preferences MCP manager panel', async () => {
		agentSession.mcp = {
			supported: true,
			configured: 2,
			active: 2,
			readFailed: true,
			reason: 'Cannot read MCP credentials from secure storage'
		};
		const el = await mountAndTrack(McpManager as never, {});
		flushSync();
		await vi.waitFor(() => expect(el.textContent).toContain('lit'));
		expect(el.querySelector('[data-mcp-read-failed]')).not.toBeNull();
		expect(el.querySelector('[data-mcp-counts]')?.textContent).toContain('2 mounted');
		expect(el.querySelector('[data-mcp-reason]')?.textContent).toContain('secure storage');
	});
});

describe('structured DSH preset status', () => {
	it('renders persona/skill requested vs forwarded, prompt-only unverified skills, and plugin unsupported reason', async () => {
		const el = await mountAndTrack(DshPresetStatusNote as never, { presets });
		flushSync();
		expect(el.querySelector('[data-dsh-preset-persona]')?.textContent).toContain('1 requested');
		expect(el.querySelector('[data-dsh-preset-persona]')?.textContent).toContain('1 forwarded');
		expect(el.querySelector('[data-dsh-preset-skills]')?.textContent).toContain('2 requested');
		expect(el.querySelector('[data-dsh-preset-skills]')?.textContent).toContain('prompt injection only');
		expect(el.querySelector('[data-dsh-preset-plugins]')?.textContent).toContain('3 requested');
		expect(el.querySelector('[data-dsh-preset-plugins]')?.textContent).toContain('DSH plugin preloading is not available over ACP');
	});

	it('stores dshPresets and mcp from state events without guessing counts from ready.detail, and resets on cleanup/start', () => {
		agentSession.receive({
			type: 'state',
			state: 'ready',
			detail: '人格请求 99 项 技能 88 个全部加载成功',
			mcp: { supported: false, configured: 2, active: 0, readFailed: false, reason: 'agent did not advertise HTTP MCP support' },
			dshPresets: presets
		});
		expect(agentSession.detail).toContain('99');
		expect(agentSession.dshPresets).toMatchObject({
			persona: { requested: 1, forwarded: 1 },
			skills: { requested: 2, forwarded: 2, promptOnly: true, verified: false },
			plugins: { requested: 3, forwarded: 0 }
		});
		expect(agentSession.mcp).toMatchObject({ supported: false, configured: 2, active: 0 });

		// state event without dshPresets (e.g. non-DSH turn) must not fabricate or clear existing facts
		agentSession.receive({ type: 'state', state: 'working' });
		expect(agentSession.dshPresets?.persona.requested).toBe(1);

		resetAgentConversationFields(agentSession);
		expect(agentSession.dshPresets).toBeNull();
		expect(agentSession.mcp).toBeNull();
	});

	it('normalizes malformed preset payloads safely and drops token-ish extra fields from display model', () => {
		expect(normalizeDshPresets(null)).toBeNull();
		expect(normalizeDshPresets('Editor persona')).toBeNull();
		const normalized = normalizeDshPresets({
			persona: { requested: 1.9, forwarded: -2 },
			skills: { requested: 2, forwarded: 1, promptOnly: true, verified: false, secret: 'x' },
			plugins: { requested: 1, forwarded: 0, supported: false, reason: 'no plugins over ACP' }
		});
		expect(normalized?.persona).toEqual({ requested: 1, forwarded: 0 });
		expect(JSON.stringify(normalized)).not.toContain('secret');
	});
});
