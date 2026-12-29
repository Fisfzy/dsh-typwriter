// AI 总开关关闭时的会话与界面清理：放在独立模块，避免状态机主文件超出体量上限。
// 运行时只依赖桥工厂、aiPermission 与轻量 UI store；AgentSession 仅作类型引用，不构成循环导入。
import type { AgentSession } from './agentSession.svelte';
import type { AcpBridge } from './acpBridge';
import { nativeSessionBridge } from './nativeBridge';
import { acpBridge } from './acpBridge';
import { onAiDisable } from '$lib/ai/aiPermission.svelte';
import { pendingAgentPrompt } from './pendingPrompt.svelte';
import { agentCanvas } from '$lib/languages/typst/preview/agentCanvas/agentCanvasState.svelte';
import { pendingPaperEdit } from '$lib/languages/typst/preview/agentCanvas/agentCanvasTurn';
import { cancelAgentRegion } from '$lib/ai/agentRegion.svelte';

export function resetAgentConversationFields(session: AgentSession): void {
	Object.assign(session, {
		items: [],
		asks: [],
		config: [],
		commands: [],
		takesSelection: false,
		takesImages: false,
		detail: '',
		name: '',
		agent: null,
		history: false,
		chats: [],
		chatsError: '',
		chatsLoading: false,
		chatLoading: false,
		chatError: '',
		configSwitching: {},
		configErrors: {},
		chat: null,
		usage: null,
		mcp: null,
		dshPresets: null,
		program: '',
		agentWorkspace: null,
		agentWorkspaceNote: '',
		state: 'idle'
	});
}

export function stopSessionOnAiDisabled(session: AgentSession, bridge: AcpBridge | undefined = nativeSessionBridge() ?? acpBridge()): void {
	// cancel 先于 close：原生桥的 pending 一旦 close 就会清空，取消请求必须在 close 前发出
	try {
		bridge?.cancel();
	} catch {
		/* ignore */
	}
	session.close();
	resetAgentConversationFields(session);
}

export function wireAgentAiLifecycle(agentSession: AgentSession): void {
	onAiDisable(() => {
		stopSessionOnAiDisabled(agentSession);
		pendingAgentPrompt.current = null;
		agentCanvas.armed = false;
		cancelAgentRegion();
		pendingPaperEdit.current = null;
	});
}
