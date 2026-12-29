// The window's side of the agent conversation (preload's texpileAcp). Absent outside the desktop app
import type { AcpEvent, ChatInfo, ChatListResult, PromptResult, StartResult } from './agentPanel.types';

export type AcpBridge = {
	detect(): Promise<Record<string, boolean>>;
	/** fresh：开一条全新空白会话（「开新对话」）；省略时按桥自己的粘性/接续规则选会话 */
	start(opts?: { fresh?: boolean; cwd?: string }): Promise<StartResult>;
	prompt(blocks: unknown[]): Promise<PromptResult>;
	cancel(): void;
	answer(id: string, optionId: string | null): void;
	setConfig(configId: string, value: string): Promise<void | { ok?: boolean; configOptions?: unknown[]; error?: string }>;
	/** structured failure result from main; legacy array results are still accepted by the session */
	chats(): Promise<ChatListResult | ChatInfo[]>;
	openChat(id: string): Promise<{ ok: boolean; error?: string; chat?: string; configOptions?: unknown[] }>;
	/** rename a chat in Typwriter's history (Orca's sessions: in Orca too, a launched one under the same name);
	 *  a bridge without it cannot */
	renameChat?(id: string, title: string): Promise<{ ok: boolean; error?: string }>;
	/** remove a chat from Typwriter's history without deleting the agent's own session (Orca cannot delete a
	 *  chat, so there Typwriter just stops listing it) */
	forgetChat?(id: string): Promise<{ ok: boolean; error?: string }>;
	close(): void;
	onEvent(cb: (event: AcpEvent) => void): () => void;
};

export function acpBridge(): AcpBridge | undefined {
	return (globalThis as { texpileAcp?: AcpBridge }).texpileAcp;
}
