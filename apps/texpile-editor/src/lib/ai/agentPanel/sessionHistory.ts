import type { ChatInfo } from './agentPanel.types';
import { m } from '$lib/paraglide/messages';
import {
	hideTypwriterSession,
	isHiddenTypwriterSession,
	isTypwriterSession,
	sessionLaunchModel,
	setSessionLaunchModel
} from './sessionMetadata';

/** a conversation as the host lists it. DSH's list says which folder and whether a conversation is blank; Orca's
 *  lists Typwriter's conversations only, each with its title, the agent and model it runs and whether it launched */
type SessionListItem = {
	sessionId: string;
	updatedAt: number;
	cwd?: string;
	blank?: boolean;
	title?: string | null;
	agent?: string | null;
	model?: string | null;
	reasoningEffort?: string | null;
	launched?: boolean;
};
type ModelCatalogSelection = { provider: string | null; model: string | null; reasoningEffort: string | null };
type SessionHost = {
	list(): Promise<SessionListItem[]>;
	modelCatalog?(): Promise<{ default?: ModelCatalogSelection }>;
};

const knownTitles = new Map<string, string>();
const localTitles = new Map<string, string>();
const LOCAL_TITLES_KEY = 'texpile:agent-chat-titles';

try {
	const saved = JSON.parse(localStorage.getItem(LOCAL_TITLES_KEY) ?? '{}') as Record<string, string>;
	for (const [id, title] of Object.entries(saved)) if (typeof title === 'string' && title) localTitles.set(id, title);
} catch {
	/* damaged local titles do not affect sessions */
}

function saveLocalTitles(): void {
	try {
		localStorage.setItem(LOCAL_TITLES_KEY, JSON.stringify(Object.fromEntries(localTitles)));
	} catch {
		/* private browsing keeps titles in memory only */
	}
}

function setLocalTitle(id: string, title: string): void {
	if (!title) return;
	localTitles.set(id, title);
	saveLocalTitles();
}

/** the name a conversation goes by in the list from now on, as its host confirmed it (Orca renames it there too) */
export function commitSessionTitle(id: string, title: string): void {
	if (!title) return;
	setLocalTitle(id, title);
	knownTitles.set(id, title);
}

/** a conversation gone from the list (Orca's host dropped it): its remembered name goes with it */
export function dropSessionTitle(id: string): void {
	if (localTitles.delete(id)) saveLocalTitles();
	knownTitles.delete(id);
}

export function readableChatTitle(text: string): string {
	const match = /\[AG-EDIT\]\s*file:\/\/(.+?)#L(\d+):(\d+)/.exec(text);
	if (match) {
		const file = decodeURIComponent(match[1]).split(/[\\/]/).pop() ?? match[1];
		const intent = /\[意图\]\s*([^\n]+)/.exec(text)?.[1]?.trim() ?? '';
		const range = `L${match[2]}\u2013${match[3]}`;
		return intent ? `${file} ${range} \u00b7 ${intent.slice(0, 28)}` : `${file} ${range}`;
	}
	return text.trim().split('\n')[0].slice(0, 48);
}

export function setKnownSessionTitle(id: string, title: string): void {
	knownTitles.set(id, title);
}

export function seedSessionTitle(id: string, text: string): void {
	const title = readableChatTitle(text);
	if (!localTitles.has(id)) setLocalTitle(id, title);
	if (!knownTitles.has(id)) knownTitles.set(id, title);
}

export function sessionTitle(id: string): string | null {
	return localTitles.get(id) ?? knownTitles.get(id) ?? null;
}

export function chooseTypwriterSession(items: SessionListItem[], pinnedId: string | null, fresh: boolean): string | undefined {
	if (fresh) return undefined;
	if (pinnedId && !isHiddenTypwriterSession(pinnedId) && items.some((item) => item.sessionId === pinnedId)) return pinnedId;
	function latest(predicate: (item: SessionListItem) => boolean): string | undefined {
		return items.filter((item) => !item.blank && predicate(item)).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.sessionId;
	}
	return (
		latest((item) => isTypwriterSession(item.sessionId) && !isHiddenTypwriterSession(item.sessionId)) ??
		latest((item) => !isHiddenTypwriterSession(item.sessionId))
	);
}

export async function captureSessionLaunchModel(id: string, session: SessionHost): Promise<void> {
	if (sessionLaunchModel(id)) return;
	const active = await session
		.list()
		.then((items) => items.find((item) => item.sessionId === id))
		.catch(() => undefined);
	if (!active?.blank) {
		setSessionLaunchModel(id, { agent: null, model: null, reasoningEffort: null });
		return;
	}
	const model = await session
		.modelCatalog?.()
		.then((catalog) => catalog.default)
		.catch(() => undefined);
	setSessionLaunchModel(id, {
		agent: model?.provider ?? null,
		model: model?.model ?? null,
		reasoningEffort: model?.reasoningEffort ?? null
	});
}

/** Orca's list is Typwriter's conversations already, each saying whether it launched; DSH's is every chat in the
 *  folder, where Typwriter's own mark of the ones it opened is what keeps the others out */
function listsTypwriterConversationsOnly(items: SessionListItem[]): boolean {
	return items.some((item) => typeof item.launched === 'boolean');
}

export function listTypwriterSessions(
	items: SessionListItem[],
	root: string,
	currentId: string | null,
	pinnedId: string | null
): ChatInfo[] {
	const hostScoped = listsTypwriterConversationsOnly(items);
	return items
		.filter((item) => (item.cwd ?? '').replace(/\\/g, '/').toLowerCase() === root)
		.filter((item) => hostScoped || (isTypwriterSession(item.sessionId) && !isHiddenTypwriterSession(item.sessionId)))
		.filter((item) => !item.blank || item.sessionId === currentId || item.sessionId === pinnedId)
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.map((item) => {
			// what the host says each runs stands first; where it says nothing (DSH), Typwriter's record of the launch does
			const launchModel = sessionLaunchModel(item.sessionId);
			return {
				id: item.sessionId,
				title: sessionTitle(item.sessionId) ?? item.title ?? null,
				updatedAt: new Date(item.updatedAt).toISOString(),
				agent: item.agent ?? launchModel?.agent,
				model: item.model ?? launchModel?.model,
				reasoningEffort: item.reasoningEffort ?? launchModel?.reasoningEffort,
				launched: item.launched ?? !item.blank
			};
		});
}

export function renameTypwriterSession(id: string, title: string): { ok: boolean; error?: string } {
	const name = String(title || '')
		.trim()
		.slice(0, 120);
	if (!name) return { ok: false, error: m.agent_hist_title_empty() };
	if (!isTypwriterSession(id) || isHiddenTypwriterSession(id)) return { ok: false, error: m.agent_hist_unknown_chat() };
	commitSessionTitle(id, name);
	return { ok: true };
}

export function forgetTypwriterSession(id: string, currentId: string | null): { ok: boolean; error?: string } {
	if (!isTypwriterSession(id) || isHiddenTypwriterSession(id)) return { ok: false, error: m.agent_hist_unknown_chat() };
	if (id === currentId) return { ok: false, error: m.agent_hist_remove_current() };
	hideTypwriterSession(id);
	return { ok: true };
}
