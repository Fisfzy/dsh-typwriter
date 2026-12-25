// 打开的文件夹在它的仓库里处于什么位置；窗口与 git 之间的每一条路径都经过这里。
// 上游 electron/src/git/gitRepoPaths.ts 的直译。
import { realpath } from 'node:fs';
import { promisify } from 'node:util';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// 不用 fs.promises.realpath，用原生那个：它会把映射盘符变成 UNC 路径
const realpathOf = promisify(realpath);

/**
 * 一个离开了取它的那个文件夹的相对路径：在上面（'..'、'../x'），或在另一个盘上。
 * 名字以两个点开头的文件，如 '..notes.typ'，是在文件夹里的。
 * @param {string} rel
 * @returns {boolean}
 */
export function isOutside(rel) {
	return rel === '..' || rel.startsWith('../') || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/**
 * `abs` 相对 `base`，base 自己是 ''；不在里面是 null
 * @param {string} base
 * @param {string} abs
 * @returns {string | null}
 */
function inside(base, abs) {
	const rel = relative(base, abs);
	return isOutside(rel) ? null : rel;
}

export class RepoPaths {
	// 窗口显示它的样子，也是 git 运行的地方
	/** @type {string} */
	root;
	// 按物理路径的写法（解析过链接的）
	/** @type {string} */
	realRoot;
	// 文件夹打开时的样子
	/** @type {string} */
	folder;
	/** @type {string} */
	realFolder;
	/** 从仓库根起 git 的拼法：'' 或 'drafts/v3/' @type {string} */
	prefix;

	/**
	 * @param {string} root
	 * @param {string} realRoot
	 * @param {string} folder
	 * @param {string} realFolder
	 * @param {string} prefix
	 */
	constructor(root, realRoot, folder, realFolder, prefix) {
		this.root = root;
		this.realRoot = realRoot;
		this.folder = folder;
		this.realFolder = realFolder;
		this.prefix = prefix;
	}

	/** 打开的文件夹作为一个 pathspec，在根上时是 '' @returns {string} */
	get scope() {
		return this.prefix.replace(/\/$/, '');
	}

	/**
	 * 绝对路径变成仓库相对的、正斜杠的
	 * @param {string[]} paths
	 * @returns {string[]}
	 */
	toGit(paths) {
		return paths.map((p) => {
			const abs = resolve(p);
			const inFolder = inside(this.folder, abs) ?? inside(this.realFolder, abs);
			if (inFolder !== null) return (this.prefix + inFolder.split(sep).join('/')).replace(/\/$/, '');
			return (inside(this.root, abs) ?? inside(this.realRoot, abs) ?? relative(this.root, abs)).split(sep).join('/');
		});
	}

	/**
	 * git 打印的仓库相对路径，在打开的文件夹里时就按文件夹打开时的样子拼
	 * @param {string} rel
	 * @returns {string}
	 */
	fromGit(rel) {
		const inFolder = this.inFolder(rel);
		return inFolder === null ? resolve(this.root, rel) : join(this.folder, inFolder);
	}

	/**
	 * git 的仓库相对路径是否在打开的文件夹里，文件夹自己不算
	 * @param {string} rel
	 * @returns {boolean}
	 */
	holds(rel) {
		return !!this.inFolder(rel);
	}

	/**
	 * @param {string} rel
	 * @returns {string | null}
	 */
	inFolder(rel) {
		return inside(resolve(this.realRoot, this.prefix), resolve(this.realRoot, rel));
	}
}

/**
 * `folder` 在仓库里的位置，来自它的 git --show-prefix
 * @param {string} folder
 * @param {string} prefix
 * @returns {Promise<RepoPaths>}
 */
export async function locateRepo(folder, prefix) {
	const up = prefix
		.split('/')
		.filter(Boolean)
		.map(() => '..');
	const realFolder = await realpathOf(folder).catch(() => folder);
	const realRoot = resolve(realFolder, ...up);
	const root = resolve(folder, ...up);
	// 仓库里的一个链接（thesis/current -> drafts/v3）：从它往上走会走过头
	const walksUpToRoot = (await realpathOf(root).catch(() => null)) === realRoot;
	return new RepoPaths(walksUpToRoot ? root : realRoot, realRoot, folder, realFolder, prefix);
}
