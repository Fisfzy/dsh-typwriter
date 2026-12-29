import type { AcpBridge } from './acpBridge';
import type { ChatInfo, ChatListResult } from './agentPanel.types';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';

export function normalizeChats(raw: ChatListResult | ChatInfo[]): ChatListResult {
	if (Array.isArray(raw)) return { ok: true, chats: raw };
	if (raw && typeof raw === 'object' && raw.ok === true && Array.isArray(raw.chats)) return raw;
	if (raw && typeof raw === 'object' && raw.ok === false) return raw;
	return { ok: false, error: m.agent_hist_invalid_response() };
}

export async function fetchChatList(bridge: AcpBridge | undefined, current: () => boolean): Promise<ChatListResult | null> {
	if (!bridge) return null;
	try {
		const result = normalizeChats(await bridge.chats());
		return current() ? result : null;
	} catch (e) {
		return current() ? { ok: false, error: e instanceof Error ? e.message : String(e) } : null;
	}
}

export function chatListPatch(result: ChatListResult | null): { chats?: ChatInfo[]; chatsError?: string } {
	if (!result) return {};
	if (result.ok) return { chats: result.chats, chatsError: '' };
	return { chatsError: localizeMainError(result.error, m.agent_hist_list_failed()) };
}
