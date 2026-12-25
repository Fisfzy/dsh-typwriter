// git 进程启动器。上游（electron/src/git/*）用 simple-git 起进程，这里换成 node:child_process，
// 但行为逐条对齐——上游判断"git 在说什么"靠的是匹配它输出的原话，差一点面板就会误报：
//   - 只有「退出码非零 且 stderr 有内容」才算失败；非零退出但一个字没说时照常返回 stdout
//     （没提交过的仓库里 `rev-parse -q HEAD` 就是这种静默失败，status 靠它判断"还没有版本"）
//   - 失败时的错误信息 = stdout 紧接 stderr 的 utf-8 文本
//   - git 起不来时抛 Node 自己的 ENOENT 错误（带 code）
//   - `block` 毫秒没有任何输出视为卡死并杀掉；0 = 一直等（提交、合并可能要跑钩子、gpg、LFS 过滤器）
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

/** @typedef {import('./types.js').GitFailure} GitFailure */

/**
 * 一条命令的选项
 * @typedef {object} RunOptions
 * @property {number} [block] 多少毫秒没有输出算卡死；0 = 一直等
 * @property {Record<string, string>} [env] 叠在每条命令都带的环境之上（联网操作会加 GIT_TERMINAL_PROMPT、askpass）
 */

/**
 * 每条 git 都带的环境。上游在 helper 进程里改全局 process.env；这里宿主与 typst、tinymist 共用
 * 一个进程，所以只在每次 spawn 时单独传，不动全局。
 *   - 英文（LANGUAGE / LC_ALL / LANG）：好几处答案是从 git 自己的话里读出来的——上传为什么失败、
 *     哪些文件挡住了合并、某个文件有没有提交过的版本——换了语言这些正则全都对不上。VS Code 也钉这三个。
 *   - GIT_OPTIONAL_LOCKS=0：status 不顺手去拿 .git/index.lock。status 在每次文件变动时都会跑，
 *     拿着锁会让同时进行的「保存版本」或「同步」失败，也会让监视器自己刷新它正盯着的索引。
 */
export const GIT_PROCESS_ENV = {
	LANGUAGE: 'en',
	LC_ALL: 'en_US.UTF-8',
	LANG: 'en_US.UTF-8',
	GIT_OPTIONAL_LOCKS: '0'
};

/** 每条命令前的 -c：
 *  - core.quotePath=false：git 会把非 ASCII 路径转成八进制转义输出，那样就对不上磁盘上的文件
 *  - log.showSignature=false：作者开了签名时 gpg 的话会混进 log 输出，被当成一个版本
 *  - core.fsmonitor=false：带来的项目可能在 .git/config 里指定每次 status 都跑的程序，而一打开文件夹
 *    就会读它的 status；这个程序只会省时间，关掉不吃亏 */
const CONFIG_ARGS = ['core.quotePath=false', 'log.showSignature=false', 'core.fsmonitor=false'].flatMap((c) => ['-c', c]);

/** 一条命令多久没说话就当作卡死 */
export const BLOCK_MS = 20000;

/**
 * 仓库相对路径作为 pathspec，只指名这些文件，别的都不匹配：对 git 来说单写 "figure[1].typ" 是个
 * 通配模式，还会匹配到 figure1.typ，于是丢弃这一个把另一个的改动也扔了。永远不用于 `HEAD:path`，
 * 那不是 pathspec。也不用 GIT_LITERAL_PATHSPECS——每个钩子都会继承它，某个 pre-commit 钩子自己的
 * `git diff --cached -- '*.typ'` 会什么都匹配不到。
 * @param {string[]} rel
 * @returns {string[]}
 */
export function literal(rel) {
	return rel.map((p) => `:(literal)${p}`);
}

/**
 * 这次 spawn 的环境
 * @param {Record<string, string>} [extra]
 * @returns {Record<string, string>}
 */
export function gitEnv(extra) {
	return { ...process.env, ...GIT_PROCESS_ENV, ...(extra || {}) };
}

/**
 * 在 `cwd` 跑一条 git，返回 stdout（utf-8，不裁空白）。失败时 reject，见文件头的规则。
 * @param {string} cwd
 * @param {string[]} args
 * @param {RunOptions} [opts]
 * @returns {Promise<string>}
 */
export function runGit(cwd, args, { block = BLOCK_MS, env } = {}) {
	return new Promise((resolve, reject) => {
		if (!existsSync(cwd)) {
			reject(new Error('Cannot use simple-git on a directory that does not exist'));
			return;
		}
		/** @type {Buffer[]} */
		const out = [];
		/** @type {Buffer[]} */
		const err = [];
		// 超时或起不来时记下的原因：有它就不看退出码了
		/** @type {Error | null} */
		let rejection = null;
		let settled = false;
		/** @type {ReturnType<typeof setTimeout> | null} */
		let timer = null;
		const child = spawn('git', [...CONFIG_ARGS, ...args], { cwd, env: gitEnv(env), windowsHide: true });
		// 不给 git 留一个永远等输入的 stdin：这里跑的命令没有一个该向人提问
		child.stdin.end();
		const arm = () => {
			if (!block) return;
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				rejection ??= new Error('block timeout reached');
				child.kill();
			}, block);
		};
		arm();
		child.stdout.on('data', (chunk) => {
			out.push(chunk);
			arm();
		});
		child.stderr.on('data', (chunk) => {
			err.push(chunk);
			arm();
		});
		child.on('error', (e) => {
			// git 不在 PATH 上：Node 自己的错误，code 是 ENOENT，message 是 "spawn git ENOENT"
			rejection ??= e;
			settle(null);
		});
		child.on('close', (code) => settle(code));

		/**
		 * @param {number | null} code
		 */
		function settle(code) {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			// 非零退出且 stderr 有话：git 在说为什么
			if (code && err.length) {
				const failure = /** @type {GitFailure} */ (new Error(Buffer.concat([...out, ...err]).toString('utf8')));
				failure.exitCode = code;
				reject(failure);
				return;
			}
			if (rejection) {
				reject(rejection);
				return;
			}
			resolve(Buffer.concat(out).toString('utf8'));
		}
	});
}

/**
 * `git rev-parse --is-inside-work-tree`：不是仓库返回 false；git 起不来或别的失败，reject。
 * 分法和 simple-git 的 checkIsRepo() 一致：退出码 128 且 git 说的是 "not a git repository" 才算"不是"，
 * 别的话（比如拒绝在不安全的仓库里工作）照原样抛出，由调用方去读。
 * @param {string} cwd
 * @returns {Promise<boolean>}
 */
export async function isInsideWorkTree(cwd) {
	try {
		return (await runGit(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
	} catch (e) {
		const failure = /** @type {GitFailure} */ (e);
		if (failure.exitCode === 128 && /(Not a git repository|Kein Git-Repository)/i.test(failure.message)) return false;
		throw e;
	}
}

/**
 * `git rev-parse --verify -q <引用>`；没有这个引用时是静默失败，返回 ''
 * @param {string} cwd
 * @param {string} ref
 * @param {RunOptions} [opts]
 * @returns {Promise<string>}
 */
export async function verifyRef(cwd, ref, opts) {
	return (await runGit(cwd, ['rev-parse', '--verify', '-q', ref], opts)).trim();
}

/**
 * `git show <对象> --`：文件在某个版本里的内容。对象不存在时 reject，原话在 message 里
 * @param {string} cwd
 * @param {string} spec
 * @param {RunOptions} [opts]
 * @returns {Promise<string>}
 */
export function show(cwd, spec, opts) {
	return runGit(cwd, ['show', spec, '--'], opts);
}
