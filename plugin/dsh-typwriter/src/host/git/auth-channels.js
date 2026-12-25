// 登录鉴权、我的仓库列表、克隆与外链通道。以 publish.js 的 netChannels 为基础包装一层，
// 在登录 / 退出 / 取消成功后广播 git:authChanged，由 Lead 在 rpc.js 里通过 createAuthChannels 挂载。
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { apiFetch } from './api.js';
import { account, hostOf, recall, withCredentials } from './credentials.js';
import { gitClone } from './clone.js';
import { sessionExpired } from './github.js';
import { GITHUB, GITEE, netChannels } from './publish.js';

const messageOf = (/** @type {unknown} */ body, fallback) => {
	if (body && typeof body === 'object' && typeof /** @type {{ message?: unknown }} */ (body).message === 'string') {
		return /** @type {string} */ (/** @type {{ message: string }} */ (body).message);
	}
	return fallback;
};

/**
 * 平台仓库列表（GET /user/repos，按最近更新排序）
 * @param {string} host
 * @param {number} page
 * @param {string} token
 * @param {typeof apiFetch} fetchImpl
 */
async function listHostRepos(host, page, token, fetchImpl) {
	const p = Number.isInteger(page) && page > 0 ? page : 1;
	const isGitee = host === GITEE;
	const url = isGitee
		? `https://gitee.com/api/v5/user/repos?${new URLSearchParams({ access_token: token, per_page: '100', sort: 'updated', page: String(p) })}`
		: `https://api.github.com/user/repos?per_page=100&sort=updated&page=${p}`;
	const headers = isGitee
		? { Accept: 'application/json', 'User-Agent': 'dsh-typwriter' }
		: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-typwriter' };

	let res;
	try {
		res = await fetchImpl(url, { method: 'GET', headers });
	} catch (e) {
		return { ok: false, failure: 'network', error: e instanceof Error ? e.message : String(e) };
	}
	const body = await res.json().catch(() => null);
	if (!res.ok) {
		const error = messageOf(body, `${host} answered ${res.status}`);
		if (res.status === 401 || res.status === 403) return { ok: false, failure: 'auth', error };
		return { ok: false, failure: 'other', error };
	}
	if (!Array.isArray(body)) return { ok: false, failure: 'other', error: `${host} returned an unexpected response` };
	const repos = body.map((item) => {
		const r = item && typeof item === 'object' ? item : {};
		const fullName = String(r.full_name ?? '');
		const htmlUrl = String(r.html_url ?? '');
		const cloneUrl = String(r.clone_url ?? '') || (isGitee ? (htmlUrl ? `${htmlUrl.replace(/\.git$/, '')}.git` : fullName ? `https://gitee.com/${fullName}.git` : '') : '');
		return {
			name: String(r.name ?? ''),
			fullName,
			cloneUrl,
			sshUrl: String(r.ssh_url ?? ''),
			private: Boolean(r.private),
			defaultBranch: String(r.default_branch ?? ''),
			description: r.description == null ? null : String(r.description)
		};
	});
	return { ok: true, repos };
}

/**
 * 鉴权、联网与平台通道表
 * @param {{ getSettings: () => Promise<Record<string, unknown>>, emit?: (channel: string, payload: unknown) => void, fetchImpl?: typeof apiFetch, sleep?: (ms: number) => Promise<void>, spawnImpl?: typeof spawn }} opts
 */
export function createAuthChannels({ getSettings, emit = () => {}, fetchImpl, sleep, spawnImpl } = {}) {
	const safeEmit = (channel, payload) => {
		try {
			emit(channel, payload);
		} catch {
			/* 通知失败不影响业务结果 */
		}
	};
	const base = netChannels(getSettings, {
		...(fetchImpl ? { fetchImpl } : {}),
		...(sleep ? { sleep } : {})
	});
	const request = fetchImpl || apiFetch;
	/** 正在跑的 clone：controller -> 它的 Promise，cancelClone 会等它们收尾完 */
	/** @type {Map<AbortController, Promise<unknown>>} */
	const runningClones = new Map();

	/** @param {unknown} url */
	const openExternal = async (url) => {
		const u = String(url ?? '');
		if ((!u.startsWith('https://github.com/') && !u.startsWith('https://gitee.com/')) || /[\r\n\0]/.test(u)) {
			return { ok: false, error: '不允许的地址' };
		}
		const spawnFn = spawnImpl || spawn;
		try {
			const opts = { detached: true, stdio: 'ignore', windowsHide: true };
			let child;
			if (process.platform === 'win32') {
				child = spawnFn('rundll32.exe', ['url.dll,FileProtocolHandler', u], opts);
			} else if (process.platform === 'darwin') {
				child = spawnFn('open', [u], opts);
			} else {
				child = spawnFn('xdg-open', [u], opts);
			}
			child.on?.('error', () => {});
			child.unref?.();
			return { ok: true };
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	};

	return {
		...base,
		'git:hostSignIn': async (body) => {
			const r = await base['git:hostSignIn'](body);
			if (r && r.ok) safeEmit('git:authChanged', { host: body?.host || '' });
			return r;
		},
		'git:hostSignOut': async (body) => {
			const r = await base['git:hostSignOut'](body);
			if (r) safeEmit('git:authChanged', { host: body?.host || '' });
			return r;
		},
		'git:forgetSignIns': async () => {
			const r = await base['git:forgetSignIns']();
			if (r) {
				safeEmit('git:authChanged', { host: GITHUB });
				safeEmit('git:authChanged', { host: GITEE });
			}
			return r;
		},
		'github:finishSignIn': async () => {
			const r = await base['github:finishSignIn']();
			if (r && r.ok) safeEmit('git:authChanged', { host: GITHUB });
			return r;
		},
		'github:cancelSignIn': () => {
			const r = base['github:cancelSignIn']();
			safeEmit('git:authChanged', { host: GITHUB });
			return r;
		},
		'github:signOut': async () => {
			const r = await base['github:signOut']();
			if (r) safeEmit('git:authChanged', { host: GITHUB });
			return r;
		},
		'git:hostRepos': async (opts = {}) => {
			try {
				const rawHost = opts?.host || GITHUB;
				const host = rawHost === 'github' ? GITHUB : rawHost === 'gitee' ? GITEE : rawHost;
				if (host !== GITHUB && host !== GITEE) return { ok: false, failure: 'other', error: `不支持的平台：${host}` };
				const root = homedir();
				const own = await recall(host);
				const who = own || (await account(root, host).catch(() => null));
				if (!who || (who.expiresAt !== undefined && sessionExpired(who))) {
					return { ok: false, failure: 'auth', error: `Not signed in to ${host}` };
				}
				return await listHostRepos(host, Number(opts?.page ?? 1), who.password, request);
			} catch (e) {
				return { ok: false, failure: 'other', error: e instanceof Error ? e.message : String(e) };
			}
		},
		'git:clone': async (url, parent, name, opts) => {
			const controller = new AbortController();
			const task = (async () => {
				try {
					const runClone = (auth) =>
						gitClone(url, parent, name, auth, (p) => safeEmit('git:cloneProgress', p), controller.signal, {
							shallow: opts?.shallow === true,
							...(spawnImpl ? { spawnImpl } : {})
						});
					const host = hostOf(String(url ?? ''));
					return host ? await withCredentials(parent, host, runClone) : await runClone({});
				} catch (e) {
					return { ok: false, failure: 'other', error: e instanceof Error ? e.message : String(e) };
				} finally {
					runningClones.delete(controller);
				}
			})();
			runningClones.set(controller, task);
			return await task;
		},
		'git:cancelClone': async () => {
			const active = [...runningClones.entries()];
			for (const [controller] of active) controller.abort();
			await Promise.allSettled(active.map(([, p]) => p));
			return true;
		},
		'git:openExternal': openExternal
	};
}
