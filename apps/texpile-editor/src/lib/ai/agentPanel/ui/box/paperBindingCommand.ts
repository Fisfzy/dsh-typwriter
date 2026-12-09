import { fileMode } from '$lib/workspace/fileMode.svelte';
import { hasPaperVersions, paperBindingEvent, parsePaperBindingCommand } from '$lib/workspace/paperVersions';
import { workspaceRoot } from '$lib/workspace/workspaceStore';
import type { AgentCommand } from '../../agentPanel.types';

function canConnectPaper(): boolean {
	return hasPaperVersions() && !!workspaceRoot.current && !fileMode.current;
}

export function paperBindingCommands(commands: AgentCommand[]): AgentCommand[] {
	if (!canConnectPaper()) return commands;
	return [{ name: '连接仓库', description: '打开论文仓库的受控连接流程', hint: '仓库地址（可选）' }, ...commands];
}

export function runPaperBindingCommand(text: string): boolean {
	const request = canConnectPaper() ? parsePaperBindingCommand(text) : null;
	if (!request) return false;
	window.dispatchEvent(new CustomEvent(paperBindingEvent, { detail: request }));
	return true;
}
