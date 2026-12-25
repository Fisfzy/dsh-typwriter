// `git status` 在这里自己读，不交给解析库——它会给每条记录裁空白，开头或结尾带空格的文件名就丢了。
// 分支那一行的几个正则沿用 simple-git 的 status() 解析器，git 打出来的东西因此不变。
// 上游 electron/src/git/gitStatusParse.ts 的直译。
import { runGit } from './run.js';

/** @typedef {import('./types.js').StatusRead} StatusRead */
/** @typedef {import('./types.js').StatusFile} StatusFile */
/** @typedef {import('./run.js').RunOptions} RunOptions */

/**
 * @param {string} raw `git status --porcelain -b -u --null` 的输出
 * @returns {StatusRead}
 */
export function parseStatus(raw) {
	const out = /** @type {StatusRead} */ ({ files: [], conflicted: [], current: null, tracking: null, ahead: 0, behind: 0, detached: false });
	const records = raw.split('\0');
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.startsWith('## ')) {
			const line = record.slice(3);
			out.ahead = Number(/ahead (\d+)/.exec(line)?.[1] ?? 0);
			out.behind = Number(/behind (\d+)/.exec(line)?.[1] ?? 0);
			out.current = /\son\s(\S+?)(?=\.{3}|$)/.exec(line)?.[1] ?? /^(.+?(?=(?:\.{3}|\s|$)))/.exec(line)?.[1] ?? null;
			out.tracking = /\.{3}(\S*)/.exec(line)?.[1] ?? null;
			out.detached = /\(no branch\)/.test(line);
			continue;
		}
		if (record.length < 4) continue;
		const file = /** @type {StatusFile} */ ({ path: record.slice(3), index: record[0], working_dir: record[1] });
		// 改名或复制的记录，下一条是它原来的路径
		if ('RC'.includes(file.index) || 'RC'.includes(file.working_dir)) file.from = records[++i];
		out.files.push(file);
	}
	out.conflicted = out.files.filter((f) => isUnmergedCode(f.index, f.working_dir)).map((f) => f.path);
	return out;
}

/**
 * @param {string} x
 * @param {string} y
 * @returns {boolean}
 */
function isUnmergedCode(x, y) {
	return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

/**
 * status() 惯用的那组参数，git 打出来的东西不变
 * @param {string} cwd
 * @param {string[]} [args]
 * @param {RunOptions} [opts]
 * @returns {Promise<StatusRead>}
 */
export async function statusOf(cwd, args = [], opts) {
	return parseStatus(await runGit(cwd, ['status', '--porcelain', '-b', '-u', '--null', ...args], opts));
}
