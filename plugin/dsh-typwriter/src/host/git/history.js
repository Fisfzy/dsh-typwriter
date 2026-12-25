// 「源代码管理」面板的历史那一半：版本清单、现在和某个版本差在哪、某个文件在一个版本里的样子，以及
// 写一个版本的两条路——保存版本和还原。和 service.js 分开，共用它的找仓库；两边走同一个启动器。
// 上游 electron/src/git/history/gitHistory.ts 的直译。
import { literal, runGit } from './run.js';
import {
	errMsg,
	folderOnDisk,
	isMissingGit,
	markGitMissing,
	resolveRepoRoot,
	retryLocked
} from './service.js';
import { runWithPathspecs } from './commandLine.js';
import { isOutside } from './repoPaths.js';
import { statusOf } from './statusParse.js';

/** @typedef {import('./types.js').GitReason} GitReason */
/** @typedef {import('./types.js').GitShowResult} GitShowResult */
/** @typedef {import('./types.js').GitOpResult} GitOpResult */
/** @typedef {import('./types.js').GitFileChange} GitFileChange */
/** @typedef {import('./types.js').GitLogEntry} GitLogEntry */
/** @typedef {import('./types.js').GitLogResult} GitLogResult */
/** @typedef {import('./types.js').GitChangesResult} GitChangesResult */
/** @typedef {import('./types.js').GitRestoreResult} GitRestoreResult */
/** @typedef {import('./types.js').GitVersionChangesResult} GitVersionChangesResult */
/** @typedef {import('./repoPaths.js').RepoPaths} RepoPaths */

// ── history ────────────────────────────────────────────────────────────────────

// git 在标题或作者名里不会发出的、仅有的两个字节
const REC = '\x00';
const FIELD = '\x1f';
// 一条消息的第一行和其余部分之间
const BODY = '\x1e';

// 参数这一侧用 git 自己的转义写同样的字节：argv 以 NUL 结尾，字面的 NUL 会让 Node 拒绝启动进程——
// 它在 git 跑起来之前就抛了，每次调用都失败，在面板里读起来就像一个没人提交过的仓库。
const REC_FMT = '%x00';
const FIELD_FMT = '%x1f';
const BODY_FMT = '%x1e';

const FORMAT = `${REC_FMT}%H${FIELD_FMT}%h${FIELD_FMT}%an${FIELD_FMT}%aI${FIELD_FMT}%P${FIELD_FMT}%s${BODY_FMT}%b`;

/**
 * 给测试用：这些分隔符就是它能解析的全部理由
 * @param {string} raw
 * @returns {GitLogEntry[]}
 */
export function parseGitLog(raw) {
	/** @type {GitLogEntry[]} */
	const entries = [];
	for (const chunk of raw.split(REC)) {
		if (!chunk.trim()) continue;
		const [hash, short, author, date, parents, ...rest] = chunk.trim().split(FIELD);
		// 消息放最后，消息里的分隔符挪不动它前面的字段
		const [subject, ...bodyParts] = rest.join(FIELD).split(BODY);
		if (!hash) continue;
		entries.push({
			hash,
			short: short ?? '',
			author: author ?? '',
			date: date ?? '',
			// %P 以空格分隔，根提交是空的
			parentCount: (parents ?? '').trim() ? /** @type {string} */ (parents).trim().split(/\s+/).length : 0,
			subject: (subject ?? '').trim(),
			// 只在有的时候：大多数版本只有一行
			...(bodyParts.join(BODY).trim() ? { body: bodyParts.join(BODY).trim() } : {})
		});
	}
	return entries;
}

/**
 * `--name-status -z`：一个字母，然后一个路径——改名或复制是两个路径，先旧后新——每个都以 NUL 结尾。
 * 仓库相对路径，照 git 打印的样子。用 -z 是因为不带它时 git 会把含引号、反斜杠或制表符的名字
 * 包在引号里转义，之后就对不上任何文件了。
 * @param {string} raw
 * @returns {GitFileChange[]}
 */
export function parseNameStatus(raw) {
	/** @type {GitFileChange[]} */
	const out = [];
	const parts = raw.split('\0');
	for (let i = 0; i < parts.length; ) {
		const code = parts[i++].trim();
		if (!code) continue;
		// R 和 C 带一个相似度（R100），并且点名两个路径
		const letter = code[0].toUpperCase();
		const two = letter === 'R' || letter === 'C';
		const from = two ? parts[i++] : undefined;
		const path = parts[i++];
		if (!path) continue;
		if (letter === 'D') out.push({ path, status: 'D' });
		else if (letter === 'R') out.push({ path, status: 'R', from });
		else if (letter === 'A' || letter === 'C') out.push({ path, status: 'A' });
		else out.push({ path, status: 'M' });
	}
	return out;
}

/**
 * 最新的在前，只看工作区这棵子树。多要一个、不返回——hasMore 就是这么知道的——因为一份被截短的
 * 清单读起来像项目的第一个版本。
 * @param {string} workspaceRoot
 * @param {number} [limit]
 * @returns {Promise<GitLogResult>}
 */
export async function gitLog(workspaceRoot, limit = 100) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const want = Math.max(1, Math.min(limit, 2000));
	try {
		// 仓库相对、正斜杠的；Windows 路径什么都匹配不到，历史悄悄地空着。空表示工作区就是根，
		// 那时加 pathspec 反而会把它收窄。
		const rel = rr.repo.scope;
		const raw = await runGit(rr.repo.root, [
			'log',
			`--max-count=${want + 1}`,
			`--format=${FORMAT}`,
			...(rel ? ['--', ...literal([rel])] : [])
		]);
		const all = parseGitLog(raw);
		return { ok: true, entries: all.slice(0, want), hasMore: all.length > want };
	} catch (e) {
		if (isMissingGit(e)) {
			markGitMissing();
			return { ok: false, reason: 'no-git' };
		}
		// 还没提交过的 HEAD 没有日志，那是正当的空历史，不是失败
		if (/does not have any commits yet|unknown revision|bad revision/i.test(errMsg(e))) return { ok: true, entries: [] };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * `git log -z --format=%x01%H --name-only` → 每个版本的哈希，和这个文件在那一版里的名字，仓库相对。
 * 用 -z，ASCII 之外的名字（一章叫 章.typ）才会原样过来，而不是 git 的八进制转义。没列出名字的版本
 * （合并提交）跳过。
 * @param {string} raw
 * @returns {Map<string, string>}
 */
export function parseFileNames(raw) {
	const out = new Map();
	let hash = '';
	for (const token of raw.split('\0')) {
		if (token.startsWith('\x01')) hash = token.slice(1).trim();
		else if (hash && token.replace(/^\n/, '') && !out.has(hash)) out.set(hash, token.replace(/^\n/, ''));
	}
	return out;
}

/**
 * 一个文件的各个版本，最新的在前，跟着它跨过改名：时间线（VS Code 的 Git History 时间线，
 * `git log --follow -- <file>`）的 git 那一半。
 * @param {string} workspaceRoot
 * @param {string} path
 * @param {number} [limit]
 * @returns {Promise<GitLogResult>}
 */
export async function gitFileLog(workspaceRoot, path, limit = 50) {
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const root = repo.root;
	const [rel] = repo.toGit([path]);
	if (!rel || isOutside(rel)) return { ok: true, entries: [] };
	const [spec] = literal([rel]);
	// 时间线一次要一页，「加载更多」会带着更大的上限再来
	const max = `--max-count=${Math.max(1, Math.min(limit, 2000))}`;
	try {
		const raw = await runGit(root, ['log', '--follow', max, `--format=${FORMAT}`, '--', spec]);
		// --follow 追溯到改名之前，那时文件叫别的名字：每个版本带着它当时的名字，否则对比会去查
		// 一个那一版从来没有过的路径
		const nameAt = parseFileNames(await runGit(root, ['log', '--follow', '-z', max, '--format=%x01%H', '--name-only', '--', spec]));
		return { ok: true, entries: withNamesThen(parseGitLog(raw), nameAt, rel, repo) };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		// 还没提交过的 HEAD，或者 git 从没见过的文件：没有版本，不是失败
		if (/does not have any commits yet|unknown revision|bad revision/i.test(errMsg(e))) return { ok: true, entries: [] };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 每个版本里 `path` 当时的名字（只要不是 `rel`）。git 没列出名字的版本（合并）用的是它前面那个版本的
 * 名字，所以名字从旧到新往后带。
 * @param {GitLogEntry[]} entries
 * @param {Map<string, string>} nameAt
 * @param {string} rel
 * @param {RepoPaths} repo
 * @returns {GitLogEntry[]}
 */
function withNamesThen(entries, nameAt, rel, repo) {
	let then = rel;
	const named = [...entries].reverse().map((e) => {
		then = nameAt.get(e.hash) ?? then;
		return then === rel ? e : { ...e, path: repo.fromGit(then) };
	});
	return named.reverse();
}

/**
 * 现在和某个版本差在哪，不是它当时改了什么：点开每一行都有一份能看的对比。
 * 未跟踪的文件故意不在里面——它们比每个版本都晚。
 * @param {string} workspaceRoot
 * @param {string} hash
 * @returns {Promise<GitChangesResult>}
 */
export async function gitChangesSince(workspaceRoot, hash) {
	if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		const rel = rr.repo.scope;
		// `diff <commit>` 是从提交到工作树，所以字母读作"自从那个版本"：A 是那时没有的文件，D 是之后没了的
		const raw = await runGit(rr.repo.root, ['diff', '--name-status', '-z', hash, ...(rel ? ['--', ...literal([rel])] : [])]);
		// git 从仓库根打印；渲染端只认文件夹里的绝对路径
		return { ok: true, entries: insideFolder(rr.repo, parseNameStatus(raw)) };
	} catch (e) {
		if (isMissingGit(e)) {
			markGitMissing();
			return { ok: false, reason: 'no-git' };
		}
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 从窗口来的一个版本：提交哈希或 HEAD，可以带一步父提交。别的都在到 git 之前就拒绝，尤其是以 '-'
 * 开头的——`git show` 会把它当选项（`--output=<path>` 会写文件）。给测试用。
 * @param {string} ref
 * @returns {boolean}
 */
export function isShowableRef(ref) {
	return /^(HEAD|[0-9a-f]{4,64})(\^[0-9]?|~[0-9]{1,4})?$/i.test(ref);
}

/**
 * 文件在仓库里 `ref` 那一版的内容；那时不存在是 ''
 * @param {RepoPaths} repo
 * @param {string} absPath
 * @param {string} ref
 * @returns {Promise<GitShowResult>}
 */
async function showFile(repo, absPath, ref) {
	try {
		const [rel] = repo.toGit([absPath]);
		const content = await runGit(repo.root, ['show', `${ref}:${rel}`, '--']);
		return { ok: true, hasHead: true, content };
	} catch (e) {
		if (isMissingGit(e)) {
			markGitMissing();
			return { ok: false, hasHead: false, reason: 'no-git' };
		}
		const msg = errMsg(e);
		// 文件在那一版就是不存在：空的基线，不是错误
		if (/exists on disk, but not in|does not exist in|unknown revision|bad revision|invalid object name|ambiguous argument/i.test(msg)) {
			return { ok: true, hasHead: false, content: '' };
		}
		return { ok: false, hasHead: false, error: msg };
	}
}

/**
 * 文件在任意一个提交里的内容，用来把一个版本和现在比
 * @param {string} absPath
 * @param {string} ref
 * @returns {Promise<GitShowResult>}
 */
export async function gitShowAt(absPath, ref) {
	if (!absPath) return { ok: false, hasHead: false, error: 'Missing path' };
	if (!isShowableRef(ref)) return { ok: false, hasHead: false, error: 'Invalid revision' };
	const rr = await resolveRepoRoot(folderOnDisk(absPath));
	if (!rr.repo) return { ok: false, hasHead: false, reason: rr.reason };
	return showFile(rr.repo, absPath, ref);
}

/**
 * git 打印的仓库相对路径，变成绝对路径，只留文件夹里的
 * @param {RepoPaths} repo
 * @param {GitFileChange[]} changes
 * @returns {GitFileChange[]}
 */
function insideFolder(repo, changes) {
	return changes
		.filter((f) => repo.holds(f.path))
		.map((f) => ({ ...f, path: repo.fromGit(f.path), ...(f.from ? { from: repo.fromGit(f.from) } : {}) }));
}

/**
 * 某一个版本自己改了什么，和它前面那一版比：VS Code 和 GitHub 显示的那个提交视图，挨着面板里点开
 * 一个版本的"现在和它差在哪"。合并提交对着它的第一个父提交读，所以列出来的是合并带进来的东西。
 * @param {string} workspaceRoot
 * @param {string} hash
 * @returns {Promise<GitVersionChangesResult>}
 */
export async function gitChangesIn(workspaceRoot, hash) {
	if (!/^[0-9a-f]{4,64}$/i.test(hash)) return { ok: false, error: 'Invalid revision' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	try {
		const rel = rr.repo.scope;
		const scope = rel ? ['--', ...literal([rel])] : [];
		// 带 -q 时没有父提交就什么都不打印、退出码 1，读出来是 ''
		const parent = (await runGit(rr.repo.root, ['rev-parse', '--verify', '-q', `${hash}^1`])).trim() || null;
		const raw = parent
			? await runGit(rr.repo.root, ['diff', '--name-status', '-z', '-M', parent, hash, ...scope])
			: await runGit(rr.repo.root, ['diff-tree', '--root', '-r', '-M', '-z', '--no-commit-id', '--name-status', hash, ...scope]);
		return { ok: true, parent, entries: insideFolder(rr.repo, parseNameStatus(raw)) };
	} catch (e) {
		if (isMissingGit(e)) {
			markGitMissing();
			return { ok: false, reason: 'no-git' };
		}
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 文件在 `ref` 那一版的样子，通过项目文件夹去找，而不是文件自己的位置：文件夹删掉之后的文件，
 * 已经没有目录可以拿来找它的仓库了。
 * @param {string} workspaceRoot
 * @param {string} absPath
 * @param {string} ref
 * @returns {Promise<GitShowResult>}
 */
export async function gitFileAt(workspaceRoot, absPath, ref) {
	if (!absPath) return { ok: false, hasHead: false, error: 'Missing path' };
	if (!isShowableRef(ref)) return { ok: false, hasHead: false, error: 'Invalid revision' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, hasHead: false, reason: rr.reason };
	return showFile(rr.repo, absPath, ref);
}

/** 带着足够耐心（不设超时：可能要跑钩子、gpg）跑在 `cwd` */
const PATIENT = { block: 0 };

/**
 * `git commit` 带 `args`，HEAD 没动就算失败。"没东西可提交"是退出码 1、理由印在 stdout 上、stderr
 * 一个字没有；一个失败的钩子一句话不说也是这样。启动器把这两种都当成成功了——面板说版本已保存。
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<void>}
 */
export async function commitOrFail(cwd, args) {
	const before = await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], PATIENT);
	const said = await retryLocked(() => runGit(cwd, ['commit', ...args], PATIENT));
	if ((await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], PATIENT)) === before) throw new Error(said.trim() || 'git did not commit');
}

/**
 * 大仓库里的一个文件夹提交什么：文件夹里暂存了的，别的都不。在终端里暂存在文件夹外面的文件不在
 * 面板的任何一行里，却照样进了版本；`--only` 把它留在暂存区，原样不动。只在这种文件存在时才用：
 * `--only` 取的是每个文件在磁盘上的样子而不是暂存的样子，而且合并做到一半时 git 会拒绝它。
 * 否则返回 null：索引原样提交，和 VS Code 一样。
 * @param {string} cwd
 * @param {RepoPaths} repo
 * @returns {Promise<string[] | null>}
 */
async function onlyInFolder(cwd, repo) {
	if (!repo.scope) return null;
	// --no-renames：不然改名只按新名字列出来，旧名字还留在暂存区
	const staged = (await runGit(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z'], PATIENT)).split('\0').filter(Boolean);
	// 分法和 status 的行一样（gitStatus），所以版本装的是面板列出来的东西
	const inside = staged.filter((p) => repo.holds(p));
	if (inside.length === staged.length) return null;
	if (!inside.length) throw new Error('nothing to commit in this folder');
	return literal(inside);
}

/**
 * 提交暂存的改动。什么都没暂存、或没配置作者身份时失败。
 * @param {string} workspaceRoot
 * @param {string} message
 * @returns {Promise<GitOpResult>}
 */
export async function gitCommit(workspaceRoot, message) {
	if (!message || !message.trim()) return { ok: false, error: 'A commit message is required' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const root = rr.repo.root;
	try {
		const only = await onlyInFolder(root, rr.repo);
		if (!only) await commitOrFail(root, ['-m', message]);
		else await runWithPathspecs(only, (pathspecArgs) => commitOrFail(root, ['-m', message, '--only', ...pathspecArgs]));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 目标版本和现在之间每个不同的路径，所以目标之后新增的文件也找得到；没有它们，还原会造出一个
 * 从来不存在的版本。仓库相对、正斜杠的，和 gitLog 里一样：反斜杠的绝对 pathspec 什么都匹配不到。
 * --no-renames：不然改名只按新名字列，还原删掉了新文件、却从没把旧的找回来。-z：名字里有引号或
 * 反斜杠时会被打印成带引号的，什么都匹配不到，还原"成功"了而文件原地不动。
 * @param {string} cwd
 * @param {string} hash
 * @param {string[]} where
 * @returns {Promise<GitFileChange[]>}
 */
async function rewrittenBy(cwd, hash, where) {
	return parseNameStatus(await runGit(cwd, ['diff', '--name-status', '--no-renames', '-z', hash, 'HEAD', ...where], PATIENT));
}

/**
 * 还原会覆盖的没提交的工作，以及文件夹里暂存了的任何东西——它的提交会把这些一起带走。别的文件里的
 * 工作保持不提交：一个为了留在这台电脑上而没勾的文件，不必为了还原能进行而非得先提交（仓库相对）
 * @param {string} cwd
 * @param {RepoPaths} repo
 * @param {GitFileChange[]} changed
 * @returns {Promise<string[]>}
 */
async function restoreBlockers(cwd, repo, changed) {
	const rewritten = new Set(changed.map((c) => c.path));
	const status = (await statusOf(cwd, ['--untracked-files=no'], PATIENT)).files;
	return status.filter((f) => rewritten.has(f.path) || (f.index !== ' ' && f.index !== '?' && repo.holds(f.path))).map((f) => f.path);
}

/**
 * 还原到 `hash` 之前，窗口必须先存成版本的东西（绝对路径）
 * @param {string} workspaceRoot
 * @param {string} hash
 * @returns {Promise<GitOpResult & { files?: string[] }>}
 */
export async function gitRestoreInTheWay(workspaceRoot, hash) {
	if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	try {
		const where = repo.scope ? ['--', ...literal([repo.scope])] : [];
		const blocked = await restoreBlockers(repo.root, repo, await rewrittenBy(repo.root, hash, where));
		return { ok: true, files: blocked.map((rel) => repo.fromGit(rel)) };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 把工作区退回 `hash`，做法是把那个版本向前写成一个新提交：还原本身是一条普通的历史，还原它上面
 * 那一条就能撤销它。任何东西都不会被倒带抹掉，也不涉及 reset。
 *
 * 工作树里有没提交的改动时拒绝：覆盖没提交的工作是这件事唯一可能丢东西的方式，git 也还不回来，
 * 所以调用方要先存一个版本。
 *
 * 失败时 `untracked`：现在不在任何版本里的文件（新文件，或 .gitignore 留在外的），而还原会拿那一版
 * 的副本把它们换掉：绝对路径。宁可拒绝也不覆盖，git 还不回它们。`failure: 'same'`：文件已经是那个
 * 版本的样子，没什么可还原的。
 * @param {string} workspaceRoot
 * @param {string} hash
 * @param {string} message
 * @returns {Promise<GitRestoreResult>}
 */
export async function gitRestore(workspaceRoot, hash, message) {
	if (!isShowableRef(hash)) return { ok: false, error: 'Invalid revision' };
	if (!message || !message.trim()) return { ok: false, error: 'A message is required' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	const cwd = repo.root;
	try {
		const where = repo.scope ? ['--', ...literal([repo.scope])] : [];
		const changed = await rewrittenBy(cwd, hash, where);
		if (!changed.length) return { ok: false, failure: 'same', error: 'That version matches the current one.' };
		const blocked = await restoreBlockers(cwd, repo, changed);
		if (blocked.length) return { ok: false, error: 'Save a version first: there are unsaved changes.' };

		// 一个 git 现在没跟踪的文件，名字却是那个版本有的：checkout 会一声不响地把它换掉。上面的脏检查
		// 故意不管新文件；被忽略的文件也是作者的（notes.txt，进过版本、现在在 .gitignore 里），
		// git 把它们分开列。
		const listed = await Promise.all(
			[[], ['--ignored']].map((opt) => runGit(cwd, ['ls-files', '--others', ...opt, '--exclude-standard', '-z', ...where], PATIENT))
		);
		const untracked = new Set(listed.join('').split('\0'));
		const inTheWay = changed.map((c) => c.path).filter((rel) => untracked.has(rel));
		if (inTheWay.length) {
			return {
				ok: false,
				untracked: inTheWay.map((rel) => repo.fromGit(rel)),
				error: `Restoring would replace new files that are in no version: ${inTheWay.join(', ')}`
			};
		}

		/** @type {GitFileChange[]} */
		const done = [];
		try {
			for (const c of changed) {
				done.push(c);
				// A（从目标比到现在）：之后加的，还原就是把它们去掉。从两个版本读出来，而不是从 checkout
				// 为什么失败去猜：一个跑不起来的过滤器（Git LFS 下载）、或一个 Windows 嫌太长的名字，都曾被
				// 当成"那一版里没有"，于是文件被删了、删除还被存成了还原。
				const [spec] = literal([c.path]);
				if (c.status === 'A') await retryLocked(() => runGit(cwd, ['rm', '-q', '-f', '--ignore-unmatch', '--', spec], PATIENT));
				else await retryLocked(() => runGit(cwd, ['checkout', hash, '--', spec], PATIENT));
			}
		} catch (e) {
			await undoRestore(cwd, done);
			throw e;
		}
		// 和保存版本一样：文件夹外面暂存了的还在暂存区，不进这个版本
		const only = await onlyInFolder(cwd, repo);
		if (!only) await commitOrFail(cwd, ['-m', message]);
		else await runWithPathspecs(only, (pathspecArgs) => commitOrFail(cwd, ['-m', message, '--only', ...pathspecArgs]));
		return { ok: true };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 做到一半失败的还原，按最后一个版本的样子放回去：一个版本的一半加另一个版本的一半，是一个从来
 * 没存在过的版本。git 能还的都还；还不了的留给面板当改动显示。
 * @param {string} cwd
 * @param {GitFileChange[]} done
 * @returns {Promise<void>}
 */
async function undoRestore(cwd, done) {
	// 一个一个来：checkout 在第一个写不下去的文件那里就停了，其余的会留着
	for (const c of done) {
		const [spec] = literal([c.path]);
		// D：目标里有、现在没有，所以是被带进来的，原来那里什么都没有（见 inTheWay）
		const undo = c.status === 'D' ? ['rm', '-q', '-f', '--ignore-unmatch', '--', spec] : ['checkout', 'HEAD', '--', spec];
		await runGit(cwd, undo, PATIENT).catch(() => undefined);
	}
}
