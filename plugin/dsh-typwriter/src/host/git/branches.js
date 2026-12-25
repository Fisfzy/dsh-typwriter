// 分支列表与切换：上游 electron/src/git/history/gitBranches.ts 的纯 Node 版（simple-git → runGit）。
import { runGit } from './run.js';
import { errMsg, gitDirsOf, isMissingGit, operationIn, resolveRepoRoot, retryLocked } from './service.js';
import { OVERWRITE_RE, parseBlockingFiles } from './remote.js';

const SEP = '\x1f';

/**
 * for-each-ref 行（短名、上游、日期）→ 分支对象
 * @param {string} raw
 */
export function parseRefs(raw) {
	const local = [];
	for (const line of raw.split('\n')) {
		const [short, upstream, date] = line.replace(/\r$/, '').split(SEP);
		if (short) local.push({ name: short, upstream: upstream || null, date: date ?? '' });
	}
	return local;
}

/**
 * 只在远程的分支：排除 origin/HEAD 这类 symref，以及已有本地分支跟踪的
 * @param {string} raw
 * @param {{ upstream: string | null }[]} local
 */
export function remoteOnly(raw, local) {
	const followed = new Set(local.map((b) => b.upstream));
	return parseRefs(raw)
		.filter((b) => !b.upstream && !followed.has(b.name))
		.map((b) => ({ ...b, upstream: null }));
}

/**
 * @param {string} workspaceRoot
 */
export async function gitBranches(workspaceRoot) {
	if (!workspaceRoot || typeof workspaceRoot !== 'string') return { ok: false, reason: 'not-a-repo' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason, ...(rr.unsafe ? { unsafe: rr.unsafe } : {}) };
	const root = rr.repo.root;
	try {
		const refs = (field, prefix) =>
			runGit(root, [
				'for-each-ref',
				'--sort=-committerdate',
				`--format=%(refname:lstrip=2)${SEP}%(${field})${SEP}%(committerdate:iso-strict)`,
				prefix
			]);
		const local = parseRefs(await refs('upstream:lstrip=2', 'refs/heads'));
		const remote = remoteOnly(await refs('symref', 'refs/remotes'), local);
		const current = (await runGit(root, ['symbolic-ref', '-q', 'HEAD'])).trim().replace(/^refs\/heads\//, '') || null;
		return { ok: true, current, local, remote };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		return { ok: false, error: errMsg(e) };
	}
}

/**
 * 切到本地分支，或只在远程的分支（建跟踪它的本地分支）
 * @param {string} workspaceRoot
 * @param {string} name
 */
export async function gitSwitch(workspaceRoot, name) {
	if (!workspaceRoot || typeof workspaceRoot !== 'string') return { ok: false, reason: 'not-a-repo' };
	if (typeof name !== 'string' || !name.trim() || name.startsWith('-')) return { ok: false, failure: 'missing' };
	const rr = await resolveRepoRoot(workspaceRoot);
	if (!rr.repo) return { ok: false, reason: rr.reason };
	const repo = rr.repo;
	try {
		if (operationIn((await gitDirsOf(repo.root)).gitDir)) return { ok: false, failure: 'busy' };
		const local = parseRefs(
			await runGit(repo.root, ['for-each-ref', `--format=%(refname:lstrip=2)${SEP}%(upstream:lstrip=2)`, 'refs/heads'])
		);
		const opts = { block: 0 };
		if (local.some((b) => b.name === name)) {
			await retryLocked(() => runGit(repo.root, ['switch', '--', name], opts));
		} else {
			const remote = (await runGit(repo.root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/remotes']))
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean);
			if (!remote.includes(name)) return { ok: false, failure: 'missing' };
			const follower = local.find((b) => b.upstream === name)?.name;
			await retryLocked(() =>
				runGit(repo.root, follower ? ['switch', '--', follower] : ['switch', '--track', '--', name], opts)
			);
		}
		const branch = (await runGit(repo.root, ['symbolic-ref', '-q', 'HEAD'])).trim().replace(/^refs\/heads\//, '');
		return { ok: true, branch };
	} catch (e) {
		if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
		const msg = errMsg(e);
		if (OVERWRITE_RE.test(msg))
			return { ok: false, failure: 'dirty', files: parseBlockingFiles(msg).map((p) => repo.fromGit(p)), error: msg };
		return { ok: false, error: msg };
	}
}
