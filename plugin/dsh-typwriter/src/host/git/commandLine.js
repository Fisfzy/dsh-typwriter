// 文件列表切到一条命令行放得下为止，Windows 的上限是 32,767 个字符（VS Code 的 MAX_CLI_LENGTH）。
// 上游 electron/src/git/gitCommandLine.ts 的直译。
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MAX_CLI_LENGTH = 30000;

/**
 * VS Code 的 splitInChunks，把每个路径两边的空格和引号也算进去：2,700 个短名字光这些就超了
 * @param {string[]} paths
 * @param {number} [max]
 * @returns {Generator<string[]>}
 */
export function* splitInChunks(paths, max = MAX_CLI_LENGTH) {
	/** @type {string[]} */
	let chunk = [];
	let length = 0;
	for (const p of paths) {
		const cost = p.length + 3;
		if (length + cost > max && chunk.length) {
			yield chunk;
			chunk = [];
			length = 0;
		}
		chunk.push(p);
		length += cost;
	}
	if (chunk.length) yield chunk;
}

/**
 * @param {string[]} paths
 * @param {(chunk: string[]) => Promise<unknown>} run
 * @returns {Promise<void>}
 */
export async function runInChunks(paths, run) {
	for (const chunk of splitInChunks(paths)) await run(chunk);
}

/**
 * 切不开的那一种命令，比如 commit：超了就把列表放进文件（git 2.25+）
 * @template T
 * @param {string[]} paths
 * @param {(pathspecArgs: string[]) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function runWithPathspecs(paths, run) {
	const [first, more] = splitInChunks(paths);
	if (!more) return run(['--', ...(first ?? [])]);
	const dir = await mkdtemp(join(tmpdir(), 'typwriter-pathspec-'));
	try {
		const file = join(dir, 'paths');
		await writeFile(file, paths.join('\0'));
		return await run([`--pathspec-from-file=${file}`, '--pathspec-file-nul']);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
