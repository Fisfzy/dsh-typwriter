export type SessionLaunchModel = { agent: string | null; model: string | null; reasoningEffort: string | null };

type SessionMetadata = { typwriter?: true; hidden?: true; launchModel?: SessionLaunchModel };

const KEY = 'texpile:agent-session-metadata';
let sessions: Record<string, SessionMetadata> = {};

try {
	const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
	if (value && typeof value === 'object' && !Array.isArray(value)) sessions = value as Record<string, SessionMetadata>;
} catch {
	sessions = {};
}

function save(): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(sessions));
	} catch {
		/* private browsing keeps metadata for this page only */
	}
}

export function markTypwriterSession(id: string): void {
	if (!id || sessions[id]?.typwriter) return;
	sessions = { ...sessions, [id]: { ...sessions[id], typwriter: true } };
	save();
}

export function isTypwriterSession(id: string): boolean {
	return sessions[id]?.typwriter === true;
}

export function isHiddenTypwriterSession(id: string): boolean {
	return sessions[id]?.hidden === true;
}

export function hideTypwriterSession(id: string): void {
	if (!isTypwriterSession(id)) return;
	sessions = { ...sessions, [id]: { ...sessions[id], hidden: true } };
	save();
}

export function sessionLaunchModel(id: string): SessionLaunchModel | null {
	return sessions[id]?.launchModel ?? null;
}

export function setSessionLaunchModel(id: string, launchModel: SessionLaunchModel): void {
	if (!id) return;
	sessions = { ...sessions, [id]: { ...sessions[id], typwriter: true, launchModel } };
	save();
}
