// 全局 AI 运行许可：与面板会话状态（idle/starting/ready/working）分离。
// 本地 Preferences 开关和 main 的 ai:state-changed 广播都汇到这里；disabled/disabling 期间任何入口都不得启动或预热。
import { settings } from '$lib/settings';

export type AiPermissionStatus = 'enabled' | 'disabling' | 'disabled';
export type AiStatePayload = { enabled: boolean; revision: number };

type AiNativeBridge = {
	onAiStateChanged?: (cb: (state: AiStatePayload) => void) => (() => void) | void;
};

const permit = $state({ status: 'enabled' as AiPermissionStatus, revision: 0, seenRevision: false });
const disableListeners = new Set<() => void>();
let disableNotified = false;

export function aiPermissionStatus(): AiPermissionStatus {
	return permit.status;
}

export function aiRunPermitted(): boolean {
	return permit.status === 'enabled' && settings.current.aiOff !== true;
}

/** main 广播的 AI 状态代际号；响应式，供能力探测等异步任务作废旧 revision 结果 */
export function aiPermissionRevision(): number {
	return permit.revision;
}

export function onAiDisable(cb: () => void): () => void {
	disableListeners.add(cb);
	return () => disableListeners.delete(cb);
}

function notifyDisable(): void {
	disableNotified = true;
	for (const cb of [...disableListeners]) {
		try {
			cb();
		} catch {
			/* one listener's cleanup must not stop the others */
		}
	}
}

/** 本地发起关闭（Preferences 开关）：先进入 disabling 阻断一切启动/发送，并立即清理。 */
export function beginAiDisable(): void {
	if (permit.status !== 'enabled' && disableNotified) return;
	permit.status = 'disabling';
	if (!disableNotified) notifyDisable();
}

/** 本地重新开启：只恢复许可与入口，不自动复活旧会话。 */
export function setLocalAiEnabled(enabled: boolean): void {
	if (enabled) {
		permit.status = 'enabled';
		disableNotified = false;
	} else beginAiDisable();
}

/** main 广播的权威状态：按递增 revision 去重/丢弃旧版本；不写回 setSettings，避免跨窗口回声循环。 */
export function applyAiStateChanged(next: AiStatePayload): void {
	if (!next || typeof next.enabled !== 'boolean' || !Number.isSafeInteger(next.revision)) return;
	if (permit.seenRevision && next.revision <= permit.revision) return;
	permit.seenRevision = true;
	permit.revision = next.revision;

	if (settings.current.aiOff !== !next.enabled) settings.current = { ...settings.current, aiOff: !next.enabled };
	if (!next.enabled) {
		permit.status = 'disabled';
		if (!disableNotified) notifyDisable();
	} else {
		permit.status = 'enabled';
		disableNotified = false;
	}
}

/** 订阅 preload 的可选 onAiStateChanged；接口缺失（旧桥/网页端）时为空操作，保持本地 aiOff 兼容。 */
export function installAiStateBridge(): () => void {
	if (typeof window === 'undefined') return () => {};
	const n = (window as unknown as { texpileNative?: AiNativeBridge }).texpileNative;
	if (typeof n?.onAiStateChanged !== 'function') return () => {};
	try {
		const off = n.onAiStateChanged((s) => applyAiStateChanged(s));
		return typeof off === 'function' ? off : () => {};
	} catch {
		return () => {};
	}
}

if (typeof window !== 'undefined') installAiStateBridge();
