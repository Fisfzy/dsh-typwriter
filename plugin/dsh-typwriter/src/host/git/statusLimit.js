// 一大堆没人想存成版本的新文件（数据导出、虚拟环境、node_modules、一整棵 TeX 目录）以前每个文件占
// 一行，每次刷新都重建一遍：又慢，真正的改动还淹在里面。这样的文件夹并成一行，写明里面有多少个
// 文件；超过硬上限列表就停，面板会说明。VS Code 的 git.statusLimit，做成了作者可以动手的行
// （「加入 .gitignore」）而不是一个设置项。
// 上游 electron/src/git/gitStatusLimit.ts 的直译。
import { sep } from 'node:path';

/** 一行 status：路径和两个状态字母，文件夹行另带文件数
 * @typedef {{ path: string, x: string, y: string, files?: number }} Row */

/** 一个文件夹里的新文件到了这个数，就显示成一行 */
export const FOLDER_ROW_AT = 200;
/** 超过的行不进列表，面板会说一共有多少 */
export const MAX_ROWS = 2000;

/**
 * 把每个大的未跟踪文件夹里面的文件换成这个文件夹的一行。`folders` 是 git 报告为"整个都是新的"
 * 文件夹的绝对路径（`ls-files --others --directory`），所以里面没有一个是有改动的已跟踪文件。
 * 顺序不变：文件夹占它第一个文件的位置。
 * @param {Row[]} entries
 * @param {string[]} folders
 * @param {number} [min]
 * @returns {Row[]}
 */
export function collapseUntracked(entries, folders, min = FOLDER_ROW_AT) {
	const big = folders
		.map((f) => (f.endsWith(sep) || f.endsWith('/') ? f : f + sep))
		.map((prefix) => ({ prefix, count: entries.filter((e) => e.x === '?' && e.path.startsWith(prefix)).length }))
		.filter((f) => f.count >= min);
	if (!big.length) return entries;
	/** @type {Row[]} */
	const out = [];
	const placed = new Set();
	for (const e of entries) {
		const folder = e.x === '?' ? big.find((f) => e.path.startsWith(f.prefix)) : undefined;
		if (!folder) {
			out.push(e);
			continue;
		}
		if (placed.has(folder.prefix)) continue;
		placed.add(folder.prefix);
		out.push({ path: folder.prefix.slice(0, -1), x: '?', y: '?', files: folder.count });
	}
	return out;
}

/**
 * 列表截到 MAX_ROWS，以及截之前一共有多少行。`keep` 选中的行（合并里的冲突）永远留着：面板靠数它们
 * 来判断合并能不能收尾，而且每一行都是作者必须解决的。其余的按顺序填剩下的位置。
 * @template T
 * @param {T[]} rows
 * @param {(row: T) => boolean} [keep]
 * @param {number} [max]
 * @returns {{ rows: T[], truncated?: number }}
 */
export function capRows(rows, keep = () => false, max = MAX_ROWS) {
	if (rows.length <= max) return { rows };
	let room = max - rows.filter((r) => keep(r)).length;
	const kept = rows.filter((r) => {
		if (keep(r)) return true;
		room -= 1;
		return room >= 0;
	});
	return { rows: kept, truncated: rows.length };
}
