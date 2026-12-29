import { aiRunPermitted } from '$lib/ai/aiPermission.svelte';
import { m } from '$lib/paraglide/messages';
import { localizeMainError } from '$lib/i18n/mainErrorText';
import type { AcpBridge } from './acpBridge';
import { applyUpdate, availableCommands, configOptions, contextUsage, itemId } from './agentItems';
import type { ConfigWriteQueue } from './configWrites';
import type {
	AcpEvent,
	AgentCommand,
	AgentState,
	ChatItem,
	ConfigOption,
	ContextUsage,
	PermissionAsk,
	SessionUpdate
} from './agentPanel.types';

export type ChatReplay = {
	id: string;
	items: ChatItem[];
	config: ConfigOption[] | null;
	commands: AgentCommand[] | null;
	usage: ContextUsage | null;
	chat: string | null;
};

export function createChatReplay(id: string): ChatReplay {
	return { id, items: [], config: null, commands: null, usage: null, chat: null };
}

export function replayEvent(draft: ChatReplay, e: AcpEvent): void {
	if (e.type === 'state') {
		if (e.configOptions) draft.config = configOptions(e.configOptions);
		if (e.chat) draft.chat = e.chat;
		return;
	}
	if (e.type !== 'update') return;
	draftUpdate(draft, e.update);
}

function draftUpdate(draft: ChatReplay, update: SessionUpdate): void {
	if (update.sessionUpdate === 'config_option_update') draft.config = configOptions(update.configOptions);
	else if (update.sessionUpdate === 'available_commands_update') draft.commands = availableCommands(update.availableCommands);
	else if (update.sessionUpdate === 'usage_update') draft.usage = contextUsage(update) ?? draft.usage;
	else draft.items = applyUpdate(draft.items, update);
}

export type OpenChatDraft = {
	bridge: () => AcpBridge | undefined;
	conversation: number;
	replay: ChatReplay | null;
	items: ChatItem[];
	asks: PermissionAsk[];
	config: ConfigOption[];
	commands: AgentCommand[];
	usage: ContextUsage | null;
	chat: string | null;
	state: AgentState;
	history: boolean;
	chatLoading: boolean;
	chatError: string;
	configErrors: Record<string, string>;
	readonly configQueue: ConfigWriteQueue;
	flushText(): void;
	discardText(): void;
	invalidateActiveTurn(): void;
	listChats(): Promise<void>;
};

export async function performOpenChat(draft: OpenChatDraft, id: string): Promise<void> {
	const bridge = draft.bridge();
	if (!bridge || !aiRunPermitted() || draft.state !== 'ready' || draft.chatLoading || id === draft.chat) return;
	draft.invalidateActiveTurn();
	draft.flushText();
	draft.discardText();
	draft.configQueue.reset();
	draft.configErrors = {};
	const conversation = ++draft.conversation;
	const replay = createChatReplay(id);
	draft.replay = replay;
	draft.chatLoading = true;
	draft.chatError = '';
	try {
		const r = await bridge.openChat(id);
		if (draft.replay !== replay || conversation !== draft.conversation) return;
		if (r?.ok) {
			draft.items = replay.items;
			const nextConfig = r.configOptions ? configOptions(r.configOptions) : replay.config;
			if (nextConfig) {
				draft.config = nextConfig;
				draft.configQueue.syncConfirmed(nextConfig);
			}
			if (replay.commands) draft.commands = replay.commands;
			draft.usage = replay.usage;
			draft.chat = r.chat ?? replay.chat ?? id;
			draft.asks = [];
			draft.state = 'ready';
			draft.chatError = '';
			if (draft.history) void draft.listChats();
		} else {
			const reason = localizeMainError(r?.error, m.agent_hist_restore_failed());
			draft.chatError = reason;
			draft.items = [...draft.items, { kind: 'error', id: itemId(), text: reason }];
		}
	} catch (e) {
		if (draft.replay !== replay || conversation !== draft.conversation) return;
		const reason = localizeMainError(e instanceof Error ? e.message : String(e));
		draft.chatError = reason;
		draft.items = [...draft.items, { kind: 'error', id: itemId(), text: reason }];
	} finally {
		if (draft.replay === replay) {
			draft.replay = null;
			draft.chatLoading = false;
		}
	}
}
