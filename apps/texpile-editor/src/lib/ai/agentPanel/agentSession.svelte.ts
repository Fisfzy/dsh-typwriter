// The window's conversation with its agent, kept here rather than in the panel: the dock unmounts a tab
// it is not showing, and the conversation has to outlive that
import { untrack } from 'svelte';
import { acpBridge, type AcpBridge } from './acpBridge';
import { nativeSessionBridge } from './nativeBridge';
import { applyUpdate, availableCommands, configOptions, contextUsage, itemId, joinTextChunk, toolTitle } from './agentItems';
import { keepBefore } from './changes/agentBefore';
import { collectTurnChanges, armTurnScope, releaseTurnScope, turnScopeArmed } from './turnScope';
import { agentHost } from './agentHost.svelte';
import { settings, updateSettingsSettled } from '$lib/settings';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { resolveAgentWorkspace } from './agentWorkspace';
import { agentUnavailable } from './agentAvailability';
import { attachedBlocks } from './attach/attached';
import { imageBlocks } from './attach/pastedImages';
import { panelTabOff } from './agentOffer.svelte';
import { shareAgentSession } from './orcaAgent';
import type {
	AcpEvent,
	AgentCommand,
	AgentState,
	Attached,
	ChatInfo,
	ChatItem,
	ConfigOption,
	ContextUsage,
	PanelAgent,
	PastedImage,
	PermissionAsk,
	SessionUpdate
} from './agentPanel.types';

/** 流式片段的合批窗口 */
const STREAM_FLUSH_MS = 64;

export class AgentSession {
	state = $state<AgentState>('idle');
	/** why it failed, in the agent's words */
	detail = $state('');
	/** the program a missing agent was looked for as */
	program = $state('');
	/** what the agent calls itself, which names a custom agent better than Custom agent does */
	name = $state('');
	/** the agent main started, which a choice made since in another window does not change */
	agent = $state<PanelAgent | null>(null);
	items = $state<ChatItem[]>([]);
	asks = $state<PermissionAsk[]>([]);
	config = $state<ConfigOption[]>([]);
	/** the slash commands the agent offers, for the box's / menu */
	commands = $state<AgentCommand[]>([]);
	/** the agent takes a selection's text with a message, not only a link to its file */
	takesSelection = $state(false);
	/** the agent takes images with a message, so a pasted one can go */
	takesImages = $state(false);
	/** the folder it runs in; another folder in this window starts a new conversation */
	root = $state<string | null>(null);
	/** the agent keeps its chats, so earlier ones can be opened again; Texpile keeps none itself */
	history = $state(false);
	chats = $state<ChatInfo[]>([]);
	/** the chat open now, as the agent names it */
	chat = $state<string | null>(null);
	usage = $state<ContextUsage | null>(null);
	private unsubscribe: (() => void) | null = null;
	/** bumped by each start and close, so what a turn of an earlier conversation brings back goes nowhere */
	private conversation = 0;
	/** text chunks waiting for the next flush: one of each kind, their texts joined */
	private stream: { agent: SessionUpdate | null; thought: SessionUpdate | null; timer: ReturnType<typeof setTimeout> | null } = {
		agent: null,
		thought: null,
		timer: null
	};

	/** a streamed chunk: held until the next flush, joined onto the chunk of its kind already waiting */
	private bufferText(u: SessionUpdate): void {
		const key = u.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'agent';
		this.stream[key] = joinTextChunk(this.stream[key], u);
		this.stream.timer ??= setTimeout(() => this.flushText(), STREAM_FLUSH_MS);
	}

	/** apply the waiting chunks: the reasoning first, then the answer, as the agent gives them */
	private flushText(): void {
		if (this.stream.timer) clearTimeout(this.stream.timer);
		this.stream.timer = null;
		for (const u of [this.stream.thought, this.stream.agent]) if (u) this.items = applyUpdate(this.items, u);
		this.stream.thought = null;
		this.stream.agent = null;
	}

	/** a new conversation: what was still waiting belongs to the old one */
	private discardText(): void {
		if (this.stream.timer) clearTimeout(this.stream.timer);
		this.stream = { agent: null, thought: null, timer: null };
	}
	/** while the agent replays a chat; a live turn's own message is the one this window sent */
	private replaying = false;
	/** a Stop pressed while the save before a turn runs, when main has no turn yet to stop */
	private stopAsked = false;
	/** AGENT 实际绑定的目录（= DSH Workspace 路径）；自定义代理工作区不可用时回退论文文件夹 */
	agentWorkspace = $state<string | null>(null);
	/** 回退原因（仅用于面板提示） */
	agentWorkspaceNote = $state('');

	// 原生优先：DSH 宿主里 window.texpileSession 在（同源 Gateway），会话即 DSH 工作区
	// 原生会话——侧栏互通、免 acp 子进程冷启动；不在（独立 dev 页）时回落 ACP 子进程
	constructor(private bridge: () => AcpBridge | undefined = () => nativeSessionBridge() ?? acpBridge()) {}

	async start(root: string, opts?: { fresh?: boolean }): Promise<void> {
		const bridge = this.bridge();
		if (!bridge) return;
		this.unsubscribe ??= bridge.onEvent((e) => this.receive(e));
		const conversation = ++this.conversation;
		this.discardText();
		this.root = root;
		this.items = [];
		this.asks = [];
		this.config = [];
		this.commands = [];
		this.takesSelection = false;
		this.takesImages = false;
		this.detail = '';
		this.name = '';
		this.agent = null;
		this.history = false;
		this.chats = [];
		this.chat = null;
		this.usage = null;
		this.state = 'starting';
		// 先解析代理工作区：默认论文文件夹，设置里 custom 且目录有效时用自定义目录。
		// 会话用这个目录对应的 DSH Workspace 创建，DSH 侧栏才能看到。
		const workspace = await resolveAgentWorkspace(root);
		this.agentWorkspace = workspace.path;
		this.agentWorkspaceNote = workspace.fallback ? (workspace.reason ?? '') : '';
		const r = await bridge.start({ ...opts, cwd: workspace.path });
		if (conversation !== this.conversation) return;
		if (r.ok) this.agent = r.agent;
		else {
			this.state = r.reason;
			this.program = r.program ?? '';
		}
	}

	receive(e: AcpEvent): void {
		// every chunk applied on arrival rebuilt the list and re-rendered the whole message so far, which
		// grows with the answer: streamed text waits a few frames and lands joined, everything else in order
		if (e.type === 'state') {
			this.flushText();
			this.state = e.state;
			this.detail = e.detail ?? '';
			if (e.title) this.name = e.title;
			if (e.configOptions) this.config = configOptions(e.configOptions);
			if (e.chat) this.chat = e.chat;
			if (e.history !== undefined) this.history = e.history;
			if (e.takesSelection !== undefined) this.takesSelection = e.takesSelection;
			if (e.takesImages !== undefined) this.takesImages = e.takesImages;
			if (e.state === 'failed') this.asks = [];
			// after a start, a turn or a chat opened: each may have added one to the list
			if (e.state === 'ready' && this.history) void this.listChats();
		} else if (e.type === 'update') {
			if (e.update.sessionUpdate === 'config_option_update') this.config = configOptions(e.update.configOptions);
			else if (e.update.sessionUpdate === 'available_commands_update') this.commands = availableCommands(e.update.availableCommands);
			else if (e.update.sessionUpdate === 'usage_update') this.usage = contextUsage(e.update) ?? this.usage;
			else if (!this.replaying && (e.update.sessionUpdate === 'agent_message_chunk' || e.update.sessionUpdate === 'agent_thought_chunk'))
				this.bufferText(e.update);
			else {
				this.flushText();
				this.items = applyUpdate(this.items, e.update);
			}
		} else if (e.type === 'permission') {
			this.flushText();
			this.asks = [...this.asks, { id: e.id, title: toolTitle(e.toolCall?.title ?? ''), options: e.options }];
			// 需要用户作答：这是唯一必须抢视图的情况，否则一轮会一直等在这里
			try {
				window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
			} catch {
				/* ignore */
			}
		} else {
			this.asks = this.asks.filter((a) => a.id !== e.id);
		}
	}

	async send(text: string, attached: Attached[], images: PastedImage[] = []): Promise<void> {
		const bridge = this.bridge();
		if (!bridge || this.state !== 'ready' || (!text.trim() && !images.length && !attached.length)) return;
		const conversation = this.conversation;
		// at once: a message sent while the save and main's look at the folder run would start a second turn
		this.state = 'working';
		this.stopAsked = false;
		await agentHost.current?.flushPendingSave();
		// 带选区 pill 的轮次是"监督编辑"：先给涉及文件上快照，轮次结束差异进 changes（可回退）
		const scopedPaths = [...new Set(attached.map((a) => a.path).filter((p): p is string => !!p))];
		if (scopedPaths.length) await armTurnScope(scopedPaths);
		if (conversation !== this.conversation) return;
		this.flushText();
		this.items = [...this.items, { kind: 'user', id: itemId(), text, attached, images }];
		if (this.stopAsked) {
			this.state = 'ready';
			return;
		}
		const words = text.trim() ? [{ type: 'text', text }] : [];
		const r = await bridge.prompt([...words, ...imageBlocks(images), ...attached.flatMap(attachedBlocks)]);
		if (conversation !== this.conversation) return;
		// read again: events moved it on while the turn ran. Main moves it on before it answers, so one still
		// working is a turn main never began
		if (this.stateNow() === 'working') this.state = 'ready';
		// 监督轮次（画布圈选/视觉选区发起）：native 桥不产出 changes，由客户端快照比对补上，
		// keepBefore 存 before 后 AgentChanges 的单文件回退按钮对这轮同样可用
		let changes = r.changes ?? [];
		if (turnScopeArmed()) changes = [...changes, ...(await collectTurnChanges())];
		else releaseTurnScope();
		const files = keepBefore(changes);
		const after: ChatItem[] = [];
		if (!r.ok && r.error && this.stateNow() !== 'signed-out') after.push({ kind: 'error', id: itemId(), text: r.error });
		if (files.length) after.push({ kind: 'changes', id: itemId(), files });
		if (after.length) this.items = [...this.items, ...after];
	}

	private stateNow(): AgentState {
		return this.state;
	}

	cancel(): void {
		this.flushText();
		this.stopAsked = true;
		this.bridge()?.cancel();
	}

	answer(id: string, optionId: string | null): void {
		this.bridge()?.answer(id, optionId);
	}

	setConfig(id: string, value: string): void {
		this.config = this.config.map((o) => (o.id === id ? { ...o, currentValue: value } : o));
		void this.bridge()?.setConfig(id, value);
	}

	async listChats(): Promise<void> {
		const bridge = this.bridge();
		if (!bridge) return;
		const conversation = this.conversation;
		const chats = await bridge.chats();
		if (conversation === this.conversation) this.chats = chats;
	}

	/** whether earlier chats can be renamed and dropped from the list (Orca's sessions can) */
	get managesChats(): boolean {
		const bridge = this.bridge();
		return !!bridge?.renameChat && !!bridge?.forgetChat;
	}

	/** rename an earlier chat; resolves to an error to show, or null */
	async renameChat(id: string, title: string): Promise<string | null> {
		const bridge = this.bridge();
		if (!bridge?.renameChat) return '无法重命名';
		const r = await bridge.renameChat(id, title);
		if (!r.ok) return r.error ?? '重命名失败';
		await this.listChats();
		return null;
	}

	/** drop an earlier chat from the list (never the one open); resolves to an error to show, or null */
	async forgetChat(id: string): Promise<string | null> {
		const bridge = this.bridge();
		if (!bridge?.forgetChat || id === this.chat) return '无法移除当前对话';
		const r = await bridge.forgetChat(id);
		if (!r.ok) return r.error ?? '移除失败';
		await this.listChats();
		return null;
	}

	/** an earlier chat, which the agent replays into the panel */
	async openChat(id: string): Promise<void> {
		const bridge = this.bridge();
		if (!bridge || this.state !== 'ready' || id === this.chat) return;
		const conversation = ++this.conversation;
		this.discardText();
		this.items = [];
		this.asks = [];
		this.usage = null;
		this.replaying = true;
		const r = await bridge.openChat(id).finally(() => (this.replaying = false));
		if (conversation !== this.conversation) return;
		if (!r.ok && r.error) this.items = [...this.items, { kind: 'error', id: itemId(), text: r.error }];
	}

	close(): void {
		this.discardText();
		this.bridge()?.close();
		this.conversation += 1;
		this.root = null;
		this.agent = null;
		this.state = 'idle';
	}
}

export const agentSession = new AgentSession();
// Orca's plugin shim reaches the panel's conversation here: the chat open, the agent's name, openChat
shareAgentSession(agentSession);

/** the conversation for this folder, starting one if there is none. With no agent chosen yet main starts
 *  nothing and the tab asks for one: the reader picks the agent, Texpile never picks it for them */
export async function openAgentSession(root: string): Promise<void> {
	if (agentSession.root === root && agentSession.state !== 'idle') return;
	await agentSession.start(root);
}

/** a conversation that has to go: the tab turned off, its agent unticked, the agent unable to run here, or its folder
 *  no longer open */
export function agentSessionStale(): boolean {
	const root = agentSession.root;
	const ticked = settings.current.agentPanelAgents;
	const unticked = !!ticked && !!agentSession.agent && !ticked.includes(agentSession.agent);
	return !!root && (panelTabOff() || unticked || agentUnavailable() !== null || root !== workspaceRoot.current);
}

/** for the workspace view: the conversation ends once stale, and with the view, which Close Folder takes down
 *  before the stale check can see the folder go */
export function closeAgentSessionWithWorkspace(): void {
	$effect(() => {
		if (agentSessionStale()) untrack(() => agentSession.close());
	});
	$effect(() => () => agentSession.close());
}

/** the agent the tab names: the one running, else the one chosen */
export function shownAgent(): PanelAgent | '' {
	return agentSession.agent ?? settings.current.agentPanel ?? '';
}

/** another agent, or a fresh conversation with the same one */
export async function restartAgentSession(agent?: PanelAgent, opts?: { fresh?: boolean }): Promise<void> {
	const root = agentSession.root;
	if (agent && agent !== settings.current.agentPanel) await updateSettingsSettled({ agentPanel: agent });
	if (root) await agentSession.start(root, opts);
}
