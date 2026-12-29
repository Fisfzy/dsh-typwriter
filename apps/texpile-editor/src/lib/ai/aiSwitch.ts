// the switch in Preferences › AI, also offered where the Agent tab first asks for an agent
import { settings, setMcpEnabled, updateSettings } from '$lib/settings';
import { beginAiDisable, setLocalAiEnabled } from '$lib/ai/aiPermission.svelte';

/** the MCP server stops with the rest; turning AI back on leaves it for the reader to start again */
export async function setAiOff(off: boolean): Promise<void> {
	if (off) beginAiDisable();
	updateSettings({ aiOff: off });
	if (!off) setLocalAiEnabled(true);
	if (off && settings.current.mcpEnabled) await setMcpEnabled(false);
}
