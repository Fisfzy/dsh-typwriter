// git 拒绝在"别的账户拥有"的仓库里工作（"detected dubious ownership"），从 service.js 里拆出来，
// 让信任这一步（trust.js）和找仓库共用同一套读法。

/**
 * git 自己建议的 safe.directory 值，或者它点名的那个仓库；别的错误返回 null
 * @param {string} message
 * @returns {string | null}
 */
export function unsafeRepoFrom(message) {
	if (!/dubious ownership/i.test(message)) return null;
	// 建议值正是 git 之后要比较的那个，包括 Windows 的 %(prefix)/ 写法
	const suggested = /safe\.directory\s+(.+?)\s*$/m.exec(message)?.[1];
	const named = /repository at '([^']+)'/.exec(message)?.[1];
	const path = (suggested ?? named ?? '').replace(/^'(.*)'$/, '$1').trim();
	return path || null;
}
