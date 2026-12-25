// 在应用里而不是在终端里把两条线的工作合起来。Sync 在双方改了同一处的那一刻就把合并退回去，
// 项目绝不会背着作者留在合并做到一半的状态；这是作者可以改选的那一步：开始这次合并，把每一处
// 这样的地方在文件里标出来，等每一处都选好了再收尾，或者取消。
// 上游 electron/src/git/history/gitCombine.ts 的直译。
import { literal, runGit } from './run.js';
import {
	errMsg,
	gitDirsOf,
	isMissingGit,
	isUnmerged,
	operationIn,
	resolveRepoRoot,
	retryLocked,
	stillMarked,
	wholeFileChoice
} from './service.js';
import { runInChunks } from './commandLine.js';
import { isOutside } from './repoPaths.js';
import { statusOf } from './statusParse.js';
import { commitOrFail } from './history.js';
import { OVERWRITE_RE, aheadBehind, mergeBlockers, mergeInProgress, mergeMessage, outputOf, parseBlockingFiles } from './remote.js';

/** @typedef {import('./types.js').GitCombineResult} GitCombineResult */
/** @typedef {import('./types.js').GitOpResult} GitOpResult */
/** @typedef {import('./repoPaths.js').RepoPaths} RepoPaths */

/** 有足够耐心（不设超时）：合并要跑钩子和过滤器，可能等一个签名提示 */
const PATIENT = { block: 0 };

/**
 * @param {RepoPaths} repo
 * @param {string[]} paths
 * @returns {string[]}
 */
function absolute(repo, paths) {
	return paths.map((p) => repo.fromGit(p));
}

/**
 * 把上游合并进这个分支，把 git 自己接不上的地方留在文件里标出来。它合的是 Sync 刚才 fetch 到的东西：
 * 这是对 Sync 冲突的回答，从不自己再 fetch。不会在合并会碰到的没保存的工作上进行（mergeBlockers），
 * 所以「中止合并」总能把一切放回去。`message` 是合并提交的，和 Sync 里一样；没有就用 git 自己的。
 * @param {string} workspaceRoot
 * @param {string} [message]
 * @returns {Promise<GitCombineResult>}
 */
export async function gitCombine(workspaceRoot, message = '') {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const cwd = repo.root;
	const g = netGitShaped(cwd);
	try {
		if (operationIn((await gitDirsOf(cwd)).gitDir)) return { ok: false, failure: 'busy' };
		const status = await g.status(['--untracked-files=no']);
		if (!status.current || status.detached || !status.tracking) return { ok: false, failure: 'no-upstream' };
		const dirty = await mergeBlockers(g, status.tracking);
		if (dirty.length) return { ok: false, failure: 'dirty', files: absolute(repo, dirty) };

		// 用上游自己的名字而不是 @{u}：git 把给它的名字写进每一个标出来的地方，
		// "对方版本 · @{u}" 对要选的人来说什么都没说。
		// 冲突是退出码 1、报告印在 stdout 上，启动器把它当成功返回。
		const tracking = status.tracking;
		const msg = await outputOf(retryLocked(() => g.raw(['merge', '--no-edit', ...mergeMessage(message), tracking])));
		if (await mergeInProgress(g)) return { ok: true, with: status.tracking, conflicts: absolute(repo, (await g.status()).conflicted) };
		if (OVERWRITE_RE.test(msg)) return { ok: false, failure: 'dirty', files: absolute(repo, parseBlockingFiles(msg)) };
		const [, behind] = await aheadBehind(g);
		return behind === 0
			? { ok: true, with: status.tracking, conflicts: [] }
			: { ok: false, error: msg || 'git did not join the two histories' };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 把合并存成一个版本：把双方都改过的每个文件标成已定，用 git 准备好的消息提交。
 * 这些文件里还有一个留着没选的地方时拒绝——一个满是 <<<<<<< 行的文件就是这样不会被当成
 * 合好的文本存下来。
 * @param {string} workspaceRoot
 * @returns {Promise<GitCombineResult>}
 */
export async function gitFinishCombine(workspaceRoot) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const cwd = repo.root;
	const g = netGitShaped(cwd);
	try {
		if (!(await mergeInProgress(g))) return { ok: false, failure: 'not-combining' };
		const conflicted = (await statusOf(cwd, [], PATIENT)).files.filter((f) => isUnmerged(f.index, f.working_dir));
		const unmerged = conflicted.map((f) => f.path);
		/** @type {string[]} */
		const marked = [];
		for (const f of conflicted) {
			const abs = repo.fromGit(f.path);
			// 一个还标着的地方，或者一个还没人选边的整个文件
			if ((await wholeFileChoice(f.index, f.working_dir, abs)) || (await stillMarked(cwd, f.path, abs))) marked.push(abs);
		}
		if (marked.length) return { ok: false, failure: 'markers', files: marked };
		// -A：一边删掉的文件，它的不在场和它在场一样算定了
		await runInChunks(literal(unmerged), (chunk) => retryLocked(() => runGit(cwd, ['add', '-A', '--', ...chunk], PATIENT)));
		// strip：git 的 "# Conflicts:" 清单是给编辑器看的注释，光 --no-edit 会把它留在消息里
		await commitOrFail(cwd, ['--no-edit', '--cleanup=strip']);
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 把一切放回合并开始之前的样子。没有可取消的不算失败
 * @param {string} workspaceRoot
 * @returns {Promise<GitOpResult>}
 */
export async function gitCancelCombine(workspaceRoot) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const g = netGitShaped(rr.repo.root);
	try {
		if (await mergeInProgress(g)) await retryLocked(() => g.raw(['merge', '--abort']));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 双方都改了的一个文件，取某一边的整个文件：「全保留我的」或「全用对方的」，从文件那一行点。
 * 一张图或一个 PDF 没有可以点的地方；一边删了文件时根本没有文本；保留那一边也就是保留删除。
 * 文件留在合并里、等着，「完成合并」把它和其余的一起记下来。
 * @param {string} workspaceRoot
 * @param {string} path
 * @param {'mine' | 'theirs'} side
 * @returns {Promise<GitOpResult>}
 */
export async function gitKeepSide(workspaceRoot, path, side) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const cwd = repo.root;
	const g = netGitShaped(cwd);
	const [rel] = repo.toGit([path]);
	if (!rel || isOutside(rel) || (side !== 'mine' && side !== 'theirs')) return { ok: false, error: 'Not a file in this repository' };
	const [spec] = literal([rel]);
	try {
		if (!(await mergeInProgress(g))) return { ok: false, error: 'Nothing is being combined' };
		const f = (await statusOf(cwd, [], PATIENT)).files.find((e) => e.path === rel && isUnmerged(e.index, e.working_dir));
		if (!f) return { ok: false, error: 'This file is not being combined' };
		const whole = await wholeFileChoice(f.index, f.working_dir, repo.fromGit(rel));
		try {
			await retryLocked(() => g.raw(['checkout', side === 'mine' ? '--ours' : '--theirs', '--', spec]));
			// 一张图或一个保留下来的文件里没有任何东西说明选择做过了：把它记下来才算，
			// 和 VS Code 的「保留我们的版本」会暂存它一样（删除由下面那次 rm 记录）
			if (whole) await retryLocked(() => g.raw(['add', '--', spec]));
		} catch (e) {
			if (!/does not have (our|their) version/i.test(errMsg(e))) throw e;
			await retryLocked(() => g.raw(['rm', '-q', '--', spec]));
		}
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 合并用的 git：本地命令，不联网，带着足够的耐心。和 remote.js 的 netGit 同形，好把上游按
 * `g` 写的调用原样搬过来
 * @param {string} cwd
 */
function netGitShaped(cwd) {
	return {
		/** @param {string[]} args */
		raw: (args) => runGit(cwd, args, PATIENT),
		/** @param {string[]} [args] */
		status: async (args = []) => statusOf(cwd, args, PATIENT)
	};
}
