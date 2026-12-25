// Gitee：和 github.js 同一件事——建一个仓库用来发布项目，看一个令牌是谁的。走 Gitee 开放平台 v5，
// 凭私人令牌。没有浏览器登录那一步：Gitee 的 OAuth 换令牌时要带 client secret，那个东西不该放进
// 一个开源插件里。流程里没有任何宿主专有的东西，测试可以给它一个自己的 fetch。

/**
 * 和 fetch 的 Response 用得到的那一部分同形
 * @typedef {(url: string, init: { method: string, headers: Record<string, string>, body?: string }) => Promise<{ ok: boolean, status: number, json(): Promise<unknown>, text(): Promise<string> }>} FetchLike
 */

/** @typedef {import('../types.js').HostFailure} HostFailure */
/** @typedef {import('../types.js').HostCreateResult} HostCreateResult */

const API = 'https://gitee.com/api/v5';

/**
 * 仓库名只留字母、数字、'.'、'-' 和 '_'，和 GitHub 一样；中文名在这里变成一连串的 '-'，
 * 所以对话框里显示的就是仓库会得到的名字
 * @param {string} value
 * @returns {string}
 */
export function giteeRepoName(value) {
	return value.trim().replace(/[^A-Za-z0-9_.-]+/g, '-');
}

/**
 * 这个令牌是谁的；Gitee 不认它是 null
 * @param {FetchLike} fetchImpl
 * @param {string} token
 * @returns {Promise<{ login: string, id: number } | null>}
 */
export async function giteeAccountOf(fetchImpl, token) {
	const res = await fetchImpl(`${API}/user?${new URLSearchParams({ access_token: token })}`, {
		method: 'GET',
		headers: { Accept: 'application/json', 'User-Agent': 'typwriter' }
	});
	if (!res.ok) return null;
	const user = /** @type {{ login?: unknown; id?: unknown }} */ (await res.json().catch(() => null));
	return typeof user?.login === 'string' && typeof user.id === 'number' ? { login: user.login, id: user.id } : null;
}

/**
 * 在 `token` 所属的账号下建 `name`。令牌要有 `projects` 权限（私人令牌的默认勾选里就有）。
 * @param {FetchLike} fetchImpl
 * @param {string} token
 * @param {{ name: string, isPrivate: boolean }} opts
 * @returns {Promise<HostCreateResult>}
 */
export async function createGiteeRepo(fetchImpl, token, opts) {
	const name = giteeRepoName(opts.name);
	if (!name) return { ok: false, failure: 'other', error: 'The repository needs a name.' };
	/** @type {{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }} */
	let res;
	try {
		res = await fetchImpl(`${API}/user/repos`, {
			method: 'POST',
			headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'typwriter' },
			// 令牌放请求体里，不进地址：地址会进各处的日志。不说就是私有。
			body: new URLSearchParams({ access_token: token, name, private: opts.isPrivate !== false ? 'true' : 'false' }).toString()
		});
	} catch (e) {
		return { ok: false, failure: 'network', error: e instanceof Error ? e.message : String(e) };
	}
	const body = await res.json().catch(() => null);
	if (res.status === 201 && body && typeof body === 'object') {
		const b = /** @type {{ full_name?: unknown; html_url?: unknown }} */ (body);
		if (typeof b.full_name === 'string' && typeof b.html_url === 'string') {
			return {
				ok: true,
				repo: { fullName: b.full_name, htmlUrl: b.html_url, cloneUrl: `https://gitee.com/${b.full_name}.git` }
			};
		}
		return { ok: false, failure: 'other', error: 'Gitee created the repository but did not say where.' };
	}
	const b = body && typeof body === 'object' ? /** @type {{ message?: unknown }} */ (body) : {};
	const error = typeof b.message === 'string' ? b.message : undefined;
	// 401 是 Gitee 不认的令牌；403 是它认、但没有建仓库的权限
	if (res.status === 401) return { ok: false, failure: 'auth', error };
	if (res.status === 403) return { ok: false, failure: 'scope', error };
	// 同名的仓库已经有了：Gitee 的 400，话不一定用哪种语言说
	if (res.status === 400 && /exist|已存在|存在/i.test(error ?? '')) return { ok: false, failure: 'exists', error };
	return { ok: false, failure: 'other', error: error ?? `Gitee answered ${res.status}` };
}
