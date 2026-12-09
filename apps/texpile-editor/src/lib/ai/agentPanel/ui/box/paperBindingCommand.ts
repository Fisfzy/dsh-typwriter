import { fileMode } from '$lib/workspace/fileMode.svelte';
import { hasPaperVersions, paperBindingEvent, parsePaperBindingCommand } from '$lib/workspace/paperVersions';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import type { AgentCommand } from '../../agentPanel.types';
import { SlashMenu } from './slashMenu.svelte';

function canConnectPaper(): boolean {
	return hasPaperVersions() && !!workspaceRoot.current && !fileMode.current;
}

export function createPaperPrompt(getCommands: () => AgentCommand[]) {
	return {
		get commands(): AgentCommand[] {
			const commands = getCommands();
			if (!canConnectPaper()) return commands;
			return [{ name: '连接仓库', description: '只读探测 Git，确认后绑定论文仓库', hint: '仓库地址（可选）' }, ...commands];
		},
		slash(text: () => string): SlashMenu {
			return new SlashMenu(text, () => this.commands);
		},
		run(text: string): boolean {
			const request = canConnectPaper() ? parsePaperBindingCommand(text) : null;
			if (!request) return false;
			window.dispatchEvent(new CustomEvent(paperBindingEvent, { detail: request }));
			return true;
		}
	};
}
