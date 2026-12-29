// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';

const statMock = vi.hoisted(() => vi.fn());
const settingsMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('$lib/files/service/fileService', () => ({ fileService: { stat: statMock } }));
vi.mock('$lib/settings', () => ({ settings: settingsMock }));

import { resolveAgentWorkspace } from '$lib/ai/agentPanel/agentWorkspace';

beforeEach(() => {
	setLocale('en', { reload: false });
	settingsMock.current = {};
	statMock.mockReset();
});

afterEach(() => {
	setLocale('en', { reload: false });
});

describe('resolveAgentWorkspace', () => {
	it('uses paper root in paper mode without touching stat', async () => {
		settingsMock.current = { agentWorkspaceMode: 'paper', agentWorkspacePath: '/other' };
		const r = await resolveAgentWorkspace('/paper/dir/');
		expect(r).toEqual({ path: '/paper/dir', fallback: false });
		expect(statMock).not.toHaveBeenCalled();
	});

	it('uses an existing custom directory', async () => {
		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '/work/custom' };
		statMock.mockResolvedValue({ exists: true, isDirectory: true });
		expect(await resolveAgentWorkspace('/paper')).toEqual({ path: '/work/custom', fallback: false });
	});

	it.each([
		[{ exists: false, isDirectory: false }, 'Custom agent workspace does not exist or is not a folder.'],
		[{ exists: true, isDirectory: false }, 'Custom agent workspace does not exist or is not a folder.']
	])('falls back with reason when custom path is invalid (%j)', async (st, reason) => {
		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '/work/bad' };
		statMock.mockResolvedValue(st);
		const r = await resolveAgentWorkspace('/paper');
		expect(r.path).toBe('/paper');
		expect(r.fallback).toBe(true);
		expect(r.reason).toBe(reason);
	});

	it('falls back with reason when stat throws or custom path is blank', async () => {
		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '/work/denied' };
		statMock.mockRejectedValue(new Error('EACCES'));
		expect((await resolveAgentWorkspace('/paper')).reason).toBe('Could not access the custom agent workspace');

		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '' };
		const blank = await resolveAgentWorkspace('/paper');
		expect(blank.fallback).toBe(true);
		expect(blank.reason).toBe('No custom agent workspace folder is set');
	});

	it('localizes workspace fallback reasons per locale at call time', async () => {
		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '/work/missing' };
		statMock.mockResolvedValue({ exists: false, isDirectory: false });

		setLocale('zh-Hans', { reload: false });
		expect((await resolveAgentWorkspace('/paper')).reason).toBe('自定义代理工作区不存在或不是文件夹。');

		setLocale('zh-Hant', { reload: false });
		expect((await resolveAgentWorkspace('/paper')).reason).toBe('自訂代理工作區不存在或不是資料夾。');

		setLocale('zh-Hans', { reload: false });
		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '' };
		expect((await resolveAgentWorkspace('/paper')).reason).toBe('未填写自定义代理工作区目录');

		settingsMock.current = { agentWorkspaceMode: 'custom', agentWorkspacePath: '/work/denied' };
		statMock.mockRejectedValue(new Error('EACCES'));
		expect((await resolveAgentWorkspace('/paper')).reason).toBe('无法访问自定义代理工作区');
	});
});
