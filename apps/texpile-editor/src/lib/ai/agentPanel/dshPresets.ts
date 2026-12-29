import type { DshPresetStatus, McpSessionStatus } from './agentPanel.types';

function count(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Accept main's structured dshPresets (and partial legacy shapes) without reading ready.detail or persona text. */
export function normalizeDshPresets(raw: unknown): DshPresetStatus | null {
	const r = record(raw);
	if (!r) return null;
	const p = record(r.persona) ?? {};
	const s = record(r.skills) ?? {};
	const g = record(r.plugins) ?? {};
	if (!r.persona && !r.skills && !r.plugins && typeof r.personaRequested !== 'number' && typeof r.skillsRequested !== 'number') return null;
	return {
		persona: {
			requested: count(p.requested ?? r.personaRequested),
			forwarded: count(p.forwarded ?? r.personaForwarded)
		},
		skills: {
			requested: count(s.requested ?? r.skillsRequested),
			forwarded: count(s.forwarded ?? r.skillsForwarded),
			...(typeof s.promptOnly === 'boolean' ? { promptOnly: s.promptOnly } : {}),
			...(typeof s.verified === 'boolean' ? { verified: s.verified } : {})
		},
		plugins: {
			requested: count(g.requested ?? r.pluginsRequested),
			forwarded: count(g.forwarded ?? r.pluginsForwarded),
			...(typeof g.supported === 'boolean' ? { supported: g.supported } : {}),
			...(typeof g.reason === 'string' && g.reason.trim() ? { reason: g.reason } : {})
		}
	};
}

/** Secure-storage credential read failure, independent of HTTP support and active/configured counts. */
export function mcpSecureStorageFailure(mcp: McpSessionStatus): boolean {
	return mcp.readFailed === true || (typeof mcp.reason === 'string' && /secure storage|safeStorage/i.test(mcp.reason));
}
