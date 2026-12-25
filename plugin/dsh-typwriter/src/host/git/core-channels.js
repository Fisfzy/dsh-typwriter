// 纯本地 git 通道表（不含联网 push/fetch/sync 与登录，那些在 auth-channels.js）。
// 参数顺序与上游 electron/src/preload.ts 一致；业务失败一律返回 { ok, reason|error }，不 throw。
import * as history from './history.js';
import * as remote from './remote.js';
import * as service from './service.js';
import { gitTrustRepo } from './trust.js';
import { gitBranches, gitSwitch } from './branches.js';

const list = (/** @type {unknown} */ paths) => (Array.isArray(paths) ? /** @type {string[]} */ (paths) : []);
const text = (/** @type {unknown} */ s) => (typeof s === 'string' ? s : '');
const limit = (/** @type {unknown} */ n, fallback) => {
	const v = Number(n);
	return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};

/**
 * 兜底：任何实现里漏出的异常都变成业务失败对象，绝不穿过 RPC 层 throw
 * @template {(...args: any[]) => Promise<any>} F
 * @param {F} fn
 */
const guard = (fn) => async (...args) => {
	try {
		const r = await fn(...args);
		return r && typeof r === 'object' ? r : { ok: false, error: 'Unexpected git result' };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
};

export const coreChannels = {
	'git:status': guard((root) => service.gitStatus(text(root))),
	'git:show': guard((path) => service.gitShowHead(text(path))),
	'git:init': guard((dir) => service.gitInit(text(dir))),
	'git:stage': guard((root, paths) => service.gitStage(text(root), list(paths))),
	'git:unstage': guard((root, paths) => service.gitUnstage(text(root), list(paths))),
	'git:discard': guard((root, paths) => service.gitDiscard(text(root), list(paths))),
	// gitCommit 在 history.js（旧 index.js 误写成 service.gitCommit）
	'git:commit': guard((root, message) => history.gitCommit(text(root), text(message))),
	'git:identity': guard((root) => service.gitIdentity(text(root))),
	'git:setIdentity': guard((root, name, email) => service.gitSetIdentity(text(root), text(name), text(email))),
	'git:log': guard((root, max) => history.gitLog(text(root), limit(max, 100))),
	'git:fileLog': guard((root, path, max) => history.gitFileLog(text(root), text(path), limit(max, 50))),
	'git:changesSince': guard((root, hash) => history.gitChangesSince(text(root), text(hash))),
	'git:showAt': guard((path, ref) => history.gitShowAt(text(path), text(ref))),
	'git:changesIn': guard((root, hash) => history.gitChangesIn(text(root), text(hash))),
	'git:fileAt': guard((root, path, ref) => history.gitFileAt(text(root), text(path), text(ref))),
	'git:restore': guard((root, hash, message) => history.gitRestore(text(root), text(hash), text(message))),
	'git:restoreInTheWay': guard((root, hash) => history.gitRestoreInTheWay(text(root), text(hash))),
	'git:recheck': guard(() => service.gitRecheck()),
	'git:trustRepo': guard((root) => gitTrustRepo(text(root))),
	'git:remotes': guard((root) => remote.gitRemotes(text(root))),
	'git:addRemote': guard((root, name, url) => remote.gitAddRemote(text(root), text(name), text(url))),
	'git:removeRemote': guard((root, name) => remote.gitRemoveRemote(text(root), text(name))),
	'git:branches': guard((root) => gitBranches(text(root))),
	'git:switch': guard((root, name) => gitSwitch(text(root), text(name)))
};
