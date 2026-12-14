// Inside Orca the native ('dsh') session runs whichever agent Orca's picker last chose. What the Typwriter-Orca
// plugin's page shim and the panel share about it: the agent's name on a window global both write and read, the
// panel's conversation on another, and the event that tells the shim what a pick did
type OrcaGlobals = { __TYPWRITER_ACTIVE_AGENT_NAME__?: string; __TYPWRITER_AGENT_SESSION__?: unknown };

/** the agent the native session runs with, as Orca names it */
export function orcaAgentName(): string {
	return (globalThis as OrcaGlobals).__TYPWRITER_ACTIVE_AGENT_NAME__ || 'Orca Agent';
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
