// 信任一个 git 不肯在里头工作的仓库，因为这台电脑上文件夹属于另一个账户：U 盘、网络盘，或者从别的
// 用户那里拷来的项目。git 拒绝这样的文件夹，直到它被列进 safe.directory——仓库自己的设置是能跑程序的；
// 不这么做的话就会被当成"不是仓库"，给一个什么都不做的「初始化」。
// VS Code 的「管理不安全的仓库」，缩到只管打开的那一个文件夹。
// 上游 electron/src/git/gitTrust.ts 的直译。
import { homedir } from 'node:os';
import { errMsg, gitRecheck, isMissingGit } from './service.js';
import { unsafeRepoFrom } from './unsafeRepo.js';
import { runGit } from './run.js';

/** @typedef {import('./types.js').GitTrustResult} GitTrustResult */

/**
 * 把 git 拒绝的那个文件夹加进全局的 safe.directory。路径是重新问 git 要的，不是拿窗口里的，
 * 所以只有 git 自己点名的那个仓库能被信任。
 * @param {string} workspaceRoot
 * @returns {Promise<GitTrustResult>}
 */
export async function gitTrustRepo(workspaceRoot) {
	try {
		/** @type {string | null} */
		let refusal = null;
		try {
			await runGit(workspaceRoot, ['rev-parse', '--show-toplevel']);
		} catch (e) {
			if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
			refusal = errMsg(e);
		}
		// 没有被拒绝：已经可信了，也许是终端里加的
		if (refusal === null) return { ok: true };
		const path = unsafeRepoFrom(refusal);
		if (!path) return { ok: false, error: refusal };
		// 从家目录跑：全局配置不该由被拒绝的那个仓库来回答
		await runGit(homedir(), ['config', '--global', '--add', 'safe.directory', path]);
		await gitRecheck(); // 那次拒绝被记成了"这里没有仓库"
		return { ok: true, path };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}
