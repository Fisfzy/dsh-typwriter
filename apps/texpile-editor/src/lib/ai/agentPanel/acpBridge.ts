// The window's side of the agent conversation (preload's texpileAcp). Absent outside the desktop app
import type { AcpEvent, ChatInfo, PromptResult, StartResult } from './agentPanel.types';

export type AcpBridge = {
	detect(): Promise<Record<string, boolean>>;
	/** fresh：开一条全新空白会话（「开新对话」）；省略时按桥自己的粘性/接续规则选会话 */
	start(opts?: { fresh?: boolean; cwd?: string }): Promise<StartResult>;
	prompt(blocks: unknown[]): Promise<PromptResult>;
	cancel(): void;
	answer(id: string, optionId: string | null): void;
	setConfig(configId: string, value: string): Promise<void>;
	chats(): Promise<ChatInfo[]>;
	openChat(id: string): Promise<{ ok: boolean; error?: string }>;
	/** rename a past chat (Orca's sessions: in Orca too); a bridge without it cannot */
	renameChat?(id: string, title: string): Promise<{ ok: boolean; error?: string }>;
	/** drop a past chat from the list; a bridge without it cannot */
	forgetChat?(id: string): Promise<{ ok: boolean; error?: string }>;
	close(): void;
	onEvent(cb: (event: AcpEvent) => void): () => void;
};

export function acpBridge(): AcpBridge | undefined {
	return (globalThis as { texpileAcp?: AcpBridge }).texpileAcp;
}
