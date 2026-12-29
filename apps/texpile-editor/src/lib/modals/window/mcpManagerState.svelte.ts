// External HTTP MCP list/add/remove/test state for Preferences -> AI.
// Saved views only carry name/url/hasToken. Plaintext tokens exist solely as arguments of an
// in-flight save and are never stored on the instance, put in $state, or sent to mcpTest.
import { m } from '$lib/paraglide/messages';
import { localizeMainError, localizeMainResultError } from '$lib/i18n/mainErrorText';

export type McpManagerStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unsupported' | 'saving' | 'conflict';
export type McpServerView = { name: string; url: string; hasToken: boolean };
export type McpSetItem = { name: string; url: string; token?: string };
export type McpRevision = string | number;
export type McpSaveRequest = { servers: McpSetItem[]; expectedRevision: McpRevision };

type RawMcpServer = { name?: unknown; url?: unknown; hasToken?: unknown };
type McpListResult = { ok?: boolean; servers?: unknown; revision?: unknown; code?: string; error?: string };
type McpSetResult = {
	ok?: boolean;
	servers?: unknown;
	revision?: unknown;
	code?: string;
	conflict?: boolean;
	error?: string;
};

export type McpApi = {
	mcpList?: () => Promise<McpListResult>;
	mcpSet?: (input: McpSetItem[] | McpSaveRequest) => Promise<McpSetResult>;
	mcpTest?: (s: { name: string; url: string }) => Promise<{
		ok: boolean;
		serverInfo?: { name?: string; version?: string } | null;
		tools?: number | null;
		error?: string;
	}>;
	zoteroToken?: () => Promise<{ ok?: boolean; token?: string | null; error?: string }>;
};

const HTTP_URL = /^https?:\/\/\S+$/i;
const RESERVED_NAME = 'texpile';
const ZOTERO_URL = 'http://127.0.0.1:23119/llm-for-zotero/mcp';

function getApi(): McpApi | undefined {
	return (window as unknown as { texpileAgent?: McpApi }).texpileAgent;
}

function isRevision(value: unknown): value is McpRevision {
	return (typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isFinite(value));
}

function isValidServerList(raw: unknown): raw is RawMcpServer[] {
	if (!Array.isArray(raw)) return false;
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== 'object') return false;
		const s = item as RawMcpServer;
		if (typeof s.name !== 'string' || !s.name || typeof s.url !== 'string' || !HTTP_URL.test(s.url)) return false;
		if (seen.has(s.name)) return false;
		seen.add(s.name);
	}
	return true;
}

function toViews(raw: RawMcpServer[]): McpServerView[] {
	return raw.map((s) => ({ name: s.name as string, url: s.url as string, hasToken: s.hasToken === true }));
}

export function scrubSecret(text: string, ...tokens: (string | undefined)[]): string {
	let clean = text;
	for (const t of tokens) if (t) clean = clean.split(t).join('[redacted]');
	return clean.replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?\S+/gi, '$1[redacted]').slice(0, 240);
}

export class McpManagerState {
	status = $state<McpManagerStatus>('idle');
	servers = $state<McpServerView[] | null>(null);
	revision = $state<McpRevision | null>(null);
	loadError = $state('');
	saveError = $state('');
	testing = $state<string | null>(null);
	results = $state<Record<string, { ok: boolean; text: string }>>({});
	changed = $state(false);
	zoteroNote = $state('');
	restarting = $state(false);
	restartNote = $state('');
	private generation = 0;

	constructor(private api: () => McpApi | undefined = getApi) {}

	get canMutate(): boolean {
		return this.status === 'ready' && this.servers !== null;
	}

	get saving(): boolean {
		return this.status === 'saving';
	}

	get unsupported(): string {
		return this.status === 'unsupported' ? m.mcp_mgr_unsupported() : '';
	}

	supported(): boolean {
		const a = this.api();
		return !!a?.mcpList && !!a?.mcpSet;
	}

	private blockedReason(): string {
		switch (this.status) {
			case 'conflict':
				return this.saveError || m.main_err_mcp_conflict();
			case 'saving':
				return m.mcp_mgr_saving_blocked();
			case 'unsupported':
				return m.mcp_mgr_unsupported();
			case 'error':
				return this.loadError || this.saveError || m.mcp_mgr_error_blocked();
			default:
				return m.mcp_mgr_loading_blocked();
		}
	}

	async load(): Promise<void> {
		const gen = ++this.generation;
		if (!this.supported()) {
			this.status = 'unsupported';
			return;
		}
		this.status = 'loading';
		this.loadError = '';
		try {
			const r = await this.api()!.mcpList!();
			if (gen !== this.generation) return;
			if (!r || r.ok !== true) {
				this.loadError = scrubSecret(localizeMainResultError(r, m.mcp_mgr_load_failed()));
				this.status = 'error';
				return;
			}
			if (!isValidServerList(r.servers)) {
				this.loadError = m.mcp_mgr_invalid_list();
				this.status = 'error';
				return;
			}
			this.servers = toViews(r.servers);
			this.revision = isRevision(r.revision) ? r.revision : null;
			this.loadError = '';
			this.saveError = '';
			this.status = 'ready';
		} catch (e) {
			if (gen !== this.generation) return;
			this.loadError = scrubSecret(e instanceof Error ? e.message : String(e));
			this.status = 'error';
		}
	}

	async persist(next: McpServerView[], freshTokens?: Record<string, string>): Promise<boolean> {
		if (!this.canMutate) return false;
		const a = this.api();
		if (!a?.mcpSet) {
			this.saveError = m.mcp_mgr_save_unsupported();
			this.status = 'error';
			return false;
		}
		const gen = ++this.generation;
		const expectedRevision = this.revision;
		this.saveError = '';
		this.loadError = '';
		this.status = 'saving';
		const payload: McpSetItem[] = next.map((s) => {
			const t = freshTokens?.[s.name];
			return { name: s.name, url: s.url, ...(t ? { token: t } : {}) };
		});
		const secretValues = Object.values(freshTokens ?? {}).filter((v): v is string => !!v);
		try {
			const r = await (expectedRevision !== null ? a.mcpSet({ servers: payload, expectedRevision }) : a.mcpSet(payload));
			if (gen !== this.generation) return false;
			if (r && (r.code === 'conflict' || r.conflict === true)) {
				this.saveError = scrubSecret(localizeMainResultError({ ...r, code: 'conflict' }, m.main_err_mcp_conflict()), ...secretValues);
				this.status = 'conflict';
				return false;
			}
			if (!r || r.ok !== true) {
				this.saveError = scrubSecret(localizeMainResultError(r, m.mcp_mgr_save_failed()), ...secretValues);
				this.status = 'error';
				return false;
			}
			this.servers = isValidServerList(r.servers)
				? toViews(r.servers)
				: next.map((s) => ({ name: s.name, url: s.url, hasToken: s.hasToken || !!freshTokens?.[s.name] }));
			if (isRevision(r.revision)) this.revision = r.revision;
			this.changed = true;
			this.saveError = '';
			this.status = 'ready';
			return true;
		} catch (e) {
			if (gen !== this.generation) return false;
			this.saveError = scrubSecret(e instanceof Error ? e.message : String(e), ...secretValues);
			this.status = 'error';
			return false;
		} finally {
			for (const item of payload) delete item.token;
		}
	}

	async add(nameRaw: string, urlRaw: string, tokenRaw: string): Promise<string | null> {
		if (!this.canMutate || !this.servers) return this.blockedReason();
		const name = nameRaw.trim();
		const url = urlRaw.trim();
		const token = tokenRaw.trim();
		if (!name || !url) return m.mcp_mgr_err_name_url_required();
		if (name === RESERVED_NAME) return m.mcp_mgr_err_reserved_name({ name: RESERVED_NAME });
		if (!HTTP_URL.test(url)) return m.mcp_mgr_err_url_scheme();
		if (this.servers.some((s) => s.name === name)) return m.mcp_mgr_err_duplicate_name({ name });
		const next = [...this.servers, { name, url, hasToken: !!token }];
		const ok = await this.persist(next, token ? { [name]: token } : undefined);
		return ok ? null : this.saveError || m.mcp_mgr_save_failed();
	}

	async addOrRefreshZotero(): Promise<void> {
		if (!this.canMutate || !this.servers) return;
		this.zoteroNote = '';
		const gen = this.generation;
		let token: string | undefined;
		try {
			const r = await this.api()?.zoteroToken?.();
			token = r?.token || undefined;
			if (!token) this.zoteroNote = localizeMainError(r?.error, m.mcp_mgr_zotero_no_token());
		} catch (e) {
			this.zoteroNote = scrubSecret(e instanceof Error ? e.message : String(e));
		}
		if (!this.canMutate || !this.servers || gen !== this.generation) return;
		if (this.servers.some((s) => s.name === 'zotero')) {
			if (token) await this.persist(this.servers, { zotero: token });
			return;
		}
		const ok = await this.persist(
			[...this.servers, { name: 'zotero', url: ZOTERO_URL, hasToken: !!token }],
			token ? { zotero: token } : undefined
		);
		if (!ok && this.saveError) this.zoteroNote = '';
	}

	async test(s: McpServerView): Promise<void> {
		const a = this.api();
		if (!a?.mcpTest) {
			this.results = { ...this.results, [s.name]: { ok: false, text: m.mcp_mgr_test_unsupported() } };
			return;
		}
		this.testing = s.name;
		try {
			const r = await a.mcpTest({ name: s.name, url: s.url });
			const text = r?.ok
				? `${m.mcp_mgr_connected()}${r.serverInfo?.name ? ` · ${r.serverInfo.name}` : ''}${r.tools != null ? ` · ${m.mcp_mgr_tool_count({ count: r.tools })}` : ''}`
				: localizeMainError(r?.error, m.mcp_mgr_connect_failed());
			this.results = { ...this.results, [s.name]: { ok: !!r?.ok, text: scrubSecret(text) } };
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.results = { ...this.results, [s.name]: { ok: false, text: scrubSecret(msg) } };
		} finally {
			this.testing = null;
		}
	}

	async remove(name: string): Promise<void> {
		if (!this.canMutate || !this.servers) return;
		const next = this.servers.filter((x) => x.name !== name);
		if (await this.persist(next)) {
			const { [name]: _drop, ...rest } = this.results;
			this.results = rest;
		}
	}
}
