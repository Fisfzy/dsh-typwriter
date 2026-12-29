// DSH 原生会话桥：与 AcpBridge 同形，内部直连同源 Gateway（window.texpileSession）。
// 会话即 DSH 工作区原生会话——侧栏可见、可管理、可续聊——并免掉自起 acp 子进程。
// 事件翻译：DSH 的 durable 事件（user/message、assistant/message…）→ 面板现有的
// ACP update 形状（agentItems.applyUpdate 消费），UI 组件零改动。
import type { AcpBridge } from './acpBridge';
import type { AcpEvent, PromptResult } from './agentPanel.types';
import { cancelled, failure, messageOf, NativeTurnTracker } from './nativeTurn';
import type { MessageLike, WireEvent } from './nativeTurn';
import { orcaAgentName } from './orcaAgent';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import { aiRunPermitted } from '$lib/ai/aiPermission.svelte';
import { m } from '$lib/paraglide/messages';
import { markTypwriterSession } from './sessionMetadata';
import {
	captureSessionLaunchModel,
	chooseTypwriterSession,
	commitSessionTitle,
	dropSessionTitle,
	forgetTypwriterSession,
	listTypwriterSessions,
	renameTypwriterSession,
	seedSessionTitle,
	setKnownSessionTitle
} from './sessionHistory';
export { readableChatTitle } from './sessionHistory';

type SessionApi = {
	available(): boolean;
	create(opts: { cwd?: string; sessionId?: string }): Promise<{ sessionId: string; agentPreset?: string }>;
	prompt(sessionId: string, text: string, requestId: string): Promise<{ accepted: boolean }>;
	cancel(sessionId: string): Promise<unknown>;
	list(): Promise<
		Array<{
			sessionId: string;
			updatedAt: number;
			cwd?: string;
			blank?: boolean;
			title?: string | null;
			agent?: string | null;
			model?: string | null;
			reasoningEffort?: string | null;
			launched?: boolean;
		}>
	>;
	modelCatalog?(): Promise<{ default?: { provider: string | null; model: string | null; reasoningEffort: string | null } }>;
	/** Orca 宿主：改名（已启动的会话在 Orca 里同步）、从列表移除（Orca 不能删会话，只是不再显示） */
	renameSession?(sessionId: string, title: string): Promise<{ ok: boolean; title?: string; error?: string }>;
	forgetSession?(sessionId: string): Promise<{ ok: boolean; error?: string }>;
	page(sessionId: string, maxMessages?: number): Promise<{ records: unknown[]; hasMore: boolean } | null>;
	follow(
		sessionId: string,
		handlers: { onFrame: (f: unknown) => void; onDone?: () => void; onError?: (e: Error) => void }
	): Promise<() => void>;
};

// 会话粘性：面板开合 / 页面重载后仍回到"当前正在用的那个"会话，而不是永远吸附最新。
// 按论文目录各记一条（模块级 + localStorage 双层：前者管面板开合，后者管整页刷新），换论文各回各的。
const PINS_KEY = 'texpile:agent-session-pins';
/** 旧版只存一条 {root, id}，读回来却被当成 id 字符串比较，整页刷新后永远对不上；读一次并迁过来 */
const OLD_PIN_KEY = 'texpile:agent-session-pin';
/** 本次面板实际使用的 AGENT 目录（= 会话 cwd / DSH Workspace 路径）；start 时设置 */
let activeRoot = '';
const pins = new Map<string, string>();

function rootKey(root: string): string {
	return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

try {
	const saved = JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}') as Record<string, unknown>;
	for (const [root, id] of Object.entries(saved ?? {})) if (typeof id === 'string' && id) pins.set(root, id);
	const old = JSON.parse(localStorage.getItem(OLD_PIN_KEY) ?? 'null') as { root?: unknown; id?: unknown } | null;
	if (old && typeof old.root === 'string' && typeof old.id === 'string' && !pins.has(rootKey(old.root))) {
		pins.set(rootKey(old.root), old.id);
	}
} catch {
	/* 损坏的记录：当作没有粘住的会话 */
}

/** 这个论文目录上次在用的会话 */
function pinnedFor(root: string): string | null {
	return root ? (pins.get(rootKey(root)) ?? null) : null;
}

function pinSession(root: string, id: string): void {
	pins.set(rootKey(root), id);
	try {
		localStorage.setItem(PINS_KEY, JSON.stringify(Object.fromEntries(pins)));
		localStorage.removeItem(OLD_PIN_KEY);
	} catch {
		/* 隐私模式等：粘性降级为会话内有效 */
	}
}

function api(): SessionApi | undefined {
	return (globalThis as { texpileSession?: SessionApi }).texpileSession;
}

function textOf(message: MessageLike): string {
	return (message.content ?? [])
		.filter((p) => p?.type === 'text' && typeof p.text === 'string')
		.map((p) => p.text as string)
		.join('');
}

/** 一条 durable 事件 → 面板的 ACP update；不认识的返回 null（session/title 在别处接、request/* 静默跳过） */
function toUpdate(
	event: WireEvent,
	ownRpcIds: Set<string>
): { sessionUpdate: 'user_message_chunk' | 'agent_message_chunk'; content: { type: 'text'; text: string } } | null {
	const message = messageOf(event);
	if (!message) return null;
	if (event.type === 'user/message') {
		// 自己发的这条本地已显示（send() push 过）：按 prompt 的 requestId 认出来跳过
		const source = message.source;
		if (source?.kind && source.kind !== 'user' && source.kind !== 'user-rpc') return null;
		if (source?.rpcId && ownRpcIds.has(source.rpcId)) return null;
		const text = textOf(message);
		if (!text) return null;
		return { sessionUpdate: 'user_message_chunk' as const, content: { type: 'text', text } };
	}
	if (event.type === 'assistant/message') {
		const text = textOf(message);
		if (!text) return null;
		return { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text', text } };
	}
	return null;
}

/** 工具调用事件的卡片 update（tool/call 挂起 → tool/result 完成），实时流与历史回放共用 */
function toolUpdate(event: WireEvent): Record<string, unknown> | null {
	if (event.type !== 'tool/call' && event.type !== 'tool/result') return null;
	const d = event['data'] as { callId?: string; name?: string; message?: { content?: Array<{ type?: string; text?: string }> } } | null;
	const callId = d?.callId;
	if (!callId) return null;
	if (event.type === 'tool/call') {
		return {
			sessionUpdate: 'tool_call',
			toolCallId: callId,
			title: d?.name ?? m.agent_turn_tool_call(),
			kind: 'other',
			status: 'in_progress'
		};
	}
	const outText = (d?.message?.content ?? [])
		.filter((p) => p?.type === 'text')
		.map((p) => p.text ?? '')
		.join('');
	return {
		sessionUpdate: 'tool_call_update',
		toolCallId: callId,
		status: 'completed',
		...(outText ? { content: { type: 'text', text: outText.slice(0, 400) } } : {})
	};
}

type PendingPrompt = {
	cancelRequested: boolean;
	cancel?: () => void;
	requestCancel: () => void;
	finish: (result: PromptResult, eventType?: string) => void;
};

// 有状态（持有 sessionId 与 follow 流），必须是单例：agentSession 每次操作都调
// bridge() 取实例，若每次新建，前一次 start 绑定的会话就丢给了下一个闭包
let cached: AcpBridge | undefined;

export function nativeSessionBridge(): AcpBridge | undefined {
	if (cached) return cached;
	const session = api();
	if (!session) return undefined;

	let sessionId: string | null = null;
	let cancelFollow: (() => void) | null = null;
	let followVersion = 0;
	let lifecycle = 0;
	let followFailed = false;
	/** 本窗口自己发的 prompt requestId：follow 流里认出来跳过（本地已显示） */
	const ownRpcIds = new Set<string>();
	let emit: ((e: AcpEvent) => void) | null = null;
	let pending: PendingPrompt | null = null;
	const turns = new NativeTurnTracker();
	/** 本轮流式输出已累计的文本长度：assistant/message 落地时用它扣掉已流式显示的部分 */
	let streamedLen = 0;

	function observeTurn(event: WireEvent, live: boolean): void {
		const result = turns.observe(event, live);
		if (result) pending?.finish(result, event.type === 'agent/inbox/spliced' ? 'turn/aborted' : event.type);
	}

	function onFrame(frame: unknown): void {
		const f = frame as {
			type: string;
			header?: { id?: string };
			records?: Array<WireEvent | { event: WireEvent }>;
			event?: WireEvent;
			frame?: { type: string; chunk?: { type?: string; text?: string } };
		};
		if (f.type === 'snapshot') {
			// 打开/回放一个会话：历史 records 依序翻译（openChat 的回放语境里 user 也显示；
			// 工具卡片同样回放，否则接续旧会话只剩文字、看不到 agent 做过什么）
			for (const entry of f.records ?? []) {
				const record = ('event' in entry ? entry.event : entry) as WireEvent;
				observeTurn(record, false);
				const tool = toolUpdate(record);
				if (tool) {
					emit?.({ type: 'update', update: tool as never });
					continue;
				}
				const update = toUpdate(record, ownRpcIds);
				if (update) emit?.({ type: 'update', update });
			}
			return;
		}
		if (f.type === 'assistant-stream' && f.frame) {
			// 逐 token 流：text-delta 增量推进面板的同一条 agent 消息；
			// reasoning（思考）块与 start/end 结构帧不进正文
			if (f.frame.type === 'chunk' && f.frame.chunk?.type === 'text-delta' && f.frame.chunk.text) {
				streamedLen += f.frame.chunk.text.length;
				emit?.({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: f.frame.chunk.text } } });
			}
			return;
		}
		if (f.type === 'event' && f.event) {
			// Orca 报上来这一轮改过的文件：转给页面（插件 shim 出 Diff 条），不进对话、不参与轮次判定
			if (f.event.type === 'typwriter/turn-diff') {
				try {
					window.dispatchEvent(new CustomEvent('typwriter:turn-diff', { detail: f.event['data'] }));
				} catch {
					/* 没有页面可通知：丢弃 */
				}
				return;
			}
			observeTurn(f.event, true);
			// 工具调用：tool/call（挂起）→ tool/result（完成/失败），按 callId 配对成步骤卡片
			if (f.event.type === 'tool/call' || f.event.type === 'tool/result') {
				const tool = toolUpdate(f.event);
				if (tool) emit?.({ type: 'update', update: tool as never });
				return;
			}
			// 会话标题：DSH 在 follow 流里下发（session/list 不带）；记下供历史列表显示
			if (f.event.type === 'session/title' && sessionId) {
				const t = f.event['data'] as { title?: string } | null;
				if (typeof t?.title === 'string' && t.title) setKnownSessionTitle(sessionId, t.title);
				return;
			}
			if (f.event.type === 'assistant/message') {
				// 整条落地：只补流式没送到的尾巴（流式期间断线或漏帧时兜底），不做二次全文
				const full = textOf(messageOf(f.event) ?? { content: [] });
				const tail = full.slice(streamedLen);
				streamedLen = 0;
				if (tail) emit?.({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: tail } } });
				return;
			}
			const update = toUpdate(f.event, ownRpcIds);
			if (update) emit?.({ type: 'update', update });
		}
	}

	function subscribe(gateway: SessionApi, id: string, version: number): Promise<() => void> {
		function failFollow(message: string): void {
			if (version !== followVersion) return;
			followFailed = true;
			pending?.finish(failure(message));
			emit?.({ type: 'state', state: 'failed', detail: message });
		}
		return gateway.follow(id, {
			onFrame: (frame) => {
				if (version === followVersion) onFrame(frame);
			},
			onError: (e) => failFollow(m.agent_err_stream_disconnected({ error: e.message })),
			onDone: () => failFollow(m.agent_err_stream_closed())
		});
	}

	function emitReady(id: string): void {
		// takesSelection：视觉/源码编辑器的划选以 pill 跟随消息（native 侧序列化进文本，见 prompt）
		emit?.({
			type: 'state',
			state: 'ready',
			title: orcaAgentName(),
			chat: id,
			history: true,
			takesSelection: true,
			takesImages: false
		});
	}

	// 切到新会话失败时恢复原会话的 follow 流：候选流建立前不取消旧订阅，旧流帧在新流接上后才停。
	async function attach(gateway: SessionApi, id: string): Promise<void> {
		const previousId = sessionId;
		const previousUnfollow = cancelFollow;
		const version = ++followVersion;
		cancelFollow = null;
		pending?.finish(cancelled());
		let candidateUnfollow: (() => void) | null = null;
		try {
			await captureSessionLaunchModel(id, gateway);
			sessionId = id;
			followFailed = false;
			turns.reset();
			streamedLen = 0;
			const unfollow = await subscribe(gateway, id, version);
			if (version !== followVersion) {
				unfollow();
				throw new Error(m.agent_err_switch_cancelled());
			}
			candidateUnfollow = unfollow;
			previousUnfollow?.();
			cancelFollow = unfollow;
			markTypwriterSession(id);
			if (activeRoot) pinSession(activeRoot, id);
			emitReady(id);
		} catch (error) {
			candidateUnfollow?.();
			if (version !== followVersion) throw error;
			previousUnfollow?.();
			followVersion += 1;
			sessionId = previousId;
			followFailed = false;
			turns.reset();
			streamedLen = 0;
			if (previousId) {
				try {
					const restored = await subscribe(gateway, previousId, followVersion);
					if (version + 1 === followVersion) cancelFollow = restored;
					else restored();
				} catch (restoreError) {
					followFailed = true;
					const detail = restoreError instanceof Error ? restoreError.message : String(restoreError);
					emit?.({ type: 'state', state: 'failed', detail });
				}
				if (!followFailed) emitReady(previousId);
			}
			throw error;
		}
	}

	const bridge: AcpBridge = {
		detect: async () => ({ dsh: true }),
		async start(opts?: { fresh?: boolean; cwd?: string }) {
			if (!aiRunPermitted()) return { ok: false as const, reason: 'closed' as const };
			const life = ++lifecycle;
			// 统一成正斜杠：workspaceRoot 给的是 Windows 反斜杠路径，而 DSH 的会话 cwd 幂等
			// 采纳按字面比对——斜杠方向不一致会被当成"别人的目录"拒绝（实测报 belongs to）
			const root = (opts?.cwd ?? workspaceRoot.current ?? '').replace(/\\/g, '/');
			activeRoot = root;
			if (!root) return { ok: false as const, reason: 'no-folder' as const };
			try {
				const mine = (await session.list()).filter((c) => (c.cwd ?? '').replace(/\\/g, '/').toLowerCase() === root.toLowerCase());
				if (life !== lifecycle || !aiRunPermitted()) return { ok: false as const, reason: 'closed' as const };
				// 目标会话三选一：
				//   fresh（「开新对话」）→ 全新空白会话（侧栏同步可见，不吞掉旧会话）
				//   粘住的（面板开合/整页刷新后）→ 原会话，绝不被"最新"挤掉
				//   首次进入 → 最新非空会话
				const target = chooseTypwriterSession(mine, pinnedFor(root), !!opts?.fresh);
				const r = await session.create({ cwd: root, sessionId: target });
				if (life !== lifecycle || !aiRunPermitted()) return { ok: false as const, reason: 'closed' as const };
				await attach(session, r.sessionId);
				return { ok: true as const, agent: 'dsh' as const };
			} catch (e) {
				console.error('[typwriter] native start failed:', e);
				return { ok: false as const, reason: 'failed' as const, error: e instanceof Error ? e.message : String(e) };
			}
		},
		async prompt(blocks) {
			if (!sessionId || followFailed) return failure(m.main_err_session_not_ready());
			if (pending) return failure(m.main_err_session_busy());
			const id = sessionId;
			const version = followVersion;
			// 网关这条链路只收文本：划选 pill（resource，file://…#Lfirst:last）序列化成文字随行，
			// 图片 v1 仍不带（models 未验证识图；deepseek-v4 支持后在 imageBlocks 处接）
			const words = blocks
				.filter((b) => (b as { type?: string }).type === 'text')
				.map((b) => (b as { text: string }).text)
				.join('\n\n');
			const picks = blocks
				.filter((b) => (b as { type?: string }).type === 'resource')
				.map((b) => (b as { resource: { uri?: string; text?: string } }).resource)
				.filter((r) => r && (r.uri || r.text))
				.map((r) => `[选中内容] ${r.uri ?? ''}\n<<<\n${r.text ?? ''}\n>>>`);
			const text = [words, ...picks].filter(Boolean).join('\n\n');
			// 首条消息生成可读标题（本地面板列表用这个；DSH 的 session/title 只在 follow 流里到）
			if (sessionId && text) seedSessionTitle(sessionId, text);
			const requestId = 'native-req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
			ownRpcIds.add(requestId);
			const { promise, resolve } = Promise.withResolvers<{ result: PromptResult; eventType?: string }>();
			// Orca's agents run as their own programs and a turn with tools can take a while: five minutes, not three
			const timer = setTimeout(() => prompt.finish(failure(m.agent_turn_end_timeout_orca())), 300000);
			let cancelTimer: ReturnType<typeof setTimeout> | undefined;
			const prompt: PendingPrompt = {
				cancelRequested: false,
				requestCancel() {
					if (prompt.cancelRequested) return;
					prompt.cancelRequested = true;
					cancelTimer = setTimeout(() => prompt.finish(failure(m.agent_turn_cancel_unconfirmed())), 15000);
					prompt.cancel?.();
				},
				finish(result, eventType) {
					if (pending !== prompt) return;
					pending = null;
					turns.clear();
					clearTimeout(timer);
					clearTimeout(cancelTimer);
					resolve({ result, eventType });
				}
			};
			pending = prompt;
			turns.track(requestId);
			void (async () => {
				try {
					const { accepted } = await session.prompt(id, text, requestId);
					if (pending !== prompt) return;
					if (!accepted) {
						prompt.finish(failure(m.agent_turn_gateway_rejected()));
						return;
					}
					prompt.cancel = () => {
						void session.cancel(id).catch((e: unknown) => prompt.finish(failure(e instanceof Error ? e.message : String(e))));
					};
					if (prompt.cancelRequested) prompt.cancel();
				} catch (e) {
					prompt.finish(failure(e instanceof Error ? e.message : String(e)));
				}
			})();
			const { result, eventType } = await promise;
			if (version === followVersion) {
				window.dispatchEvent(
					new CustomEvent('typwriter:agent-turn-end', {
						detail: { type: eventType ?? 'turn/error', sessionId: id, stopReason: result.stopReason, error: result.error }
					})
				);
				if (!followFailed) emit?.({ type: 'state', state: 'ready', title: orcaAgentName(), chat: id, history: true });
			}
			return result;
		},
		cancel() {
			pending?.requestCancel();
		},
		answer() {
			/* 原生会话的审批走 DSH 自己的会话 UI；面板暂不承接权限卡 */
		},
		async setConfig() {
			/* 原生会话没有 ACP config 表面 */
		},
		async chats() {
			const root = (activeRoot || (workspaceRoot.current ?? '')).replace(/\\/g, '/').toLowerCase();
			try {
				return { ok: true as const, chats: listTypwriterSessions(await session.list(), root, sessionId, pinnedFor(root)) };
			} catch (e) {
				return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
			}
		},
		async openChat(id) {
			if (!aiRunPermitted()) return { ok: false, error: m.main_err_ai_disabled() };
			try {
				await attach(session, id);
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e instanceof Error ? e.message : String(e) };
			}
		},
		async renameChat(id, title) {
			const name = title.trim();
			// Orca's host renames the conversation in Orca too; one without the channel (DSH's) renames Typwriter's list only
			if (!session.renameSession || !name) return renameTypwriterSession(id, title);
			try {
				const r = await session.renameSession(id, name);
				if (!r?.ok) return { ok: false, error: r?.error ?? m.agent_hist_rename_failed() };
				// 本地标题优先于列表里的：一起改，否则列表还显示旧名
				commitSessionTitle(id, r.title ?? name);
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e instanceof Error ? e.message : String(e) };
			}
		},
		async forgetChat(id) {
			if (!session.forgetSession) return forgetTypwriterSession(id, sessionId);
			if (id === sessionId) return { ok: false, error: m.agent_hist_remove_current() };
			try {
				const r = await session.forgetSession(id);
				if (!r?.ok) return { ok: false, error: r?.error ?? m.agent_hist_remove_failed() };
				dropSessionTitle(id);
				return { ok: true };
			} catch (e) {
				return { ok: false, error: e instanceof Error ? e.message : String(e) };
			}
		},
		close() {
			// 会话本体保留在 DSH（侧栏继续可见可续聊）；这里只断开自己的事件流
			lifecycle++;
			followVersion++;
			pending?.finish(cancelled());
			turns.clear();
			streamedLen = 0;
			cancelFollow?.();
			cancelFollow = null;
			sessionId = null;
		},
		onEvent(cb) {
			emit = cb;
			return () => {
				if (emit === cb) emit = null;
			};
		}
	};
	cached = bridge;
	return bridge;
}
