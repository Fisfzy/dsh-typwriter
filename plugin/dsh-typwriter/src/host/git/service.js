// 「源代码管理」面板背后的 git：找仓库、状态、暂存与丢弃、提交用的身份。与文件系统算子分开，
// 那个模块不依赖任何东西；这里的每个函数都返回 { ok, reason|error }，从不抛出。
// 上游 electron/src/git/gitService.ts 的直译，simple-git 换成了 run.js 的启动器。
import { open, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { isInsideWorkTree, literal, runGit, show, verifyRef } from './run.js';
import { unsafeRepoFrom } from './unsafeRepo.js';
import { FOLDER_ROW_AT, capRows, collapseUntracked } from './statusLimit.js';
import { hasConflictMarkers } from './conflictMarkers.js';
import { runInChunks } from './commandLine.js';
import { locateRepo } from './repoPaths.js';
import { statusOf } from './statusParse.js';

/** @typedef {import('./types.js').GitOperation} GitOperation */
/** @typedef {import('./types.js').GitReason} GitReason */
/** @typedef {import('./types.js').GitStatusEntry} GitStatusEntry */
/** @typedef {import('./types.js').GitStatusResult} GitStatusResult */
/** @typedef {import('./types.js').GitShowResult} GitShowResult */
/** @typedef {import('./types.js').GitOpResult} GitOpResult */
/** @typedef {import('./types.js').WholeFileChoice} WholeFileChoice */
/** @typedef {import('./types.js').StatusRead} StatusRead */
/** @typedef {import('./repoPaths.js').RepoPaths} RepoPaths */

/** 找仓库的结果：平的形状（repo|null 加可选的 reason），不是可判别的联合类型 */
/** @typedef {{ repo: RepoPaths | null, reason?: GitReason, unsafe?: string }} RepoLookup */

// 一旦确认 git 不在，就不再重试
let gitBinaryMissing = false;

// 自己就是仓库根的文件夹会一直是，所以那一次命中永远缓存。「不是」不缓存：在终端里 git init 之后
// 文件夹就成了仓库，缓存着的"不是"会让面板在这个会话剩下的时间里一直说它不受版本控制。上面的祖先
// 仓库也不缓存：文件夹里的 init 或 clone 会让它成为自己的仓库，而缓存的父仓库把每一行都放到了
// 文件夹外面（在那里被丢掉），每次保存也什么都没提交。足够短能自愈，足够长 status 轮询不必每次
// 再起一个检查进程。
const RECHECK_MS = 5000;
/** @type {Map<string, { repo: RepoPaths | null, at: number }>} */
const repoRootCache = new Map();

// 一个仓库的 git 目录，按仓库根记：MERGE_HEAD 和它的同伴们在的地方（不总是 <root>/.git——
// worktree 或子模块把它放在别处）
/** @type {Map<string, { gitDir: string, commonDir: string }>} */
const gitDirCache = new Map();

/**
 * @param {unknown} e
 * @returns {string}
 */
export function errMsg(e) {
	return e instanceof Error ? e.message : String(e);
}

// 另一个 git 正拿着锁：一个终端，另一个编辑器自己的 status 轮询。这里的 status 不拿锁
// （run.js 的 GIT_OPTIONAL_LOCKS），但管不了别人的。
const LOCKED_RE = /index\.lock|unable to create '[^']*\.lock'|cannot lock ref/i;
// "cannot lock ref 'refs/heads/draft/v2': 'refs/heads/draft' exists"：名字撞了，等多久都没用
const NAME_CLASH_RE = /exists; cannot create|cannot lock ref '[^']*': '[^']*' exists/i;

/**
 * @param {unknown} e
 * @returns {boolean}
 */
export function isLocked(e) {
	const msg = errMsg(e);
	return LOCKED_RE.test(msg) && !isNameClash(msg);
}

/**
 * 一个分支名，被另一个分支名挡住了（"draft" 和 "draft/v2"）
 * @param {string} msg
 * @returns {boolean}
 */
export function isNameClash(msg) {
	return NAME_CLASH_RE.test(msg);
}

/**
 * 仓库被锁着就再来一次，像 VS Code 对每个操作那样：最多再十次，等 50、200、450……毫秒
 * （尝试次数的平方乘 50），一共约 19 秒。锁通常就是另一个 git 正在写完它自己的那一下。
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function retryLocked(run) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await run();
		} catch (e) {
			if (attempt > 10 || !isLocked(e)) throw e;
			await new Promise((r) => setTimeout(r, attempt * attempt * 50));
		}
	}
}

/**
 * git 自己没能跑起来。只有进程没起来才算：跑了一个不存在工具的钩子或过滤器也会印 "command not found"，
 * 那是该由钩子去报告的问题，不是 git 的
 * @param {unknown} e
 * @returns {boolean}
 */
export function isMissingGit(e) {
	if (/** @type {{ code?: string } | null | undefined} */ (e)?.code === 'ENOENT') return true;
	return /\bspawn\s+\S*git(?:\.exe)?\s+ENOENT\b/i.test(errMsg(e));
}

/**
 * 从 `dir` 看到的那个仓库，带缓存
 * @param {string} dir
 * @returns {Promise<RepoLookup>}
 */
export async function resolveRepoRoot(dir) {
	if (gitBinaryMissing) return { repo: null, reason: 'no-git' };
	// 按打开时的原样拼写：路径行都拼在文件夹打开时的名字下面
	const abs = resolve(dir);
	const cached = repoRootCache.get(abs);
	if (cached && (cached.repo?.root === abs || Date.now() - cached.at < RECHECK_MS))
		return cached.repo ? { repo: cached.repo } : { repo: null, reason: 'not-a-repo' };
	try {
		// 不是仓库时返回 false；git 不在时抛 ENOENT
		if (!(await isInsideWorkTree(dir))) {
			repoRootCache.set(abs, { repo: null, at: Date.now() });
			return { repo: null, reason: 'not-a-repo' };
		}
		// git 按物理路径称呼顶层（macOS 的 /var、链接过去的家目录、仓库里的一个链接），所以文件夹
		// 在哪儿要从 prefix 读。不裁空白：文件夹名可能以空格开头。
		const prefix = (await runGit(dir, ['rev-parse', '--show-prefix'])).replace(/\r?\n$/, '');
		const repo = await locateRepo(abs, prefix);
		repoRootCache.set(abs, { repo, at: Date.now() });
		return { repo };
	} catch (e) {
		if (isMissingGit(e)) {
			gitBinaryMissing = true;
			return { repo: null, reason: 'no-git' };
		}
		// 别的账户拥有的文件夹：git 会点名是哪个，trust.js 能把它列为可信的
		const unsafe = unsafeRepoFrom(errMsg(e));
		if (unsafe) return { repo: null, reason: 'unsafe', unsafe };
		// 权限问题或仓库损坏：当作不是仓库，但不缓存，可能是一时的
		return { repo: null, reason: 'not-a-repo' };
	}
}

/**
 * 仓库的 git 目录，以及 worktree 共享引用的那个公共目录
 * @param {string} repoRoot
 * @returns {Promise<{ gitDir: string, commonDir: string }>}
 */
export async function gitDirsOf(repoRoot) {
	const cached = gitDirCache.get(repoRoot);
	if (cached) return cached;
	const gitDir = resolve(repoRoot, (await runGit(repoRoot, ['rev-parse', '--git-dir'])).trim());
	const commonDir = resolve(repoRoot, (await runGit(repoRoot, ['rev-parse', '--git-common-dir'])).trim());
	const dirs = { gitDir, commonDir };
	gitDirCache.set(repoRoot, dirs);
	return dirs;
}

/**
 * git 在一个操作等人收尾时留下的东西。rebase-apply 也是 `git am`，在这里算同一种"没做完"
 * @param {string} gitDir
 * @returns {GitOperation | null}
 */
export function operationIn(gitDir) {
	if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) return 'rebase';
	if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'merge';
	if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
	if (existsSync(join(gitDir, 'REVERT_HEAD'))) return 'revert';
	return null;
}

/** 历史或远程那边的调用发现 git 不在：装好之前不再问 */
export function markGitMissing() {
	gitBinaryMissing = true;
}

/**
 * 装好 git 之后的「再试一次」：忘掉"不在"，也忘掉每个仓库的答案
 * @returns {Promise<GitOpResult>}
 */
export async function gitRecheck() {
	gitBinaryMissing = false;
	repoRootCache.clear();
	gitDirCache.clear();
	return { ok: true };
}

/**
 * git 表示"没合并完"的状态码：任一侧是 U，或两侧都新增或都删除了同一个路径
 * @param {string} x
 * @param {string} y
 * @returns {boolean}
 */
export function isUnmerged(x, y) {
	return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

/**
 * 合并双方都改了、文件里却没有可以逐处挑选的地方，只能整个文件二选一：一侧删了它，或者它不是文本
 * （一张图、一个 PDF）——git 把你这边的版本留在原地，文件里没有任何东西说明有一个选择在等着。
 * VS Code 只问前两种；作者的图恰恰是悄悄选一边伤得最重的地方，所以第三种也问。
 * @param {string} x
 * @param {string} y
 * @param {string} abs
 * @returns {Promise<WholeFileChoice | null>}
 */
export async function wholeFileChoice(x, y, abs) {
	// git 把留着文件的那一边放在磁盘上；文件没了，说明被删了，那本身就是个选择
	if (x === 'U' && y === 'D') return existsSync(abs) ? 'deleted-by-them' : null;
	if (x === 'D' && y === 'U') return existsSync(abs) ? 'deleted-by-us' : null;
	if ((x === 'U' && y === 'U') || (x === 'A' && y === 'A')) return (await looksBinary(abs)) ? 'binary' : null;
	return null;
}

/**
 * git 自己的办法：前 8000 个字节里有没有 NUL
 * @param {string} abs
 * @returns {Promise<boolean>}
 */
async function looksBinary(abs) {
	/** @type {import('node:fs/promises').FileHandle | undefined} */
	let file;
	try {
		file = await open(abs, 'r');
		const head = Buffer.alloc(8000);
		const { bytesRead } = await file.read(head, 0, head.length, 0);
		return head.subarray(0, bytesRead).includes(0);
	} catch {
		return false;
	} finally {
		await file?.close();
	}
}

/**
 * 删掉或读不出来的文件里没有标记。`rel` 是仓库相对路径，读的是双方各自的副本（暂存区 2 和 3）
 * @param {string} cwd
 * @param {string} rel
 * @param {string} abs
 * @returns {Promise<boolean>}
 */
export async function stillMarked(cwd, rel, abs) {
	let text;
	try {
		text = await readFile(abs, 'utf8');
	} catch {
		return false;
	}
	if (!hasConflictMarkers(text)) return false;
	const sides = await Promise.all([':2:', ':3:'].map((stage) => show(cwd, `${stage}${rel}`).catch(() => '')));
	return hasConflictMarkers(text, sides);
}

/**
 * 一大堆新文件的文件夹各占一行；只有新文件多到够格时才去问 git 哪些文件夹整个是新的
 * @param {string} cwd
 * @param {string} workspaceRoot
 * @param {GitStatusEntry[]} entries
 * @param {string[]} repos
 * @returns {Promise<GitStatusEntry[]>}
 */
async function withFolderRows(cwd, workspaceRoot, entries, repos) {
	if (entries.filter((e) => e.x === '?').length < FOLDER_ROW_AT) return entries;
	const raw = await runGit(cwd, ['ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '-z']);
	const folders = raw
		.split('\0')
		.filter((p) => p.endsWith('/'))
		.map((p) => join(workspaceRoot, p));
	const rows = collapseUntracked(entries, folders);
	if (!rows.some((r) => r.files)) return /** @type {GitStatusEntry[]} */ (rows);
	// git 把一个文件夹算作整个是新的，哪怕里面也有 .gitignore 留在外的文件，或者一个自己的仓库：
	// 这一行要说明这一点，而且不许整个删掉，那会把那些也带走
	const ignored = (await runGit(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']))
		.split('\0')
		.filter(Boolean)
		.map((p) => join(workspaceRoot, p));
	const kept = [...ignored, ...repos];
	return /** @type {GitStatusEntry[]} */ (rows.map((r) => (r.files && kept.some((p) => p.startsWith(r.path + sep)) ? { ...r, ignoredInside: true } : r)));
}

/**
 * 上游分支还在不在。远端删掉的那个（合并过的 PR 分支，fetch 时清掉）是 `[gone]`：
 * 这个分支没处可同步了，于是再次提供「发布」，和 VS Code 一样。
 * @param {string} cwd
 * @returns {Promise<boolean>}
 */
export async function upstreamExists(cwd) {
	try {
		// -q：上游没了时退出码 1，什么都不打印
		return (await verifyRef(cwd, '@{u}')) !== '';
	} catch {
		return false;
	}
}

/**
 * 工作区里每个改动文件的状态，加上当前分支。路径按工作区根重新推导，和文件树的路径逐字节一致，
 * 工作区是更大仓库的一个子目录时也照样对。
 * @param {string} workspaceRoot
 * @returns {Promise<GitStatusResult>}
 */
export async function gitStatus(workspaceRoot) {
	if (!workspaceRoot) return { ok: false, error: 'Missing path' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason, unsafe: rr.unsafe };
	const repo = rr.repo;
	try {
		// `.`，这个文件夹：在更大的仓库里，别的地方不用白白扫一遍
		const status = await statusOf(workspaceRoot, ['--untracked-files=all', '--', '.']);
		// 带 -q 时，还没提交过的 HEAD 非零退出、什么都不打印，读出来是 ''
		const head = await verifyRef(workspaceRoot, 'HEAD');
		const operation = operationIn((await gitDirsOf(repo.root)).gitDir);
		/** @type {GitStatusEntry[]} */
		const entries = [];
		const repos = status.files.filter((f) => f.path.endsWith('/') && repo.holds(f.path)).map((f) => repo.fromGit(f.path));
		for (const f of status.files) {
			// 这个仓库里的另一个仓库（克隆来的模板或课件）是 'dir/'：不是这个项目的文件，
			// 不做成子模块的话 git 存不成一个版本
			if (f.path.endsWith('/') || !repo.holds(f.path)) continue;
			const path = repo.fromGit(f.path);
			const entry = /** @type {GitStatusEntry} */ ({ path, x: f.index, y: f.working_dir });
			if (f.from && f.index === 'R') entry.from = repo.fromGit(f.from);
			if (isUnmerged(f.index, f.working_dir)) {
				// 整个文件二选一也还是一个没做的选择：做完之前一直算标着
				const choose = await wholeFileChoice(f.index, f.working_dir, path);
				if (choose) entry.choose = choose;
				entry.markers = !!choose || (await stillMarked(workspaceRoot, f.path, path));
			}
			entries.push(entry);
		}
		const { rows, truncated } = capRows(await withFolderRows(workspaceRoot, workspaceRoot, entries, repos), (e) => isUnmerged(e.x, e.y));
		return {
			ok: true,
			branch: status.current,
			entries: rows,
			truncated,
			tracking: status.tracking && (await upstreamExists(workspaceRoot)) ? status.tracking : null,
			ahead: status.ahead,
			behind: status.behind,
			hasCommits: head !== '',
			detached: status.detached,
			head,
			operation,
			repoRoot: repo.root
		};
	} catch (e) {
		if (isMissingGit(e)) {
			gitBinaryMissing = true;
			return { ok: false, reason: 'no-git' };
		}
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 文件所在的文件夹，或者它上面离它最近的还在盘上的那个：删掉的文件夹里找不到仓库
 * @param {string} absPath
 * @returns {string}
 */
export function folderOnDisk(absPath) {
	let dir = dirname(absPath);
	while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
	return dir;
}

/**
 * 文件在 HEAD 里的内容，用来和工作副本比
 * @param {string} absPath
 * @returns {Promise<GitShowResult>}
 */
export async function gitShowHead(absPath) {
	if (!absPath) return { ok: false, hasHead: false, error: 'Missing path' };
	const rr = await resolveRepoRoot(folderOnDisk(absPath));
	if (!rr.repo) return { ok: false, hasHead: false, reason: rr.reason };
	const repo = rr.repo;
	try {
		const [rel] = repo.toGit([absPath]);
		const content = await show(repo.root, `HEAD:${rel}`);
		return { ok: true, hasHead: true, content };
	} catch (e) {
		if (isMissingGit(e)) {
			gitBinaryMissing = true;
			return { ok: false, hasHead: false, reason: 'no-git' };
		}
		const msg = errMsg(e);
		// 还没提交过的 HEAD、未跟踪的文件、不在 HEAD 里的路径：没有基线，不是错误
		if (/exists on disk, but not in|does not exist in|unknown revision|bad revision|invalid object name|ambiguous argument/i.test(msg)) {
			return { ok: true, hasHead: false, content: '' };
		}
		return { ok: false, hasHead: false, error: msg };
	}
}

/**
 * git init 这个文件夹；清掉仓库根的缓存，之后的 status 能看到新仓库
 * @param {string} dir
 * @returns {Promise<GitOpResult>}
 */
export async function gitInit(dir) {
	if (!dir) return { ok: false, error: 'Missing path' };
	if (gitBinaryMissing) return { ok: false, reason: 'no-git' };
	try {
		// 分支叫 `main`，GitHub 和 VS Code 都从这个开始，除非作者自己设过默认值；
		// 2.28 之前的 git 没有 -b，自己起名
		const chosen = (await runGit(dir, ['config', '--get', 'init.defaultBranch']).catch(() => '')).trim();
		if (chosen) await runGit(dir, ['init']);
		else await runGit(dir, ['init', '-b', 'main']).catch(() => runGit(dir, ['init']));
		repoRootCache.clear();
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) {
			gitBinaryMissing = true;
			return { ok: false, reason: 'no-git' };
		}
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 工作区下面的全部，作为一个 pathspec：工作区可能是更大仓库里的一个文件夹（论文/ 在代码/ 旁边），
 * 从仓库根写的 "." 会够到其余部分，把别人手动暂存在那里的东西也取消暂存了。
 * @param {RepoPaths} repo
 * @returns {string}
 */
function workspaceScope(repo) {
	return repo.scope || '.';
}

/**
 * 暂存文件（git add）。`paths` 为空时暂存工作区下面的全部。
 * @param {string} workspaceRoot
 * @param {string[]} paths
 * @returns {Promise<GitOpResult>}
 */
export async function gitStage(workspaceRoot, paths) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	try {
		const rel = repo.toGit(paths);
		// `--`：以前 add() 后面一个都没有，"-draft.tex" 被当成未知选项，叫 -n 的文件让 add 变成了演练。
		// 不设超时：过滤器（Git LFS）要先把一个大文件一个字节一个字节读完。
		const all = literal(rel.length ? rel : [workspaceScope(repo)]);
		await runInChunks(all, (chunk) => retryLocked(() => runGit(repo.root, ['add', '--', ...chunk], { block: 0 })));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 取消暂存（git reset HEAD）。第一次提交之前退回 `git rm --cached`，因为还没有 HEAD 可以 reset。
 * `paths` 为空时取消暂存工作区下面的全部。
 * @param {string} workspaceRoot
 * @param {string[]} paths
 * @returns {Promise<GitOpResult>}
 */
export async function gitUnstage(workspaceRoot, paths) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const root = rr.repo.root;
	const rel = rr.repo.toGit(paths);
	const all = literal(rel.length ? rel : [workspaceScope(rr.repo)]);
	try {
		await runInChunks(all, (chunk) => retryLocked(() => runGit(root, ['reset', '-q', 'HEAD', '--', ...chunk])));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		// 只在还没有任何提交时——reset 没有 HEAD 可以回去。别的失败照实报告：和 status 刷新抢
		// .git/index.lock 输掉的 reset 以前也落在这里，而 `rm --cached -r .` 在一个有历史的仓库上
		// 跑一遍，下一个版本就会把每个没勾的文件都删掉。
		if ((await verifyRef(root, 'HEAD').catch(() => 'unknown')) !== '') {
			return { ok: false, error: errMsg(e) };
		}
		try {
			await runInChunks(all, (chunk) => retryLocked(() => runGit(root, ['rm', '-q', '--cached', '-r', '--', ...chunk])));
			return { ok: true };
		} catch (e2) {
			return { ok: false, error: errMsg(e2) };
		}
	}
}

/**
 * 把已跟踪的文件放回上一个版本的样子（git checkout HEAD），暂存没暂存都一样：面板只有一份清单，
 * 在终端里暂存的、或者一次失败的保存留下的暂存，也一样是要扔掉的改动。第一次提交之前，从索引放回。
 * 新文件（未跟踪的，或暂存为新增的）由调用方移到回收站，走文件系统那一侧。
 * @param {string} workspaceRoot
 * @param {string[]} paths
 * @returns {Promise<GitOpResult>}
 */
export async function gitDiscard(workspaceRoot, paths) {
	if (!paths.length) return { ok: false, error: 'No files to discard' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const root = rr.repo.root;
	try {
		const rel = literal(rr.repo.toGit(paths));
		const head = await verifyRef(root, 'HEAD');
		await runInChunks(rel, (chunk) => retryLocked(() => runGit(root, ['checkout', '-q', ...(head ? ['HEAD'] : []), '--', ...chunk], { block: 0 })));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 仓库配置的作者姓名和邮箱，用来给审阅批注署名，也告诉人提交会用谁的身份。
 *
 * 读的是提交会用的那个 `user.name`，所以同一个人的批注和提交带着同一个名字，不用告诉别人两次他是谁。
 * 任何失败都返回 null——没有 git、不是仓库、没设名字——因为调用方有自己的兜底，这些没有一个是
 * 值得拿出来说的错误。
 * @param {string} workspaceRoot
 * @returns {Promise<{ ok: true, name: string | null, email: string | null }>}
 */
export async function gitIdentity(workspaceRoot) {
	if (!workspaceRoot || gitBinaryMissing) return { ok: true, name: null, email: null };
	/**
	 * @param {string} key
	 * @returns {Promise<string | null>}
	 */
	const read = async (key) => {
		try {
			// --get 走完整个配置链（本地、全局、系统），所以作者只在机器范围设过一次的仓库里也能用
			return (await runGit(workspaceRoot, ['config', '--get', key])).trim() || null;
		} catch (e) {
			if (isMissingGit(e)) gitBinaryMissing = true;
			return null;
		}
	};
	return { ok: true, name: await read('user.name'), email: await read('user.email') };
}

/**
 * 告诉 git 谁在提交，对这台机器上的每个仓库都算：和安装指南让人敲的是同一个 `--global`，所以在这里
 * 设的名字在终端里提交时也是它。只写给了的那一项；留空的那一项保持原样。
 * @param {string} workspaceRoot
 * @param {string} name
 * @param {string} email
 * @returns {Promise<GitOpResult>}
 */
export async function gitSetIdentity(workspaceRoot, name, email) {
	if (!workspaceRoot) return { ok: false, error: 'Missing path' };
	if (gitBinaryMissing) return { ok: false, reason: 'no-git' };
	try {
		if (name.trim()) await runGit(workspaceRoot, ['config', '--global', 'user.name', name.trim()]);
		if (email.trim()) await runGit(workspaceRoot, ['config', '--global', 'user.email', email.trim()]);
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) {
			gitBinaryMissing = true;
			return { ok: false, reason: 'no-git' };
		}
		return { ok: false, error: errMsg(e) };
	}
}
