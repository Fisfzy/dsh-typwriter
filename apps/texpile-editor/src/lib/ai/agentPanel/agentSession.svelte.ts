// The window's conversation with its agent, kept here rather than in the panel: the dock unmounts a tab
// it is not showing, and the conversation has to outlive that
import { untrack } from 'svelte';
import { acpBridge, type AcpBridge } from './acpBridge';
import { nativeSessionBridge } from './nativeBridge';
import { applyUpdate, availableCommands, configOptions, contextUsage, itemId, joinTextChunk, toolTitle } from './agentItems';
import { keepBefore } from './changes/agentBefore';
import { createTurnScope, type TurnScope } from './turnScope';
import { agentHost } from './agentHost.svelte';
import { settings, updateSettingsSettled } from '$lib/settings';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { resolveAgentWorkspace } from './agentWorkspace';
import { agentUnavailable } from './agentAvailability';
import { attachedBlocks } from './attach/attached';
import { imageBlocks } from './attach/pastedImages';
import { panelTabOff } from './agentOffer.svelte';
import { shareAgentSession } from './orcaAgent';
import { aiRunPermitted } from '$lib/ai/aiPermission.svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import { modelSwitchErrorText } from './sessionModel';
import { resetAgentConversationFields, wireAgentAiLifecycle } from './agentDisableCleanup';
import { sessionConfigQueue, type ConfigWriteQueue } from './configWrites';
import { performOpenChat, replayEvent, type ChatReplay } from './chatReplay';
import { fetchChatList, chatListPatch } from './historyList';
import { normalizeDshPresets } from './dshPresets';
import type {
	AcpEvent,
	AgentCommand,
	AgentState,
	Attached,
	ChatInfo,
	ChatItem,
	ConfigOption,
	ContextUsage,
	McpSessionStatus,
	DshPresetStatus,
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
	conversation = 0;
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
	flushText(): void {
		if (this.stream.timer) clearTimeout(this.stream.timer);
		this.stream.timer = null;
		for (const u of [this.stream.thought, this.stream.agent]) if (u) this.items = applyUpdate(this.items, u);
		this.stream.thought = null;
		this.stream.agent = null;
	}

	/** a new conversation: what was still waiting belongs to the old one */
	discardText(): void {
		if (this.stream.timer) clearTimeout(this.stream.timer);
		this.stream = { agent: null, thought: null, timer: null };
	}
	/** non-null while an earlier chat is replaying into staging; live fields stay untouched until it succeeds */
	replay: ChatReplay | null = null; // plain field: identity-compared without $state proxy wrapping
	chatLoading = $state(false);
	chatError = $state('');
	chatsLoading = $state(false);
	configSwitching = $state<Record<string, string>>({});
	configErrors = $state<Record<string, string>>({});
	/** a Stop pressed while the save before a turn runs, when main has no turn yet to stop */
	private stopAsked = false;
	private nextTurnId = 0;
	private activeTurn: { turnId: number; cancelRequested: boolean; scope: TurnScope | null } | null = null;
	/** AGENT 实际绑定的目录（= DSH Workspace 路径）；自定义代理工作区不可用时回退论文文件夹 */
	agentWorkspace = $state<string | null>(null);
	/** 回退原因（仅用于面板提示） */
	agentWorkspaceNote = $state('');
	/** HTTP MCP support/coverage reported by the desktop ACP session, when the host reports it */
	mcp = $state<McpSessionStatus | null>(null);
	dshPresets = $state<DshPresetStatus | null>(null);
	/** why loading the chat list failed, shown in place of pretending the list is empty */
	chatsError = $state('');
	private chatsSeq = 0;
	readonly configQueue: ConfigWriteQueue;

	// 原生优先：DSH 宿主里 window.texpileSession 在（同源 Gateway），会话即 DSH 工作区
	// 原生会话——侧栏互通、免 acp 子进程冷启动；不在（独立 dev 页）时回落 ACP 子进程
	constructor(readonly bridge: () => AcpBridge | undefined = () => nativeSessionBridge() ?? acpBridge()) {
		this.configQueue = sessionConfigQueue({
			bridge: () => this.bridge(),
			options: () => this.config,
			replaceOptions: (next) => (this.config = next),
			setOptionValue: (id, value) => {
				this.config = this.config.map((o) => (o.id === id ? { ...o, currentValue: value } : o));
			},
			epoch: () => this.conversation,
			permitted: () => aiRunPermitted(),
			pending: (pending) => (this.configSwitching = pending),
			errors: (id, reason) => {
				const next = { ...this.configErrors };
				if (reason) next[id] = reason;
				else delete next[id];
				this.configErrors = next;
				const option = this.config.find((o) => o.id === id);
				if (reason) this.items = [...this.items, { kind: 'error', id: itemId(), text: modelSwitchErrorText(option?.name ?? id, reason) }];
			}
		});
	}

	get isNative(): boolean {
		return bridgeIsNative(this.bridge());
	}

	private resetChatLoads(): void {
		this.replay = null;
		this.chatLoading = false;
		this.chatError = '';
		this.chatsLoading = false;
		this.chatsSeq += 1;
		this.configQueue.reset();
		this.configErrors = {};
	}

	async start(root: string, opts?: { fresh?: boolean }): Promise<void> {
		const bridge = this.bridge();
		if (!bridge || !aiRunPermitted()) return;
		this.invalidateActiveTurn();
		this.stopAsked = false;
		this.unsubscribe ??= bridge.onEvent((e) => this.receive(e));
		const conversation = ++this.conversation;
		this.discardText();
		this.resetChatLoads();
		resetAgentConversationFields(this);
		this.root = root;
		this.state = 'starting';
		// 先解析代理工作区：默认论文文件夹，设置里 custom 且目录有效时用自定义目录。
		// 会话用这个目录对应的 DSH Workspace 创建，DSH 侧栏才能看到。
		const workspace = await resolveAgentWorkspace(root);
		if (conversation !== this.conversation) return;
		if (!aiRunPermitted()) {
			if (this.state === 'starting') this.state = 'idle';
			return;
		}
		this.agentWorkspace = workspace.path;
		this.agentWorkspaceNote = workspace.fallback ? (workspace.reason ?? '') : '';
		try {
			const r = await bridge.start({ ...opts, cwd: workspace.path });
			if (conversation !== this.conversation) return;
			if (!aiRunPermitted()) {
				if (this.state === 'starting') this.state = 'idle';
				try {
					bridge.close();
				} catch {
					/* ignore */
				}
				return;
			}
			if (r.ok) {
				this.agent = r.agent;
				if (r.cwd) this.agentWorkspace = r.cwd;
				if (r.workspaceFallbackReason !== undefined) this.agentWorkspaceNote = localizeMainError(r.workspaceFallbackReason);
			} else if (r.reason === 'closed') {
				if (this.state === 'starting') this.state = 'idle';
			} else {
				this.state = r.reason;
				this.program = r.program ?? '';
				if (r.error) this.detail = r.error;
			}
		} catch (e) {
			if (conversation !== this.conversation) return;
			this.state = 'failed';
			this.detail = e instanceof Error ? e.message : String(e);
		}
	}

	receive(e: AcpEvent): void {
		if (!aiRunPermitted()) return;
		if (this.replay) {
			replayEvent(this.replay, e);
			return;
		}
		if (e.type === 'state') {
			this.flushText();
			this.state = e.state;
			this.detail = e.detail ?? '';
			if (e.title) this.name = e.title;
			if (e.configOptions) {
				this.config = configOptions(e.configOptions);
				this.configQueue.syncConfirmed(this.config);
			}
			if (e.chat) this.chat = e.chat;
			if (e.history !== undefined) this.history = e.history;
			if (e.takesSelection !== undefined) this.takesSelection = e.takesSelection;
			if (e.takesImages !== undefined) this.takesImages = e.takesImages;
			if (e.mcp !== undefined) this.mcp = e.mcp;
			if (e.dshPresets !== undefined) this.dshPresets = normalizeDshPresets(e.dshPresets);
			if (e.state === 'starting' && e.detail && !bridgeIsNative(this.bridge())) this.agentWorkspaceNote = localizeMainError(e.detail);
			if (e.state === 'failed') this.asks = [];
			if (e.state === 'ready' && this.history) void this.listChats();
		} else if (e.type === 'update') {
			if (e.update.sessionUpdate === 'config_option_update') {
				this.config = configOptions(e.update.configOptions);
				this.configQueue.syncConfirmed(this.config);
			} else if (e.update.sessionUpdate === 'available_commands_update') this.commands = availableCommands(e.update.availableCommands);
			else if (e.update.sessionUpdate === 'usage_update') this.usage = contextUsage(e.update) ?? this.usage;
			else if (e.update.sessionUpdate === 'agent_message_chunk' || e.update.sessionUpdate === 'agent_thought_chunk')
				this.bufferText(e.update);
			else {
				this.flushText();
				this.items = applyUpdate(this.items, e.update);
			}
		} else if (e.type === 'permission') {
			this.flushText();
			this.asks = [...this.asks, { id: e.id, title: toolTitle(e.toolCall?.title ?? ''), options: e.options }];
			try {
				if (!panelTabOff()) window.dispatchEvent(new CustomEvent('typwriter:agent-show'));
			} catch {
				/* ignore */
			}
		} else this.asks = this.asks.filter((a) => a.id !== e.id);
	}

	async send(text: string, attached: Attached[], images: PastedImage[] = []): Promise<void> {
		const bridge = this.bridge();
		if (!bridge || !aiRunPermitted() || this.state !== 'ready' || this.chatLoading || (!text.trim() && !images.length && !attached.length))
			return;
		const conversation = this.conversation;
		const root = this.root;
		const workspaceAtStart = workspaceRoot.current;
		// at once: a message sent while the save and main's look at the folder run would start a second turn
		this.state = 'working';
		this.stopAsked = false;
		this.activeTurn?.scope?.dispose();
		const turn = { turnId: ++this.nextTurnId, cancelRequested: false, scope: null as TurnScope | null };
		this.activeTurn = turn;
		const sessionCurrent = this.turnCurrent.bind(this, conversation, root, workspaceAtStart);
		function scopeValid(): boolean {
			return sessionCurrent() && !turn.cancelRequested;
		}
		try {
			await agentHost.current?.flushPendingSave();
			if (!sessionCurrent()) return;
			this.flushText();
			this.items = [...this.items, { kind: 'user', id: itemId(), text, attached, images }];
			if (this.stopAsked) {
				this.state = 'ready';
				return;
			}
			// Electron ACP 只用 main 的 r.changes；只有原生 DSH Gateway 才对附件候选做客户端补充快照
			const native = bridgeIsNative(bridge);
			const scopedPaths = native ? [...new Set(attached.map((a) => a.path).filter((p): p is string => !!p))] : [];
			if (scopedPaths.length) {
				const scope = createTurnScope({ conversation, turnId: turn.turnId, bridge, root, paths: scopedPaths, isValid: scopeValid });
				turn.scope = scope;
				await scope.ready;
				if (!scopeValid()) return;
				if (this.stopAsked) {
					this.state = 'ready';
					return;
				}
			}
			const words = text.trim() ? [{ type: 'text', text }] : [];
			const r = await bridge.prompt([...words, ...imageBlocks(images), ...attached.flatMap(attachedBlocks)]);
			if (!sessionCurrent()) return;
			// read again: events moved it on while the turn ran. Main moves it on before it answers, so one still
			// working is a turn main never began
			if (this.stateNow() === 'working') this.state = 'ready';
			let changes = r.changes ?? [];
			if (native) {
				const collectable = r.ok && r.stopReason !== 'cancelled' && !turn.cancelRequested;
				if (collectable && turn.scope) {
					const extra = await turn.scope.collect();
					if (!sessionCurrent() || turn.cancelRequested) return;
					const seen = new Set(changes.map((c) => c.path.replace(/\\/g, '/')));
					changes = [...changes, ...extra.filter((c) => !seen.has(c.path.replace(/\\/g, '/')))];
				} else changes = [];
			}
			const files = keepBefore(changes, { root, stillValid: sessionCurrent });
			const after: ChatItem[] = [];
			if (!r.ok && r.error && this.stateNow() !== 'signed-out') after.push({ kind: 'error', id: itemId(), text: r.error });
			if (files.length) after.push({ kind: 'changes', id: itemId(), files });
			if (after.length) this.items = [...this.items, ...after];
		} catch (e) {
			if (sessionCurrent()) {
				if (this.stateNow() === 'working') this.state = 'ready';
				this.items = [...this.items, { kind: 'error', id: itemId(), text: e instanceof Error ? e.message : String(e) }];
			}
		} finally {
			turn.scope?.dispose();
			if (this.activeTurn === turn) this.activeTurn = null;
		}
	}

	private turnCurrent(conversation: number, root: string | null, workspaceAtStart: string | null): boolean {
		return aiRunPermitted() && this.conversation === conversation && this.root === root && workspaceRoot.current === workspaceAtStart;
	}

	invalidateActiveTurn(): void {
		if (!this.activeTurn) return;
		this.activeTurn.cancelRequested = true;
		this.activeTurn.scope?.dispose();
		this.activeTurn = null;
	}

	private stateNow(): AgentState {
		return this.state;
	}

	cancel(): void {
		this.flushText();
		this.stopAsked = true;
		if (this.activeTurn) {
			this.activeTurn.cancelRequested = true;
			this.activeTurn.scope?.dispose();
		}
		this.bridge()?.cancel();
	}

	answer(id: string, optionId: string | null): void {
		if (!aiRunPermitted()) return;
		this.bridge()?.answer(id, optionId);
	}

	async setConfig(id: string, value: string): Promise<void> {
		if (!this.bridge() || !aiRunPermitted() || this.chatLoading) return;
		await this.configQueue.submit(id, value);
	}

	async listChats(): Promise<void> {
		const bridge = this.bridge();
		if (!bridge) return;
		const conversation = this.conversation;
		const seq = ++this.chatsSeq;
		const current = () => conversation === this.conversation && seq === this.chatsSeq;
		this.chatsLoading = true;
		const patch = chatListPatch(await fetchChatList(bridge, current));
		if (patch.chats) this.chats = patch.chats;
		if (patch.chatsError !== undefined) this.chatsError = patch.chatsError;
		if (current()) this.chatsLoading = false;
	}

	/** whether earlier chats can be renamed and dropped from the list (Orca's sessions can, in Orca too) */
	get managesChats(): boolean {
		return Boolean(this.bridge()?.renameChat && this.bridge()?.forgetChat);
	}

	/** rename an earlier chat; resolves to an error to show, or null */
	async renameChat(id: string, title: string): Promise<string | null> {
		const bridge = this.bridge();
		if (!bridge?.renameChat) return m.agent_hist_rename_unavailable();
		const result = await bridge.renameChat(id, title.trim().slice(0, 120));
		if (!result.ok) return localizeMainError(result.error, m.agent_hist_rename_failed());
		await this.listChats();
		return null;
	}

	async forgetChat(id: string): Promise<string | null> {
		const bridge = this.bridge();
		if (!bridge?.forgetChat || id === this.chat) return m.agent_hist_remove_current();
		const result = await bridge.forgetChat(id);
		if (!result.ok) return localizeMainError(result.error, m.agent_hist_remove_failed());
		await this.listChats();
		return null;
	}

	async openChat(id: string): Promise<void> {
		await performOpenChat(this, id);
	}

	close(): void {
		this.invalidateActiveTurn();
		this.discardText();
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.bridge()?.close();
		this.conversation += 1;
		this.resetChatLoads();
		this.root = null;
		this.agent = null;
		this.asks = [];
		this.chat = null;
		this.state = 'idle';
	}
}

function bridgeIsNative(bridge: AcpBridge | undefined): boolean {
	return !!bridge && nativeSessionBridge() === bridge;
}

export const agentSession = new AgentSession();
// Orca's plugin shim reaches the panel's conversation here: the chat open, the agent's name, openChat
shareAgentSession(agentSession);

/** the conversation for this folder, starting one if there is none. With no agent chosen yet main starts
 *  nothing and the tab asks for one: the reader picks the agent, Texpile never picks it for them */
export async function openAgentSession(root: string): Promise<void> {
	if (!root || !aiRunPermitted() || panelTabOff() || agentUnavailable()) return;
	// root 已绑定说明本轮生命周期已建立过：idle 不是重新拉起的理由，只有显式重试才重启
	if (agentSession.root === root) return;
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
	if (!aiRunPermitted() || panelTabOff()) return;
	const root = agentSession.root;
	if (agent && agent !== settings.current.agentPanel) await updateSettingsSettled({ agentPanel: agent });
	if (!aiRunPermitted() || panelTabOff()) return;
	if (root) await agentSession.start(root, opts);
}

wireAgentAiLifecycle(agentSession);
