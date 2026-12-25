// 「源代码管理」面板的远程那一半：发布分支、上传、同步，以及三者都要的凭据。
// 上游 electron/src/git/remote/gitRemote.ts 的直译。联网的 git 和本地的两点不同：
//   - 不设「多久没说话」的超时（上传要等网络；只在没人等的自动检查里按 `stall` 停）
//   - GIT_TERMINAL_PROMPT=0：没有终端可以提问，否则 git 会永远等一个没人看得见的问题
import { spawn } from 'node:child_process';
import { gitEnv, runGit } from './run.js';
import { errMsg, isMissingGit, resolveRepoRoot, retryLocked, upstreamExists } from './service.js';
import { parseStatus } from './statusParse.js';

/** @typedef {import('./types.js').GitReason} GitReason */
/** @typedef {import('./types.js').PushFailure} PushFailure */
/** @typedef {import('./types.js').GitPushResult} GitPushResult */
/** @typedef {import('./types.js').GitRemote} GitRemote */
/** @typedef {import('./types.js').GitRemotesResult} GitRemotesResult */
/** @typedef {import('./types.js').SyncFailure} SyncFailure */
/** @typedef {import('./types.js').GitSyncResult} GitSyncResult */
/** @typedef {import('./types.js').GitCredential} GitCredential */
/** @typedef {import('./types.js').GitCredentialResult} GitCredentialResult */
/** @typedef {import('./types.js').GitAuthEnv} GitAuthEnv */
/** @typedef {import('./types.js').GitOpResult} GitOpResult */
/** @typedef {import('./types.js').StatusRead} StatusRead */
/** @typedef {import('./repoPaths.js').RepoPaths} RepoPaths */

// -- remotes --------------------------------------------------------------------

// 按这个顺序查：一个 403 既说 'unable to access' 又说某句权限的话，它是权限问题而不是网络问题。
// 'forbidden' 是登录成功了的账号可能不能在这里写——别人的仓库，仓库主人可以加他——和 'auth'
// （主机不认的密码或令牌）分开。
const FORBIDDEN_RE = /permission to \S+ denied|returned error: 403/i;
// GH009 和 GH013 是 GitHub 的推送保护；GH006 和 GH013 的其余部分是分支规则
const SECRET_RE = /GH009|push cannot contain secrets|secret scanning/i;
const PROTECTED_RE = /GH006|GH013|protected branch|repository rule violations/i;
const AUTH_RE =
	/authentication failed|could not read (username|password)|invalid username or password|permission denied|permission to .* denied|terminal prompts disabled|returned error: 40[13]|access denied|no such identity|host key verification failed/i;
const REJECTED_RE = /non-fast-forward|fetch first|updates were rejected|\[rejected\]|behind its remote/i;
const NETWORK_RE =
	/could not resolve host|connection (timed out|refused|reset)|network is unreachable|failed to connect|operation timed out|unable to access|proxy/i;

/**
 * 给测试用：这是「一句值得读的话」和「一句把人支去搜索引擎的话」之间的全部区别
 * @param {string} message
 * @returns {PushFailure}
 */
export function classifyPushError(message) {
	// GitHub 的规则拒绝排在最前：它们带着有效的登录一起到，用自己的话说
	if (SECRET_RE.test(message)) return 'secret';
	if (PROTECTED_RE.test(message)) return 'protected';
	if (FORBIDDEN_RE.test(message)) return 'forbidden';
	if (AUTH_RE.test(message)) return 'auth';
	if (REJECTED_RE.test(message)) return 'rejected';
	if (NETWORK_RE.test(message)) return 'network';
	return 'other';
}

/**
 * 整个环境，不只是加上的那几个。只有 GIT_TERMINAL_PROMPT 的环境没有 HOME，git 就读不到 ~/.gitconfig：
 * 配在那里的凭据 helper、`insteadOf` 或身份，对一次上传来说悄悄地不存在了。
 * @param {GitAuthEnv} [auth]
 * @returns {Record<string, string>}
 */
export function netEnv(auth = {}) {
	return { GIT_TERMINAL_PROMPT: '0', ...auth };
}

// 没有系统凭据管理器时挂在命令上的内联 helper（gitcredentials(7) 的写法）：把宿主写好的凭据文件
// 原样交出去，只在 git 来 `get` 的时候。排在配置里的 helper 之后，所以系统有的话先轮到系统的。
const HELPER_FROM_FILE = `!f() { test "$1" = get && cat "$TYPWRITER_GIT_CREDENTIAL"; }; f`;

/**
 * 一个联网的 git（上游的 netGit）：在 `cwd` 跑，带着 `auth`；`stall` 只给没人等的自动检查用——
 * 多少毫秒没说话就停。
 * @param {string} cwd
 * @param {GitAuthEnv} [auth]
 * @param {number} [stall]
 * @returns {{ raw: (args: string[]) => Promise<string>, status: (args?: string[]) => Promise<StatusRead> }}
 */
export function netGit(cwd, auth = {}, stall = 0) {
	const opts = { block: stall, env: netEnv(auth) };
	const helper = auth.TYPWRITER_GIT_CREDENTIAL ? ['-c', `credential.helper=${HELPER_FROM_FILE}`] : [];
	return {
		/** @param {string[]} args */
		raw: (args) => runGit(cwd, [...helper, ...args], opts),
		/** @param {string[]} [args] */
		status: async (args = []) => parseStatus(await runGit(cwd, [...helper, 'status', '--porcelain', '-b', '-u', '--null', ...args], opts))
	};
}

/**
 * 远程的名字会进到引用和配置键里；git 自己的规则更松，这些才是值得敲的。给测试用。
 * @param {string} name
 * @returns {boolean}
 */
export function isRemoteName(name) {
	return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.endsWith('.lock') && !name.includes('..');
}

/**
 * 地址是一个位置参数，以 '-' 开头的会被当成选项；`ext::` 和 `fd::` 这两种传输方式会执行命令而不是
 * 取东西。给测试用。
 * @param {string} url
 * @returns {boolean}
 */
export function isRemoteUrl(url) {
	const u = url.trim();
	return !!u && !u.startsWith('-') && !/\s/.test(u) && !/^(ext|fd)::/i.test(u);
}

/**
 * 这个分支跟踪的远程和它上面的分支，从配置里读：拆 'origin/feature/x' 分不出叫 'a/b' 的远程和叫 'b/x' 的分支
 * @param {ReturnType<typeof netGit>} g
 * @param {string} branch
 * @returns {Promise<{ remote: string, ref: string } | null>}
 */
export async function upstreamOf(g, branch) {
	// 没有的键退出码 1、stderr 一个字没有，读出来是 ''
	const remote = (await g.raw(['config', '--get', `branch.${branch}.remote`])).trim();
	const merge = (await g.raw(['config', '--get', `branch.${branch}.merge`])).trim();
	if (!remote || !merge) return null;
	return { remote, ref: merge.replace(/^refs\/heads\//, '') };
}

/**
 * 一个不带登录部分的 http(s) 地址——令牌可以藏在那儿（https://<token>@github.com）
 * @param {string} url
 * @returns {string}
 */
export function withoutSignIn(url) {
	return url.replace(/^(https?:\/\/)[^/]*@/i, '$1');
}

/**
 * 这个仓库知道的远程，用来选分支发布到哪儿。窗口拿到的是去掉了登录部分的地址：它要显示它们。
 * @param {string} workspaceRoot
 * @returns {Promise<GitRemotesResult>}
 */
export async function gitRemotes(workspaceRoot) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		// `git remote -v`：名字、制表符、地址、(fetch) 或 (push)
		const refs = new Map();
		for (const line of (await runGit(rr.repo.root, ['remote', '-v'])).split(/\r?\n/)) {
			const m = /^(\S+)\s+(.*?)\s+\((fetch|push)\)$/.exec(line);
			if (!m) continue;
			const entry = refs.get(m[1]) ?? { name: m[1], refs: {} };
			entry.refs[m[3]] = m[2];
			refs.set(m[1], entry);
		}
		return {
			ok: true,
			remotes: [...refs.values()].map((r) => ({ name: r.name, url: withoutSignIn(r.refs.push || r.refs.fetch || '') })),
			atTopLevel: rr.repo.prefix === ''
		};
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 在 `name` 下记一个远程；分支发布到它之前什么都不发
 * @param {string} workspaceRoot
 * @param {string} name
 * @param {string} url
 * @returns {Promise<GitOpResult>}
 */
export async function gitAddRemote(workspaceRoot, name, url) {
	if (!isRemoteName(name)) return { ok: false, error: `"${name}" cannot be the name of a remote` };
	if (!isRemoteUrl(url)) return { ok: false, error: 'That is not the address of a repository' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		await runGit(rr.repo.root, ['remote', 'add', name, url.trim()]);
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 忘掉一个远程（解除关联）。本地的历史一个版本都不少；只是这个分支不再有地方可同步
 * @param {string} workspaceRoot
 * @param {string} name
 * @returns {Promise<GitOpResult>}
 */
export async function gitRemoveRemote(workspaceRoot, name) {
	if (!isRemoteName(name)) return { ok: false, error: `"${name}" cannot be the name of a remote` };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		// 这个名字没有时退出码 1、stderr 有话，会 reject：照实报告
		await runGit(rr.repo.root, ['remote', 'remove', name]);
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

// -- upload ---------------------------------------------------------------------

/**
 * 把这个分支的版本发往它已经跟踪的上游。
 *
 * 只推送：从不 fetch、merge 或 rebase，所以改不了任何人的文件。一个往前走了的远程会被报告，不去动它；
 * 收进它的版本是 gitSync 的事。
 * @param {string} workspaceRoot
 * @param {GitAuthEnv} [auth]
 * @returns {Promise<GitPushResult>}
 */
export async function gitPush(workspaceRoot, auth = {}) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	/** @type {string | undefined} */
	let remote;
	try {
		const g = netGit(rr.repo.root, auth);
		const status = await g.status();
		// 一个什么都不跟踪的分支没处可去；给它一个地方是 gitPublish
		if (!status.tracking || !status.current) return { ok: false, failure: 'no-upstream' };
		const up = await upstreamOf(g, status.current);
		if (!up) return { ok: false, failure: 'no-upstream' };
		remote = up.remote;
		// 明写的 refspec：上游分支叫别的名字时，光 `git push` 会拒绝
		await pushBranch(g, up.remote, status.current, up.ref);
		return { ok: true, remote };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		const msg = errMsg(e);
		return { ok: false, failure: classifyPushError(msg), error: msg, remote };
	}
}

/**
 * 第一次把分支发到 `remote`，并让它成为这个分支的上游（push -u），在那边用同一个名字。
 * VS Code 的 Publish Branch：之后上传和同步都有处可去。
 * @param {string} workspaceRoot
 * @param {string} remote
 * @param {GitAuthEnv} [auth]
 * @returns {Promise<GitPushResult>}
 */
export async function gitPublish(workspaceRoot, remote, auth = {}) {
	if (!isRemoteName(remote)) return { ok: false, failure: 'other', error: `"${remote}" is not a remote` };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		const g = netGit(rr.repo.root, auth);
		const status = await g.status();
		if (!status.current || status.detached) return { ok: false, failure: 'other', error: 'There is no branch to publish.', remote };
		await pushBranch(g, remote, status.current, status.current, ['--set-upstream']);
		return { ok: true, remote };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		const msg = errMsg(e);
		return { ok: false, failure: classifyPushError(msg), error: msg, remote };
	}
}

// -- sync -----------------------------------------------------------------------

export const OVERWRITE_RE = /would be overwritten by (merge|checkout)/i;

/**
 * git 在 "...would be overwritten by merge:" 底下列出的文件，一行一个、带缩进。给测试用。
 * @param {string} message
 * @returns {string[]}
 */
export function parseBlockingFiles(message) {
	/** @type {string[]} */
	const out = [];
	let listing = false;
	for (const line of message.split('\n')) {
		if (OVERWRITE_RE.test(line)) {
			listing = true;
			continue;
		}
		if (!listing) continue;
		// 列表是制表符缩进的；第一行不缩进的（"Please commit your changes..."）结束它
		if (/^\s+\S/.test(line)) out.push(line.trim());
		else if (line.trim()) listing = false;
	}
	return out;
}

/**
 * 相对上游的 [领先, 落后]，从本地的引用读
 * @param {ReturnType<typeof netGit>} g
 * @returns {Promise<[number, number]>}
 */
export async function aheadBehind(g) {
	const [a, b] = (await g.raw(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).trim().split(/\s+/);
	return [Number(a) || 0, Number(b) || 0];
}

/**
 * @param {ReturnType<typeof netGit>} g
 * @returns {Promise<boolean>}
 */
export async function mergeInProgress(g) {
	return (await g.raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).trim() !== '';
}

/**
 * 一条 git 命令打印的东西，不管它成没成：对一次合并来说，它留下的状态才是答案，它的话只是解释
 * @param {Promise<string>} run
 * @returns {Promise<string>}
 */
export async function outputOf(run) {
	try {
		return await run;
	} catch (e) {
		return errMsg(e);
	}
}

/**
 * `-m` 加上合并的消息，或者什么都不要、用 git 自己的：IPC 过来的东西要检查
 * @param {unknown} message
 * @returns {string[]}
 */
export function mergeMessage(message) {
	const text = typeof message === 'string' ? message.trim() : '';
	return text ? ['-m', text] : [];
}

/** @typedef {{ ok: true } | { ok: false, failure: SyncFailure, error?: string, files?: string[] }} TakeIn */

/**
 * 一次和 `upstream` 的合并之前必须先存成版本的没提交工作：在一个双方都改了的文件里，因为
 * `merge --abort` 不总能把它重建出来、而把这次尝试完全撤销是承诺；或者在任何地方暂存了的，
 * git 不会在它上面合并。别的文件里的工作保持不提交，一个为了留在这台电脑上而没勾的文件需要
 * 正是这样：合并不碰它，一次中止（reset --merge）也留着它。仓库相对。
 * @param {ReturnType<typeof netGit>} g
 * @param {string} upstream
 * @returns {Promise<string[]>}
 */
export async function mergeBlockers(g, upstream) {
	const status = (await g.status(['--untracked-files=no'])).files;
	const theirs = new Set((await g.raw(['diff', '--name-only', '--no-renames', '-z', `HEAD...${upstream}`])).split('\0'));
	return status.filter((f) => theirs.has(f.path) || (f.index !== ' ' && f.index !== '?')).map((f) => f.path);
}

/**
 * 把上游的提交收进这个分支，或者让一切保持原样。合并提交用 `message`，没有就用 git 自己的
 * （"Merge remote-tracking branch 'origin/main'"）
 * @param {ReturnType<typeof netGit>} g
 * @param {boolean} diverged
 * @param {string} message
 * @returns {Promise<TakeIn>}
 */
async function takeIn(g, diverged, message) {
	if (!diverged) {
		// 这里没有远程缺的东西：向前挪到它那儿。git 在一个它要改的文件里有没保存的工作时拒绝，什么都不碰。
		const msg = await outputOf(retryLocked(() => g.raw(['merge', '--ff-only', '@{u}'])));
		if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg), error: msg };
		const [, behind] = await aheadBehind(g);
		return behind === 0 ? { ok: true } : { ok: false, failure: 'other', error: msg || 'git did not move to the new versions' };
	}

	// 双方都有对方没有的版本，所以用一次合并把它们接起来
	const inTheWay = await mergeBlockers(g, '@{u}');
	if (inTheWay.length) return { ok: false, failure: 'dirty', files: inTheWay };

	// 冲突是退出码 1、报告印在 stdout 上，启动器把它当成功返回
	const msg = await outputOf(retryLocked(() => g.raw(['merge', '--no-edit', ...mergeMessage(message), '@{u}'])));
	if (await mergeInProgress(g)) {
		const conflicted = (await g.status()).conflicted;
		await retryLocked(() => g.raw(['merge', '--abort']));
		return conflicted.length
			? { ok: false, failure: 'conflict', files: conflicted, error: msg }
			: { ok: false, failure: 'other', error: msg };
	}
	if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg), error: msg };
	const [, behind] = await aheadBehind(g);
	return behind === 0 ? { ok: true } : { ok: false, failure: 'other', error: msg || 'git did not join the two histories' };
}

/**
 * 把 `branch` 发到 `remote`，作为 `target`。两个引用都写全名：别处一个同短名的标签或分支会让
 * git 把上传当成有歧义而拒绝。
 * @param {ReturnType<typeof netGit>} g
 * @param {string} remote
 * @param {string} branch
 * @param {string} target
 * @param {string[]} [opts]
 * @returns {Promise<void>}
 */
async function pushBranch(g, remote, branch, target, opts = []) {
	await g.raw(['push', ...opts, '--', remote, `refs/heads/${branch}:refs/heads/${target}`]);
}

/**
 * 让这个分支和它的上游齐平：fetch，收进远程有的，再发过去它没有的。VS Code 的 Sync，只有一处
 * 对不用 git 的人要紧的不同：它从不把项目留在合并做到一半。双方改了同一处时合并会撤销、冲突的
 * 文件被点名；没保存的工作挡在路上时什么都不试。`message` 是合并提交的；没有就用 git 自己的，
 * 编辑器里也是这样。
 * @param {string} workspaceRoot
 * @param {string} [message]
 * @param {GitAuthEnv} [auth]
 * @returns {Promise<GitSyncResult>}
 */
export async function gitSync(workspaceRoot, message = '', auth = {}) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const g = netGit(repo.root, auth);
	/** @type {string | undefined} */
	let remote;
	/** @type {'fetch' | 'merge' | 'push'} */
	let stage = 'fetch';
	try {
		const status = await g.status();
		if (!status.current || status.detached || !status.tracking) return { ok: false, failure: 'no-upstream' };
		const up = await upstreamOf(g, status.current);
		if (!up) return { ok: false, failure: 'no-upstream' };
		remote = up.remote;

		// --prune，和 gitFetch.ts 一样：那边删掉的上游必须读成没了，而不是再被发布一次
		await g.raw(['fetch', '--prune', '--', up.remote]);
		// 分支在远程被删了（合并过的 PR 的分支），这次 fetch 把它清掉了：没有可同步的对象，
		// 面板刷新之后会提供「发布」
		if (!(await upstreamExists(repo.root))) return { ok: false, failure: 'no-upstream', remote };

		stage = 'merge';
		const [ahead, behind] = await aheadBehind(g);
		if (behind > 0) {
			const took = await takeIn(g, ahead > 0, message);
			// 挡在路上的文件给绝对路径，和切分支、合并给的一样：面板会先把这几行存成版本（scmSaveFirst.ts）
			if (!took.ok) return { ...took, ...(took.failure === 'dirty' && { files: took.files?.map((f) => repo.fromGit(f)) }), remote };
		}

		stage = 'push';
		const [toSend] = await aheadBehind(g);
		// 没有可发的就不推，在一个作者没有写权限的克隆里也是这样
		if (toSend > 0) await pushBranch(g, up.remote, status.current, up.ref);
		return { ok: true, remote, pulled: behind, pushed: toSend };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		const msg = errMsg(e);
		// 在上面那次 abort 之前就抛了的合并是 git 的失败，不是网络的
		return { ok: false, failure: stage === 'merge' ? 'other' : classifyPushError(msg), error: msg, remote };
	}
}

// -- credentials ----------------------------------------------------------------

/**
 * `git credential fill|approve|reject`：协议是 key=value 行，写进 stdin、从 stdout 读出来
 * @param {string} cwd
 * @param {'fill' | 'approve' | 'reject'} action
 * @param {GitCredential} input
 * @param {GitAuthEnv} auth
 * @returns {Promise<string>}
 */
function credentialCall(cwd, action, input, auth) {
	const body =
		Object.entries(input)
			.map(([k, v]) => `${k}=${v}`)
			.join('\n') + '\n\n';
	return new Promise((resolve, reject) => {
		const child = spawn('git', ['credential', action], { cwd, env: gitEnv(netEnv(auth)), windowsHide: true });
		let out = '';
		let err = '';
		child.stdout.on('data', (b) => (out += b.toString('utf8')));
		child.stderr.on('data', (b) => (err += b.toString('utf8')));
		child.on('error', reject);
		child.on('close', (code) =>
			code === 0 ? resolve(out) : reject(new Error(err.trim() || `git credential ${action} exited with ${code}`))
		);
		child.stdin.end(body);
	});
}

/**
 * 凭据协议能带的一个值：一行，没有 NUL
 * @param {GitCredential} c
 * @returns {boolean}
 */
function credentialSafe(c) {
	return Object.entries(c).every(([k, v]) => /^[a-z_]+$/i.test(k) && !/[\n\r\0]/.test(v));
}

/**
 * 给测试用：key=value 行，git 打印一个凭据的格式
 * @param {string} raw
 * @returns {GitCredential}
 */
export function parseCredential(raw) {
	/** @type {GitCredential} */
	const out = {};
	for (const line of raw.split('\n')) {
		const at = line.indexOf('=');
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1).replace(/\r$/, '');
	}
	return out;
}

/**
 * git 为 `https://<host>` 会用的那个凭据，照一次 push 问的方式来问：作者配好的任何 helper
 * （钥匙串、Git Credential Manager、`gh auth setup-git`），这些都没有才轮到我们自己存的。
 * 一个作者已经在用来推送的令牌，不用再问第二遍就能找到。
 * @param {string} workspaceRoot
 * @param {string} host
 * @param {GitAuthEnv} [auth]
 * @returns {Promise<GitCredentialResult>}
 */
export async function gitCredentialFill(workspaceRoot, host, auth = {}) {
	const query = { protocol: 'https', host };
	if (!credentialSafe(query)) return { ok: false, error: 'Invalid host' };
	try {
		const credential = parseCredential(await credentialCall(workspaceRoot, 'fill', query, auth));
		if (!credential.password) return { ok: false, error: 'No password was given' };
		return { ok: true, credential };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 告诉 helper 们一个凭据成了（它们存起来）或者没成（它们忘掉它）。没有配 helper 时两者都是空操作，
 * git 自己也是这样。
 * @param {string} workspaceRoot
 * @param {GitCredential} credential
 * @param {boolean} worked
 * @returns {Promise<GitOpResult>}
 */
export async function gitCredentialVerdict(workspaceRoot, credential, worked) {
	if (!credentialSafe(credential)) return { ok: false, error: 'Invalid credential' };
	try {
		await credentialCall(workspaceRoot, worked ? 'approve' : 'reject', credential, {});
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}
