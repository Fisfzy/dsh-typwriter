// AGENT 面板的权限预设状态：读/写 DSH profile patch 的 defaultPreset（与 DSH 设置界面
// 同一落点），新对话继承。完全权限（danger-full-access）的确认交互也在这里管理——
// AgentPromptBox 只渲染状态。
// 注意：box 是浅响应——所有状态变更都必须整体替换 current，嵌套属性赋值不会触发更新。
import { box } from '$lib/runes/box.svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';

const PERM_VALUES = ['read-only', 'workspace-write', 'danger-full-access'];

export const permissionState = box({
	preset: 'workspace-write',
	loaded: false,
	/** host answered permissionGet successfully and permissionSet exists */
	available: false,
	error: '',
	/** 完全权限的确认框：选了 danger 后置真，确认/取消各走各的 */
	confirming: false,
	confirmChecked: false,
	pending: null as string | null
});

/** 整体替换 current：浅响应 box 的唯一合法写法（嵌套赋值不触发更新） */
export function patchState(patch: Partial<typeof permissionState.current>): void {
	permissionState.current = { ...permissionState.current, ...patch };
}

export function permLabel(preset: string): string {
	switch (preset) {
		case 'read-only':
			return m.agent_perm_read_only();
		case 'workspace-write':
			return m.agent_perm_workspace_write();
		case 'danger-full-access':
			return m.agent_perm_danger_full_access();
		default:
			return preset;
	}
}

export function permissionOptions(): { value: string; label: string; checked: boolean }[] {
	return PERM_VALUES.map((value) => ({ value, label: permLabel(value), checked: value === permissionState.current.preset }));
}

let loading = false;
export function loadPermission(force = false): void {
	if (loading) return;
	if (permissionState.current.loaded && !force) return;
	const api = (
		window as unknown as {
			texpileAgent?: {
				permissionGet?: () => Promise<{ ok?: boolean; preset?: string; error?: string }>;
				permissionSet?: (s: string) => Promise<{ ok?: boolean; error?: string }>;
			};
		}
	).texpileAgent;
	if (!api?.permissionGet || !api.permissionSet) {
		patchState({ loaded: true, available: false });
		return;
	}
	loading = true;
	void api
		.permissionGet()
		.then((r) => {
			if (r && r.ok !== false && typeof r.preset === 'string') {
				patchState({ preset: r.preset, loaded: true, available: true, error: '' });
			} else {
				patchState({ loaded: true, available: false, error: r?.error ? localizeMainError(r.error) : '' });
			}
		})
		.catch((e) => {
			patchState({ loaded: true, available: false, error: e instanceof Error ? e.message : String(e) });
		})
		.finally(() => {
			loading = false;
		});
}

/** 选了新预设：danger 走确认框，其余直接落盘 */
export function selectPermission(preset: string): void {
	if (preset === permissionState.current.preset) return;
	if (preset === 'danger-full-access') {
		patchState({ confirming: true, confirmChecked: false, pending: preset });
		return;
	}
	void commitPermission(preset);
}

async function commitPermission(preset: string): Promise<void> {
	const api = (
		window as unknown as {
			texpileAgent?: { permissionSet?: (s: string) => Promise<{ ok?: boolean; error?: string }> };
		}
	).texpileAgent;
	if (!api?.permissionSet) {
		patchState({ available: false, error: m.agent_perm_host_unsupported() });
		return;
	}
	try {
		const r = await api.permissionSet(preset);
		if (!r?.ok) {
			patchState({ error: localizeMainError(r?.error, m.agent_perm_write_failed()) });
			return;
		}
		patchState({ preset, error: '' });
	} catch (e) {
		patchState({ error: e instanceof Error ? e.message : String(e) });
		return;
	}
	// 权限预设只影响新建会话——以新权限重建当前对话（fresh），旧会话仍保留在列表里。
	try {
		const { agentSession, restartAgentSession } = await import('./agentSession.svelte');
		if (agentSession.chat || agentSession.state === 'ready') await restartAgentSession(undefined, { fresh: true });
	} catch {
		/* 无活动会话（面板尚未 start）：无需重建 */
	}
}

/** 确认框的两个动作 */
export function confirmDanger(): void {
	const pending = permissionState.current.pending ?? 'danger-full-access';
	patchState({ confirming: false, pending: null });
	void commitPermission(pending);
}

export function cancelDanger(): void {
	patchState({ confirming: false, pending: null });
}
