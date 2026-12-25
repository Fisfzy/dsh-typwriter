// GitHub：建一个仓库用来发布项目，以及在浏览器里登录。都是上游 electron/src/git/remote/github.ts
// 和 auth/githubAuth.ts 的直译，流程里没有 Electron，测试可以给它一个自己的 fetch。
// 和上游的一处不同：OAuth App 的 client id 由调用方给。上游那个是它自己的 App——用它登录，令牌会记在
// 上游名下，这个插件不能用。

/**
 * 和 fetch 的 Response 用得到的那一部分同形
 * @typedef {(url: string, init: { method: string, headers: Record<string, string>, body?: string }) => Promise<{ ok: boolean, status: number, json(): Promise<unknown>, text(): Promise<string> }>} FetchLike
 */

/** @typedef {import('../types.js').HostFailure} HostFailure */
/** @typedef {import('../types.js').HostRepo} HostRepo */
/** @typedef {import('../types.js').HostCreateResult} HostCreateResult */
/** @typedef {import('../types.js').SignInResult} SignInResult */

/** 一次登录：令牌，和它是谁的
 * @typedef {object} GithubSession
 * @property {string} token
 * @property {string} login
 * @property {number} id
 * @property {string[]} scopes
 * @property {number} [expiresAt] 令牌什么时候失效，毫秒时间戳；不失效的没有这一项 */

/**
 * 设备码：作者在 github.com/login/device 输入的那一个
 * @typedef {object} DeviceCode
 * @property {string} deviceCode 轮询时用的，留在宿主
 * @property {string} userCode 作者输入的，'ABCD-1234'
 * @property {string} verificationUri
 * @property {number} interval 两次轮询隔几秒，GitHub 说的
 * @property {number} expiresAt 这个码什么时候失效，毫秒时间戳
 */

/** 和 VS Code 为 git 要的权限一样 */
export const GITHUB_SCOPES = ['repo', 'workflow', 'user:email', 'read:user'];

const FORM = { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * 有没有可以用的 App：一个像样的 client id
 * @param {string} clientId
 * @returns {boolean}
 */
export function githubSignInAvailable(clientId) {
	return /^[A-Za-z0-9._-]{8,64}$/.test(clientId);
}

/**
 * GitHub 只留字母、数字、'.'、'-' 和 '_'，其余的变成 '-'；这里照做，发布前显示的名字就是仓库得到的名字
 * @param {string} value
 * @returns {string}
 */
export function githubRepoName(value) {
	return value.trim().replace(/[^A-Za-z0-9_.-]+/g, '-');
}

/**
 * GitHub 自己的话，对 422 来说就是名字哪儿不对
 * @param {unknown} body
 * @returns {string | undefined}
 */
function messageOf(body) {
	if (!body || typeof body !== 'object') return undefined;
	const b = /** @type {{ message?: unknown; errors?: { message?: unknown }[] }} */ (body);
	const detail = Array.isArray(b.errors) ? b.errors.map((e) => (typeof e?.message === 'string' ? e.message : '')).filter(Boolean) : [];
	const head = typeof b.message === 'string' ? b.message : '';
	return [head, ...detail].filter(Boolean).join(': ') || undefined;
}

/**
 * 在 `token` 所属的账号下建 `name`。这个令牌是 git 为 github.com 用的凭据的密码那一半，所以
 * 经典令牌需要 `repo` 权限（公开仓库是 `public_repo`），细粒度令牌需要 Administration 权限。
 * @param {FetchLike} fetchImpl
 * @param {string} token
 * @param {{ name: string, isPrivate: boolean }} opts
 * @returns {Promise<HostCreateResult>}
 */
export async function createGithubRepo(fetchImpl, token, opts) {
	const name = githubRepoName(opts.name);
	if (!name) return { ok: false, failure: 'other', error: 'The repository needs a name.' };
	/** @type {{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }} */
	let res;
	try {
		res = await fetchImpl('https://api.github.com/user/repos', {
			method: 'POST',
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				'User-Agent': 'typwriter',
				'X-GitHub-Api-Version': '2022-11-28'
			},
			// 不说就是私有：这个标志漏掉的话 JSON 里就没有它，而 GitHub 的默认是公开
			body: JSON.stringify({ name, private: opts.isPrivate !== false })
		});
	} catch (e) {
		return { ok: false, failure: 'network', error: e instanceof Error ? e.message : String(e) };
	}
	const body = await res.json().catch(() => null);
	if (res.status === 201 && body && typeof body === 'object') {
		const b = /** @type {{ full_name?: unknown; html_url?: unknown; clone_url?: unknown }} */ (body);
		if (typeof b.full_name === 'string' && typeof b.html_url === 'string' && typeof b.clone_url === 'string')
			return { ok: true, repo: { fullName: b.full_name, htmlUrl: b.html_url, cloneUrl: b.clone_url } };
		return { ok: false, failure: 'other', error: 'GitHub created the repository but did not say where.' };
	}
	const error = messageOf(body);
	// 401 是 GitHub 不认的令牌；403 和 404 是它认、但可能不能建仓库的（限流也是 403，而且会这么说）
	if (res.status === 401) return { ok: false, failure: 'auth', error };
	if ((res.status === 403 && !/rate limit/i.test(error ?? '')) || res.status === 404) return { ok: false, failure: 'scope', error };
	if (res.status === 422 && /already exists/i.test(error ?? '')) return { ok: false, failure: 'exists', error };
	return { ok: false, failure: 'other', error: error ?? `GitHub answered ${res.status}` };
}

/**
 * 第一步：一个让作者去 github.com/login/device 输入的码
 * @param {FetchLike} fetchImpl
 * @param {string} clientId
 * @param {number} [now]
 * @returns {Promise<DeviceCode>}
 */
export async function requestDeviceCode(fetchImpl, clientId, now = Date.now()) {
	const res = await fetchImpl('https://github.com/login/device/code', {
		method: 'POST',
		headers: FORM,
		body: new URLSearchParams({ client_id: clientId, scope: GITHUB_SCOPES.join(' ') }).toString()
	});
	if (!res.ok) throw new Error(`Failed to get one-time code: ${await res.text()}`);
	const json = /** @type {{ device_code?: string; user_code?: string; verification_uri?: string; interval?: number; expires_in?: number; error_description?: string }} */ (
		await res.json()
	);
	if (!json.device_code || !json.user_code || !json.verification_uri) throw new Error(json.error_description ?? 'Failed to get one-time code');
	// 只认 GitHub 自己的页面：这个地址是在作者的浏览器里打开的
	if (!/^https:\/\/github\.com\//.test(json.verification_uri)) throw new Error('Unexpected verification address');
	return {
		deviceCode: json.device_code,
		userCode: json.user_code,
		verificationUri: json.verification_uri,
		interval: Math.max(1, json.interval ?? 5),
		expiresAt: now + Math.max(60, json.expires_in ?? 900) * 1000
	};
}

/**
 * 第二步：每隔 `interval` 秒问一次 GitHub 要令牌，直到作者输完了码、码过期、或者 `signal` 说停。
 * GitHub 的 slow_down 按它的文档把间隔加五秒（VS Code 自己的循环不理它、照样重试）
 * @param {FetchLike} fetchImpl
 * @param {DeviceCode} code
 * @param {AbortSignal} signal
 * @param {string} clientId
 * @param {(ms: number) => Promise<void>} [sleep]
 * @returns {Promise<{ token: string, expiresIn?: number } | { failure: 'cancelled' | 'expired' | 'denied' | 'other', error?: string }>}
 */
export async function pollForToken(fetchImpl, code, signal, clientId, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
	let interval = code.interval;
	while (Date.now() < code.expiresAt) {
		await sleep(interval * 1000);
		if (signal.aborted) return { failure: 'cancelled' };
		/** @type {{ access_token?: string; expires_in?: number; error?: string; error_description?: string; interval?: number }} */
		let json;
		try {
			const res = await fetchImpl('https://github.com/login/oauth/access_token', {
				method: 'POST',
				headers: FORM,
				body: new URLSearchParams({
					client_id: clientId,
					device_code: code.deviceCode,
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
				}).toString()
			});
			if (!res.ok) continue;
			json = /** @type {typeof json} */ (await res.json());
		} catch {
			continue; // 断了一下是再问一次的理由，不是放弃的理由
		}
		// 一个设了令牌过期的 App 会说什么时候；没有它的 client secret 令牌续不了，过期了就只是重新登录
		// 那个请求在路上时被取消：取消之后才到的令牌不算一次登录
		if (signal.aborted) return { failure: 'cancelled' };
		if (json.access_token) return { token: json.access_token, ...(json.expires_in ? { expiresIn: json.expires_in } : {}) };
		if (json.error === 'authorization_pending') continue;
		if (json.error === 'slow_down') {
			interval = json.interval ?? interval + 5;
			continue;
		}
		if (json.error === 'expired_token') return { failure: 'expired', ...(json.error_description ? { error: json.error_description } : {}) };
		if (json.error === 'access_denied') return { failure: 'denied', ...(json.error_description ? { error: json.error_description } : {}) };
		return { failure: 'other', error: json.error_description ?? json.error };
	}
	return { failure: 'expired' };
}

/**
 * 这个令牌是谁的：git 要的用户名，和窗口里点名的账号
 * @param {FetchLike} fetchImpl
 * @param {string} token
 * @returns {Promise<{ login: string, id: number } | null>}
 */
export async function githubAccountOf(fetchImpl, token) {
	const res = await fetchImpl('https://api.github.com/user', {
		method: 'GET',
		headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'typwriter', 'X-GitHub-Api-Version': '2022-11-28' }
	});
	if (!res.ok) return null;
	const user = /** @type {{ login?: unknown; id?: unknown }} */ (await res.json().catch(() => null));
	return typeof user?.login === 'string' && typeof user.id === 'number' ? { login: user.login, id: user.id } : null;
}

/**
 * 过了有效期的令牌（提前一分钟，别让它用到一半没电）等于没有登录
 * @param {GithubSession} session
 * @param {number} [now]
 * @returns {boolean}
 */
export function sessionExpired(session, now = Date.now()) {
	return session.expiresAt !== undefined && now >= session.expiresAt - 60_000;
}
