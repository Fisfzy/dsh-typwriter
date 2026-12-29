import type { ChatInfo } from './agentPanel.types';
import { m } from '$lib/paraglide/messages';
import {
	hideTypwriterSession,
	isHiddenTypwriterSession,
	isTypwriterSession,
	sessionLaunchModel,
	setSessionLaunchModel
} from './sessionMetadata';

type SessionListItem = { sessionId: string; updatedAt: number; cwd?: string; blank?: boolean };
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

export function listTypwriterSessions(
	items: SessionListItem[],
	root: string,
	currentId: string | null,
	pinnedId: string | null
): ChatInfo[] {
	return items
		.filter((item) => (item.cwd ?? '').replace(/\\/g, '/').toLowerCase() === root)
		.filter((item) => isTypwriterSession(item.sessionId) && !isHiddenTypwriterSession(item.sessionId))
		.filter((item) => !item.blank || item.sessionId === currentId || item.sessionId === pinnedId)
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.map((item) => {
			const launchModel = sessionLaunchModel(item.sessionId);
			return {
				id: item.sessionId,
				title: sessionTitle(item.sessionId),
				updatedAt: new Date(item.updatedAt).toISOString(),
				agent: launchModel?.agent,
				model: launchModel?.model,
				reasoningEffort: launchModel?.reasoningEffort,
				launched: !item.blank
			};
		});
}

export function renameTypwriterSession(id: string, title: string): { ok: boolean; error?: string } {
	const name = String(title || '')
		.trim()
		.slice(0, 120);
	if (!name) return { ok: false, error: m.agent_hist_title_empty() };
	if (!isTypwriterSession(id) || isHiddenTypwriterSession(id)) return { ok: false, error: m.agent_hist_unknown_chat() };
	setLocalTitle(id, name);
	knownTitles.set(id, name);
	return { ok: true };
}

export function forgetTypwriterSession(id: string, currentId: string | null): { ok: boolean; error?: string } {
	if (!isTypwriterSession(id) || isHiddenTypwriterSession(id)) return { ok: false, error: m.agent_hist_unknown_chat() };
	if (id === currentId) return { ok: false, error: m.agent_hist_remove_current() };
	hideTypwriterSession(id);
	return { ok: true };
}
