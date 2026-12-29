// DSH durable 事件 → 面板 ACP update 形状的翻译：nativeBridge 的实时 follow 流与历史回放共用。
// 认识的才翻（user/message、assistant/message、tool/call、tool/result），其余交给 nativeBridge 自己处理。
import { messageOf } from './nativeTurn';
import type { MessageLike, WireEvent } from './nativeTurn';
import { m } from '$lib/paraglide/messages';

export function textOf(message: MessageLike): string {
	return (message.content ?? [])
		.filter((p) => p?.type === 'text' && typeof p.text === 'string')
		.map((p) => p.text as string)
		.join('');
}

/** 一条 durable 事件 → 面板的 ACP update；不认识的返回 null（session/title 在别处接、request/* 静默跳过） */
export function toUpdate(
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
export function toolUpdate(event: WireEvent): Record<string, unknown> | null {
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
