// DSH 原生会话桥：与 AcpBridge 同形，内部直连同源 Gateway（window.texpileSession）。
// 会话即 DSH 工作区原生会话——侧栏可见、可管理、可续聊——并免掉自起 acp 子进程。
// 事件翻译：DSH 的 durable 事件（user/message、assistant/message…）→ 面板现有的
// ACP update 形状（agentItems.applyUpdate 消费），UI 组件零改动。
import type { AcpBridge } from './acpBridge';
import type { AcpEvent, ChatInfo, PromptResult } from './agentPanel.types';
import { workspaceRoot } from '$lib/workspace/workspaceStore';

type SessionApi = {
	available(): boolean;
	create(opts: { cwd?: string; sessionId?: string }): Promise<{ sessionId: string; agentPreset?: string }>;
	prompt(sessionId: string, text: string, requestId: string): Promise<{ accepted: boolean }>;
	cancel(sessionId: string): Promise<unknown>;
	list(): Promise<Array<{ sessionId: string; updatedAt: number; cwd?: string; blank?: boolean }>>;
	page(sessionId: string, maxMessages?: number): Promise<{ records: unknown[]; hasMore: boolean } | null>;
	follow(
		sessionId: string,
		handlers: { onFrame: (f: unknown) => void; onDone?: () => void; onError?: (e: Error) => void }
	): Promise<() => void>;
};

// 会话粘性：面板开合 / 页面重载后仍回到"当前正在用的那个"会话，而不是永远吸附最新。
// 模块级 + localStorage 双层：前者管面板开合，后者管整页刷新。换工作区由 cwd 校验拦下。
const PIN_KEY = 'texpile:agent-session-pin';
/** 本次面板实际使用的 AGENT 目录（= 会话 cwd / DSH Workspace 路径）；start 时设置 */
let activeRoot = '';
let pinnedSessionId: string | null = null;
try {
	pinnedSessionId = JSON.parse(localStorage.getItem(PIN_KEY) ?? 'null') as string | null;
} catch {
	pinnedSessionId = null;
}
function pinSession(root: string, id: string): void {
	pinnedSessionId = id;
	try {
		localStorage.setItem(PIN_KEY, JSON.stringify({ root, id }));
	} catch {
		/* 隐私模式等：粘性降级为会话内有效 */
	}
}
// 已知标题：session/title 事件 + 本地首条消息种子。session/list 不带标题，DSH 只在 follow 流里发
const knownTitles = new Map<string, string>();

// 本地可读标题（只存在 Typwriter 的 localStorage，不写回 DSH）：圈选会话的 DSH 标题
// 会是 "[AG-EDIT] file:///..."，列表里完全没法认；这里改成 "main.typ L11–15 · 意图"。
const LOCAL_TITLES_KEY = 'texpile:agent-chat-titles';
const localTitles = new Map<string, string>();
try {
	const saved = JSON.parse(localStorage.getItem(LOCAL_TITLES_KEY) ?? '{}') as Record<string, string>;
	for (const [id, title] of Object.entries(saved)) if (typeof title === 'string' && title) localTitles.set(id, title);
} catch {
	/* 损坏的本地标题不影响会话 */
}

function saveLocalTitles(): void {
	try {
		localStorage.setItem(LOCAL_TITLES_KEY, JSON.stringify(Object.fromEntries(localTitles)));
	} catch {
		/* 隐私模式：仅内存有效 */
	}
}

/** 把 prompt 变成列表里认得出的标题；圈选 prompt 解析文件/行范围/意图，其它取首行 */
export function readableChatTitle(text: string): string {
	const m = /\[AG-EDIT\]\s*file:\/\/(.+?)#L(\d+):(\d+)/.exec(text);
	if (m) {
		const file = decodeURIComponent(m[1]).split(/[\\/]/).pop() ?? m[1];
		const intent = /\[意图\]\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? '';
		const range = `L${m[2]}\u2013${m[3]}`;
		return intent ? `${file} ${range} \u00b7 ${intent.slice(0, 28)}` : `${file} ${range}`;
	}
	return text.trim().split('\n')[0].slice(0, 48);
}

function setLocalTitle(sessionId: string, title: string): void {
	if (!title) return;
	localTitles.set(sessionId, title);
	saveLocalTitles();
}

function api(): SessionApi | undefined {
	return (globalThis as { texpileSession?: SessionApi }).texpileSession;
}

type WireEvent = { type: string; seq: number; time: number } & Record<string, unknown>;
type MessageLike = { role?: string; content?: Array<{ type?: string; text?: string }>; source?: { kind?: string; rpcId?: string } };

function messageOf(event: WireEvent): MessageLike | null {
	const payload = event['data'];
	if (!payload || typeof payload !== 'object') return null;
	if ('message' in payload) return payload.message as MessageLike;
	return event.type === 'user/message' ? (payload as MessageLike) : null;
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
			title: d?.name ?? '工具调用',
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

function failure(error: string): PromptResult {
	return { ok: false, error, stopReason: 'error', changes: [] };
}

function cancelled(): PromptResult {
	return { ok: true, stopReason: 'cancelled', changes: [] };
}

type TurnData = {
	turn?: number;
	requestId?: string;
	reason?: { kind?: string; error?: { message?: string } };
	error?: { message?: string } | string;
};

function terminalResult(type: string, data?: TurnData): PromptResult | undefined {
	if (type === 'turn/aborted' || (type === 'turn/end' && data?.reason?.kind === 'aborted')) return cancelled();
	if (type === 'turn/error' || (type === 'turn/end' && data?.reason?.kind === 'error')) {
		return failure(
			data?.reason?.error?.message || (typeof data?.error === 'string' ? data.error : data?.error?.message) || 'AGENT 轮次失败'
		);
	}
	if (type !== 'turn/end') return undefined;
	switch (data?.reason?.kind) {
		case 'blocked':
			return failure('AGENT 轮次被阻止');
		case 'interrupted':
			return failure('AGENT 轮次已中断');
		case 'max-tokens':
			return { ok: true, stopReason: 'max_tokens', changes: [] };
		default:
			return { ok: true, stopReason: 'end_turn', changes: [] };
	}
}

type PendingPrompt = {
	requestId: string;
	turn?: number;
	inboxIndex?: number;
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
	let followFailed = false;
	/** 本窗口自己发的 prompt requestId：follow 流里认出来跳过（本地已显示） */
	const ownRpcIds = new Set<string>();
	let emit: ((e: AcpEvent) => void) | null = null;
	let pending: PendingPrompt | null = null;
	let activeTurn: number | undefined;
	/** 本轮流式输出已累计的文本长度：assistant/message 落地时用它扣掉已流式显示的部分 */
	let streamedLen = 0;

	function observeTurn(event: WireEvent, live: boolean): void {
		const data = event['data'] as TurnData | undefined;
		if (event.type === 'turn/start') activeTurn = data?.turn;
		const prompt = pending;
		if (prompt && event.type === 'user/message' && messageOf(event)?.source?.rpcId === prompt.requestId) {
			prompt.turn = data?.turn ?? activeTurn;
		}
		// DSH claims the queued input before pre-step, which can fail before user/message is written.
		if (prompt && event.type === 'agent/inbox/spliced') {
			const splice = event['data'] as {
				target: string;
				start: number;
				removedCount?: number;
				inserted: MessageLike[];
				outcome?: string;
			};
			if (splice?.target === 'next-turn') {
				const removed = splice.removedCount ?? 0;
				const index = prompt.inboxIndex;
				if (index !== undefined && index >= splice.start) {
					if (index < splice.start + removed) {
						prompt.inboxIndex = undefined;
						if (splice.outcome === 'canceled') prompt.finish(cancelled(), 'turn/aborted');
						else prompt.turn = activeTurn;
					} else {
						prompt.inboxIndex = index - removed + splice.inserted.length;
					}
				}
				const inserted = splice.inserted.findIndex((message) => message.source?.rpcId === prompt.requestId);
				if (inserted >= 0) prompt.inboxIndex = splice.start + inserted;
			}
		}
		const result = terminalResult(event.type, data);
		if (!result) return;
		const turn = data?.turn;
		const matches = data?.requestId
			? data.requestId === prompt?.requestId
			: turn !== undefined
				? turn === prompt?.turn
				: live && (activeTurn === undefined || activeTurn === prompt?.turn);
		if (prompt && matches) prompt.finish(result, event.type);
		if (turn === undefined || turn === activeTurn) activeTurn = undefined;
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
				if (typeof t?.title === 'string' && t.title) knownTitles.set(sessionId, t.title);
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

	const attach = async (id: string): Promise<void> => {
		const version = ++followVersion;
		pending?.finish(cancelled());
		cancelFollow?.();
		cancelFollow = null;
		sessionId = id;
		followFailed = false;
		activeTurn = undefined;
		streamedLen = 0;
		if (activeRoot) pinSession(activeRoot, id);
		// takesSelection：视觉/源码编辑器的划选以 pill 跟随消息（native 侧序列化进文本，见 prompt）
		emit?.({
			type: 'state',
			state: 'ready',
			title: 'DeepSeek Harness',
			chat: id,
			history: true,
			takesSelection: true,
			takesImages: false
		});
		function failFollow(message: string): void {
			if (version !== followVersion) return;
			followFailed = true;
			pending?.finish(failure(message));
			emit?.({ type: 'state', state: 'failed', detail: message });
		}
		const unfollow = await session.follow(id, {
			onFrame: (frame) => {
				if (version === followVersion) onFrame(frame);
			},
			onError: (e) => failFollow(`会话流断开：${e.message}`),
			onDone: () => failFollow('会话流已关闭')
		});
		if (version === followVersion) cancelFollow = unfollow;
		else unfollow();
	};

	const bridge: AcpBridge = {
		detect: async () => ({ dsh: true }),
		async start(opts?: { fresh?: boolean; cwd?: string }) {
			// 统一成正斜杠：workspaceRoot 给的是 Windows 反斜杠路径，而 DSH 的会话 cwd 幂等
			// 采纳按字面比对——斜杠方向不一致会被当成"别人的目录"拒绝（实测报 belongs to）
			const root = (opts?.cwd ?? workspaceRoot.current ?? '').replace(/\\/g, '/');
			activeRoot = root;
			if (!root) return { ok: false as const, reason: 'no-folder' as const };
			try {
				const mine = (await session.list()).filter((c) => (c.cwd ?? '').replace(/\\/g, '/').toLowerCase() === root.toLowerCase());
				// 目标会话三选一：
				//   fresh（「开新对话」）→ 全新空白会话（侧栏同步可见，不吞掉旧会话）
				//   粘住的（面板开合/整页刷新后）→ 原会话，绝不被"最新"挤掉
				//   首次进入 → 最新非空会话
				let target: string | undefined;
				if (!opts?.fresh && pinnedSessionId && mine.some((c) => c.sessionId === pinnedSessionId)) {
					target = pinnedSessionId;
				} else if (!opts?.fresh) {
					target = mine.filter((c) => !c.blank).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.sessionId;
				}
				const r = await session.create({ cwd: root, sessionId: target });
				await attach(r.sessionId);
				return { ok: true as const, agent: 'dsh' as const };
			} catch (e) {
				console.error('[typwriter] native start failed:', e);
				return { ok: false as const, reason: 'missing' as const, program: 'dsh' };
			}
		},
		async prompt(blocks) {
			if (!sessionId || followFailed) return failure('会话未就绪');
			if (pending) return failure('上一轮 AGENT 请求尚未结束');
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
			if (sessionId && text) {
				const title = readableChatTitle(text);
				if (!localTitles.has(sessionId)) setLocalTitle(sessionId, title);
				if (!knownTitles.has(sessionId)) knownTitles.set(sessionId, title);
			}
			const requestId = 'native-req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
			ownRpcIds.add(requestId);
			const { promise, resolve } = Promise.withResolvers<{ result: PromptResult; eventType?: string }>();
			const timer = setTimeout(() => prompt.finish(failure('未收到 AGENT 轮次结束事件（3 分钟超时）')), 180000);
			let cancelTimer: ReturnType<typeof setTimeout> | undefined;
			const prompt: PendingPrompt = {
				requestId,
				cancelRequested: false,
				requestCancel() {
					if (prompt.cancelRequested) return;
					prompt.cancelRequested = true;
					cancelTimer = setTimeout(() => prompt.finish(failure('未收到 AGENT 取消确认')), 15000);
					prompt.cancel?.();
				},
				finish(result, eventType) {
					if (pending !== prompt) return;
					pending = null;
					clearTimeout(timer);
					clearTimeout(cancelTimer);
					resolve({ result, eventType });
				}
			};
			pending = prompt;
			void (async () => {
				try {
					const { accepted } = await session.prompt(id, text, requestId);
					if (pending !== prompt) return;
					if (!accepted) {
						prompt.finish(failure('网关未接受 AGENT 请求'));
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
				if (!followFailed) emit?.({ type: 'state', state: 'ready', title: 'DeepSeek Harness', chat: id, history: true });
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
		async chats(): Promise<ChatInfo[]> {
			const root = (activeRoot || (workspaceRoot.current ?? '')).replace(/\\/g, '/').toLowerCase();
			const list = await session.list();
			return (
				list
					// 只看当前项目；空白会话（建了没发消息）只在它是当前/粘住的会话时保留
					.filter((c) => (c.cwd ?? '').replace(/\\/g, '/').toLowerCase() === root)
					.filter((c) => !c.blank || c.sessionId === sessionId || c.sessionId === pinnedSessionId)
					.sort((a, b) => b.updatedAt - a.updatedAt)
					.map((c) => ({
						id: c.sessionId,
						// 标题优先级：本地面板起的可读标题 > DSH session/title > 无（UI 用 id 前 8 位兜底）
						title: localTitles.get(c.sessionId) ?? knownTitles.get(c.sessionId) ?? null,
						updatedAt: new Date(c.updatedAt).toISOString()
					}))
			);
		},
		async openChat(id) {
			try {
				await attach(id);
				return { ok: true };
			} catch (e) {
				return { ok: false, error: String((e as Error).message || e) };
			}
		},
		close() {
			// 会话本体保留在 DSH（侧栏继续可见可续聊）；这里只断开自己的事件流
			followVersion++;
			pending?.finish(cancelled());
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
