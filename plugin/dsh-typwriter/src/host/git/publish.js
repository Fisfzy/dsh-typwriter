// 发布到一个平台：建仓库、记成远程、把分支推上去（上游的 githubPublish），GitHub 和 Gitee 各一份。
// 还管登录：粘贴一个令牌，或者在浏览器里走 GitHub 的设备码登录。令牌留在这个进程里（credentials.js），
// 窗口只知道账号的名字。
import { homedir } from 'node:os';
import * as combine from './combine.js';
import { apiFetch } from './api.js';
import { account, hostOf, signIn, signOut, withCredentials } from './credentials.js';
import { gitFetch } from './fetch.js';
import { githubAccountOf, createGithubRepo, githubSignInAvailable, pollForToken, requestDeviceCode, sessionExpired } from './github.js';
import { createGiteeRepo, giteeAccountOf } from './gitee.js';
import { gitAddRemote, gitPublish, gitPush, gitSync, isRemoteName } from './remote.js';
import { runGit } from './run.js';

/** @typedef {import('./types.js').HostPublishResult} HostPublishResult */
/** @typedef {import('./types.js').SignInResult} SignInResult */

export const GITHUB = 'github.com';
export const GITEE = 'gitee.com';

/** 平台的名字 → 它的主机。别的名字不认：令牌不会被送到没听说过的地方去 */
const HOSTS = { github: GITHUB, gitee: GITEE };

/** 静默检查多久没说话就放手（上游的 QUIET_FETCH_STALL_MS） */
const QUIET_FETCH_STALL_MS = 3 * 60_000;

const text = (/** @type {unknown} */ s) => (typeof s === 'string' ? s : '');

/**
 * 窗口过来的发布选项：主机由通道定，名字和公开与否照收，远程的名字要像一个
 * @param {unknown} opts
 * @param {'github' | 'gitee'} host
 * @returns {{ host: 'github' | 'gitee', name: string, isPrivate: boolean, remote: string }}
 */
function publishOpts(opts, host) {
	const o = opts && typeof opts === 'object' ? /** @type {Record<string, unknown>} */ (opts) : {};
	return {
		host,
		name: String(o.name ?? ''),
		isPrivate: o.isPrivate !== false,
		remote: String(o.remote ?? 'origin')
	};
}

/**
 * 这个插件自己的 GitHub OAuth App 的 client id：插件设置里的，或者环境变量里的。
 * 上游 Texpile 的那个不能用——拿它登录，令牌会记在上游名下。
 * @param {Record<string, unknown>} [settings]
 * @returns {string}
 */
export function githubClientId(settings) {
	return String(process.env.TYPWRITER_GITHUB_CLIENT_ID || settings?.githubClientId || '');
}

/**
 * 这个仓库的远程在哪个主机上：这个分支跟踪的那个，没有就是第一个远程。读不出来是 null
 * @param {string} root
 * @returns {Promise<string | null>}
 */
export async function remoteHost(root) {
	const current = (await runGit(root, ['branch', '--show-current']).catch(() => '')).trim();
	const tracked = current ? (await runGit(root, ['config', '--get', `branch.${current}.remote`]).catch(() => '')).trim() : '';
	const name = tracked || (await runGit(root, ['remote']).catch(() => '')).split(/\r?\n/)[0]?.trim();
	if (!name) return null;
	const url = (await runGit(root, ['config', '--get', `remote.${name}.url`]).catch(() => '')).trim();
	return hostOf(url);
}

/**
 * 联网的一次操作：带着这个仓库的远程主机用的凭据去跑（credentials.js 决定带不带、怎么带）
 * @template T
 * @param {string} root
 * @param {(auth: import('./types.js').GitAuthEnv) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withRemoteCredentials(root, run) {
	const host = await remoteHost(root);
	return host ? withCredentials(root, host, run) : run({});
}

/**
 * 建仓库、记成 `remote`、把分支推上去。登录用的是这个主机现有的凭据（系统里的，或者我们存的）；
 * 令牌被平台拒了，就把它忘掉，下一次是重新登录而不是拿旧的再失败一遍。
 * @param {string} root
 * @param {{ host: 'github' | 'gitee', name: string, isPrivate: boolean, remote: string }} opts
 * @param {typeof apiFetch} [fetchImpl]
 * @returns {Promise<HostPublishResult>}
 */
export async function publishTo(root, opts, fetchImpl = apiFetch) {
	const host = HOSTS[opts.host];
	if (!host) return { ok: false, failure: 'other', error: 'Unknown host' };
	if (!isRemoteName(opts.remote)) return { ok: false, failure: 'other', error: `"${opts.remote}" is not a remote` };
	const who = await account(homedir(), host);
	if (!who) return { ok: false, failure: 'auth', error: `Not signed in to ${host}` };
	const created = host === GITEE ? await createGiteeRepo(fetchImpl, who.password, opts) : await createGithubRepo(fetchImpl, who.password, opts);
	if (!created.ok) {
		if (created.failure === 'auth') await signOut(homedir(), host);
		return created;
	}
	const { fullName, htmlUrl, cloneUrl } = created.repo;
	const added = await gitAddRemote(root, opts.remote, cloneUrl);
	if (!added.ok) return { ok: false, reason: added.reason, failure: 'other', error: added.error, url: htmlUrl, fullName };
	const pushed = await withCredentials(root, host, (auth) => gitPublish(root, opts.remote, auth));
	return { ...pushed, url: htmlUrl, fullName };
}

/**
 * 一个主机的登录：现在是写着谁的账号；过了有效期的等于没登录
 * @param {string} host
 * @returns {Promise<{ username: string } | null>}
 */
export async function signedInAs(host) {
	const who = await account(homedir(), host);
	if (who && who.expiresAt !== undefined && sessionExpired(who)) {
		await signOut(homedir(), host);
		return null;
	}
	return who ? { username: who.username } : null;
}

/**
 * 粘贴一个令牌登录。先拿它问一下平台是谁的，打错的字现在就露出来，而不是等到第一次推送
 * @param {string} host
 * @param {string} token
 * @param {typeof apiFetch} [fetchImpl]
 * @returns {Promise<{ ok: true, login: string } | { ok: false, failure: 'auth' | 'unsupported', error?: string }>}
 */
export async function signInWithToken(host, token, fetchImpl = apiFetch) {
	if (host !== GITHUB && host !== GITEE) return { ok: false, failure: 'unsupported', error: 'Unknown host' };
	const clean = token.trim();
	if (!clean) return { ok: false, failure: 'auth', error: 'No token was given' };
	const who = host === GITEE ? await giteeAccountOf(fetchImpl, clean) : await githubAccountOf(fetchImpl, clean);
	if (!who) return { ok: false, failure: 'auth', error: `${host} did not accept this token` };
	await signIn(homedir(), host, { username: who.login, password: clean });
	return { ok: true, login: who.login };
}

/**
 * 联网、登录这些通道。`getSettings` 给它插件设置（GitHub 的 client id 在那儿）
 * @param {() => Promise<Record<string, unknown>>} getSettings
 * @param {{ fetchImpl?: typeof apiFetch, sleep?: (ms: number) => Promise<void> }} [deps]
 * @returns {Record<string, (...args: any[]) => Promise<unknown>>}
 */
export function netChannels(getSettings, deps = {}) {
	const fetchImpl = deps.fetchImpl || apiFetch;
	const clientId = async () => githubClientId(await getSettings());
	// 凭据是按机器存的，不在哪个仓库里：哪儿跑 git 都一样
	const root = homedir();
	/** 一次设备码登录进行到哪了：轮询用的码留在宿主，可以取消 */
	let pending = null;

	/**
	 * @param {string} clientId
	 * @returns {Promise<SignInResult>}
	 */
	async function finishSignIn(clientId) {
		const p = pending;
		if (!p) return { ok: false, failure: 'other' };
		try {
			const got = await (deps.sleep
				? pollForToken(fetchImpl, p.code, p.abort.signal, clientId, deps.sleep)
				: pollForToken(fetchImpl, p.code, p.abort.signal, clientId));
			if ('failure' in got) return { ok: false, failure: got.failure, ...(got.error ? { error: got.error } : {}) };
			const whose = await githubAccountOf(fetchImpl, got.token);
			if (!whose) return { ok: false, failure: 'other', error: 'GitHub did not say whose token this is' };
			await signIn(homedir(), GITHUB, {
				username: whose.login,
				password: got.token,
				...(got.expiresIn ? { expiresAt: Date.now() + got.expiresIn * 1000 } : {})
			});
			return { ok: true, login: whose.login };
		} catch (e) {
			return { ok: false, failure: 'network', error: e instanceof Error ? e.message : String(e) };
		} finally {
			if (pending === p) pending = null;
		}
	}

	return {
		// ---- 联网（上游 NET_OPS 的四个，加静默检查）----
		'git:push': (workspace) => withRemoteCredentials(workspace, (auth) => gitPush(workspace, auth)),
		'git:publish': (workspace, remote) => withRemoteCredentials(workspace, (auth) => gitPublish(workspace, text(remote), auth)),
		'git:sync': (workspace, message) => withRemoteCredentials(workspace, (auth) => gitSync(workspace, text(message), auth)),
		'git:fetch': (workspace) => withRemoteCredentials(workspace, (auth) => gitFetch(workspace, auth)),
		// 没人等的检查：既不向作者要登录，也不让凭据管理器弹它自己的窗口；一条停住不动的连接到时间就放手
		'git:fetchQuiet': (workspace) =>
			withRemoteCredentials(workspace, (auth) => gitFetch(workspace, { ...auth, GCM_INTERACTIVE: 'never' }, QUIET_FETCH_STALL_MS)),
		// ---- 合并（同步遇到冲突之后）----
		'git:combine': (workspace, message) => combine.gitCombine(workspace, text(message)),
		'git:finishCombine': (workspace) => combine.gitFinishCombine(workspace),
		'git:cancelCombine': (workspace) => combine.gitCancelCombine(workspace),
		'git:keepSide': (workspace, path, side) => combine.gitKeepSide(workspace, text(path), side === 'theirs' ? 'theirs' : 'mine'),
		// ---- 发布到平台 ----
		'git:githubPublish': (workspace, opts) => publishTo(workspace, publishOpts(opts, 'github'), fetchImpl),
		'git:giteePublish': (workspace, opts) => publishTo(workspace, publishOpts(opts, 'gitee'), fetchImpl),
		// ---- 登录 ----
		'git:hostSignIn': (body) => signInWithToken(text(body?.host), text(body?.token), fetchImpl),
		'git:hostSignOut': async (body) => {
			const host = text(body?.host);
			if (host !== GITHUB && host !== GITEE) return false;
			await signOut(root, host);
			return true;
		},
		'git:hostAccount': async (body) => (await signedInAs(text(body?.host)))?.username ?? null,
		// 把我们存下的登录都忘掉（系统凭据管理器替我们存的那份，也请它忘掉）
		'git:forgetSignIns': async () => {
			for (const host of [GITHUB, GITEE]) await signOut(root, host);
			return true;
		},
		'github:available': async () => githubSignInAvailable(await clientId()),
		'github:account': async () => (await signedInAs(GITHUB))?.username ?? null,
		'github:startSignIn': async () => {
			const id = await clientId();
			if (!githubSignInAvailable(id)) {
				return { ok: false, failure: 'unavailable', error: '请先在面板中填写 GitHub OAuth Client ID' };
			}
			pending?.abort.abort();
			try {
				const code = await requestDeviceCode(fetchImpl, id);
				pending = { code, abort: new AbortController() };
				return { ok: true, userCode: code.userCode, verificationUri: code.verificationUri };
			} catch (e) {
				return { ok: false, failure: 'network', error: e instanceof Error ? e.message : String(e) };
			}
		},
		'github:finishSignIn': async () => finishSignIn(await clientId()),
		'github:cancelSignIn': () => {
			pending?.abort.abort();
			return true;
		},
		'github:signOut': async () => {
			await signOut(root, GITHUB);
			return true;
		}
	};
}
