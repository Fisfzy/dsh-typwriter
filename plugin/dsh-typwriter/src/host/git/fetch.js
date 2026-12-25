// 检查有没有新版本：fetch 这个分支同步用的远程，报告落后多少，什么都不收进来。给一位想知道别人
// 上传过没有、再决定要不要同步的合著者；「刷新」仍然离线。VS Code 的 Fetch，不带 fetch-all 和远程
// 选择器，并把那边删掉的清掉。
// 上游 electron/src/git/remote/gitFetch.ts 的直译。
import { errMsg, isMissingGit, resolveRepoRoot, upstreamExists } from './service.js';
import { aheadBehind, classifyPushError, netGit, upstreamOf } from './remote.js';

/** @typedef {import('./types.js').GitReason} GitReason */
/** @typedef {import('./types.js').PushFailure} PushFailure */
/** @typedef {import('./types.js').GitAuthEnv} GitAuthEnv */
/** @typedef {import('./types.js').GitFetchResult} GitFetchResult */

/**
 * `stall` 只给自动检查用，它不向任何人要登录：git 多少毫秒没说话就停。一个停住不动的连接曾让它
 * 永远挂着，而一次 Sync 要先等它结束。0（不停）给作者自己要的检查，那可能正等着他。
 * @param {string} workspaceRoot
 * @param {GitAuthEnv} [auth]
 * @param {number} [stall]
 * @returns {Promise<GitFetchResult>}
 */
export async function gitFetch(workspaceRoot, auth = {}, stall = 0) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const g = netGit(rr.repo.root, auth, stall);
	/** @type {string | undefined} */
	let remote;
	try {
		const status = await g.status();
		if (!status.current || status.detached || !status.tracking) return { ok: false, failure: 'no-upstream' };
		const up = await upstreamOf(g, status.current);
		if (!up) return { ok: false, failure: 'no-upstream' };
		remote = up.remote;
		// --prune：那边删掉的分支这边也丢掉，不然它永远看着活着，一次 Sync 会再把它发布一遍。
		// --progress：没有终端时 git 到做完为止什么都不报，一次漫长的下载看着像卡住了。
		await g.raw(['fetch', ...(stall > 0 ? ['--progress'] : []), '--prune', '--', up.remote]);
		// 分支在那边被删了（这次 fetch 也清掉了）：没有可比的对象
		if (!(await upstreamExists(rr.repo.root))) return { ok: false, failure: 'no-upstream', remote };
		const [ahead, behind] = await aheadBehind(g);
		return { ok: true, remote, ahead, behind };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		const msg = errMsg(e);
		return { ok: false, failure: classifyPushError(msg), error: msg, remote };
	}
}
