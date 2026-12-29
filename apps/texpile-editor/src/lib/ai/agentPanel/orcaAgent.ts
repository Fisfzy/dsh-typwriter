// Inside Orca the native ('dsh') session runs whichever agent Orca's picker last chose. What the Typwriter-Orca
// plugin's page shim and the panel share about it: the agent's name on a window global both write and read, the
// panel's conversation on another, and the events that pass an agent pick between the shim's pill and the panel
type OrcaGlobals = {
	__TYPWRITER_ACTIVE_AGENT_NAME__?: string;
	__TYPWRITER_AGENT_SESSION__?: unknown;
	__TEXPILE_BOOTSTRAP__?: { orcaTheme?: string | null };
};

/** inside Orca: its host injects the bootstrap with the theme it runs in, which DSH's host knows nothing of */
export function inOrca(): boolean {
	return (globalThis as OrcaGlobals).__TEXPILE_BOOTSTRAP__?.orcaTheme !== undefined;
}

/** the agent the native session runs with, as Orca names it; elsewhere the native session is DeepSeek Harness */
export function orcaAgentName(): string {
	return (globalThis as OrcaGlobals).__TYPWRITER_ACTIVE_AGENT_NAME__ || (inOrca() ? 'Orca Agent' : 'DeepSeek Harness');
}

/** where the shim reaches the panel's conversation: the chat open, the agent's name, openChat */
export function shareAgentSession(session: unknown): void {
	(globalThis as OrcaGlobals).__TYPWRITER_AGENT_SESSION__ = session;
}

/** an agent or model picked in the panel: the agent's name for the panel's title, and what the pick did for the shim */
export function announceAgentSelected(name: string, detail: unknown): void {
	(globalThis as OrcaGlobals).__TYPWRITER_ACTIVE_AGENT_NAME__ = name;
	try {
		window.dispatchEvent(new CustomEvent('typwriter:agent-selected', { detail }));
	} catch {
		/* no page to tell */
	}
}

/** the shim's agent pill hands a switch to the panel with this event, and goes its own way when it comes back unhandled */
export const EXTERNAL_SELECT_AGENT_EVENT = 'typwriter:external-select-agent';
