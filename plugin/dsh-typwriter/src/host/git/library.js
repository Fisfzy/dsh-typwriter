// 论文库 ↔ 远端库绑定与对齐。绑定记录只存在 join(home, 'libraries.json')，论文目录里只会在
// 首次 init 且原本没有时补一个 .gitignore；解绑只删记录，不动本地 .git、远端或 origin 配置。
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runGit, verifyRef } from './run.js';
import {
	errMsg,
	gitInit,
	gitStage,
	gitStatus,
	isMissingGit,
	isUnmerged,
	resolveRepoRoot,
	retryLocked,
	upstreamExists
} from './service.js';
import {
	aheadBehind,
	classifyPushError,
	gitAddRemote,
	gitPublish,
	gitPush,
	gitRemotes,
	gitSync,
	isRemoteUrl,
	mergeBlockers,
	mergeInProgress,
	mergeMessage,
	netGit,
	outputOf,
	upstreamOf
} from './remote.js';
import { gitCommit } from './history.js';
import { GITEE, GITHUB, githubClientId, signedInAs, withRemoteCredentials } from './publish.js';
import { hostOf } from './credentials.js';

const DEFAULT_GITIGNORE = [
	'*.pdf',
	'*.aux',
	'*.log',
	'*.out',
	'*.toc',
	'*.synctex.gz',
	'*.synctex(busy)',
	'.DS_Store',
	'.texpile/',
	''
].join('\n');

const text = (/** @type {unknown} */ s) => (typeof s === 'string' ? s.trim() : '');

function normalizeAbs(root) {
	return resolve(String(root));
}

function storeKey(absRoot) {
	return process.platform === 'win32' ? absRoot.toLowerCase() : absRoot;
}

function hostOfUrl(url) {
	const direct = hostOf(url);
	if (direct) return direct;
	const m = /^(?:ssh|git):\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url);
	return m ? m[1].toLowerCase() : null;
}

function platformOf(url) {
	const host = hostOfUrl(url);
	if (host === GITHUB) return { platform: 'github', host };
	if (host === GITEE) return { platform: 'gitee', host };
	return { platform: 'other', host };
}

function failureMessage(r, fallback) {
	if (r?.error && String(r.error).trim()) return String(r.error).trim();
	switch (r?.failure || r?.reason) {
		case 'no-upstream':
			return '当前分支还没有跟踪远程分支，请先推送到 origin 建立跟踪';
		case 'dirty':
			return '本地有未提交的改动挡在合并前面，请先提交（或用「提交并同步」）后再试';
		case 'conflict':
			return '合并与远程版本产生冲突，请先解决冲突后再同步';
		case 'auth':
			return '远程拒绝了登录凭据，请检查账号或令牌是否有权限';
		case 'rejected':
			return '远程有新的提交，推送被拒绝：请先拉取合并远程改动';
		case 'not-a-repo':
			return '当前目录不是 git 仓库，请先绑定或初始化';
		default:
			return fallback || 'Git 操作失败';
	}
}

async function isSafeBranch(root, name) {
	if (!name || name.startsWith('-') || /[\s~^:?*[\\\0]/.test(name) || name.includes('..')) return false;
	try {
		await runGit(root, ['check-ref-format', '--branch', name]);
		return true;
	} catch {
		return false;
	}
}

/**
 * @param {{ home: string, getSettings?: () => Promise<any>, getActiveRoot?: () => Promise<string | null> | string | null, emit?: (channel: string, payload: any) => void }} deps
 */
export function createLibraryChannels({ home, getSettings, getActiveRoot, emit }) {
	const file = join(home, 'libraries.json');
	/** 串行化同一实例的读改写，避免并发覆盖 libraries.json */
	let queue = Promise.resolve();

	function locked(run) {
		const next = queue.then(run, run);
		queue = next.then(
			() => undefined,
			() => undefined
		);
		return next;
	}

	async function readStore() {
		try {
			const parsed = JSON.parse(await readFile(file, 'utf8'));
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	}

	async function writeStore(store) {
		await mkdir(home, { recursive: true });
		const tmp = join(home, `.libraries.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
		try {
			await writeFile(tmp, JSON.stringify(store, null, 2), 'utf8');
			await rename(tmp, file);
		} catch (e) {
			await rm(tmp, { force: true }).catch(() => {});
			throw e;
		}
	}

	function safeEmit(channel, payload) {
		try {
			if (typeof emit === 'function') emit(channel, payload);
		} catch {
			// 通知回调出错不影响 git 结果
		}
	}

	async function resolveRoot(rootOrNull) {
		let root = text(rootOrNull);
		if (!root && typeof getActiveRoot === 'function') {
			try {
				root = text(await getActiveRoot());
			} catch {
				root = '';
			}
		}
		return root ? normalizeAbs(root) : '';
	}

	async function localAheadBehind(root) {
		try {
			const [a, b] = (await runGit(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).trim().split(/\s+/);
			if (a === undefined || b === undefined) return {};
			return { ahead: Number(a) || 0, behind: Number(b) || 0 };
		} catch {
			return {};
		}
	}

	async function repoSummary(root) {
		const st = await gitStatus(root).catch(() => ({ ok: false }));
		if (!st.ok) return { isRepo: false };
		const rr = await resolveRepoRoot(root).catch(() => ({ repo: null }));
		const entries = Array.isArray(st.entries) ? st.entries : [];
		const branch =
			st.branch || (await runGit(root, ['branch', '--show-current']).catch(() => '')).trim() || null;
		const rem = await gitRemotes(root).catch(() => null);
		return {
			isRepo: true,
			repoRoot: st.repoRoot || rr.repo?.root || root,
			branch,
			upstream: st.tracking || null,
			ahead: Number(st.ahead) || 0,
			behind: Number(st.behind) || 0,
			dirtyCount: entries.length,
			hasConflicts: entries.some((e) => isUnmerged(e.x, e.y)),
			remotes: rem && Array.isArray(rem.remotes) ? rem.remotes.map((r) => ({ name: r.name, url: r.url })) : []
		};
	}

	async function accountSummary() {
		const [gh, gt] = await Promise.all([
			signedInAs(GITHUB).catch(() => null),
			signedInAs(GITEE).catch(() => null)
		]);
		return { github: gh?.username || null, gitee: gt?.username || null };
	}

	async function buildOverview(rootOrNull) {
		try {
			const root = await resolveRoot(rootOrNull);
			let settings = {};
			try {
				settings = (await getSettings?.()) || {};
			} catch {
				settings = {};
			}
			const store = await readStore();
			const binding = root ? store[storeKey(root)] || null : null;
			const [repo, account] = await Promise.all([
				root ? repoSummary(root) : Promise.resolve({ isRepo: false }),
				accountSummary()
			]);
			return {
				ok: true,
				root: root || null,
				binding,
				repo,
				account,
				oauth: { clientIdConfigured: !!githubClientId(settings) }
			};
		} catch (e) {
			return { ok: false, error: errMsg(e) };
		}
	}

	async function doBind(opts) {
		try {
			const o = opts && typeof opts === 'object' ? opts : {};
			const root = await resolveRoot(o.root);
			if (!root) return { ok: false, error: '缺少要绑定的本地目录（root）' };
			let info;
			try {
				info = await stat(root);
			} catch {
				return { ok: false, error: `目录不存在：${root}` };
			}
			if (!info.isDirectory()) return { ok: false, error: `不是目录：${root}` };

			const url = text(o.url);
			if (!isRemoteUrl(url)) return { ok: false, error: '远程仓库地址无效（不能为空、以 - 开头或含空白字符）' };

			// 用实时 git rev-parse 判断是否已是工作树，避免仓库根缓存残留（如外部删过 .git）跳过 init
			const insideRepo = await runGit(root, ['rev-parse', '--git-dir']).then(() => true).catch(() => false);
			if (!insideRepo) {
				if (o.init === false) return { ok: false, error: '该目录还不是 git 仓库（init 为 false，未执行初始化）' };
				const inited = await gitInit(root);
				if (!inited.ok) return { ok: false, error: failureMessage(inited, 'git init 失败') };
			}

			const ignorePath = join(root, '.gitignore');
			if (!existsSync(ignorePath)) await writeFile(ignorePath, DEFAULT_GITIGNORE, 'utf8');

			const existingRemotes = await gitRemotes(root);
			if (existingRemotes.ok && Array.isArray(existingRemotes.remotes) && existingRemotes.remotes.some((r) => r.name === 'origin')) {
				await runGit(root, ['remote', 'set-url', 'origin', url]);
			} else {
				const added = await gitAddRemote(root, 'origin', url);
				if (!added.ok) return { ok: false, error: failureMessage(added, '添加 origin 远程失败') };
			}

			const wantBranch = text(o.branch);
			if (wantBranch) {
				if (!(await isSafeBranch(root, wantBranch))) return { ok: false, error: `分支名无效：${wantBranch}` };
				try {
					await runGit(root, ['switch', '--', wantBranch], { block: 0 });
				} catch (e1) {
					const exists = await verifyRef(root, `refs/heads/${wantBranch}`).catch(() => 'unknown');
					if (exists) return { ok: false, error: errMsg(e1) };
					try {
						await runGit(root, ['checkout', '-B', wantBranch], { block: 0 });
					} catch (e) {
						return { ok: false, error: errMsg(e) };
					}
				}
			}

			const branch =
				(await runGit(root, ['branch', '--show-current']).catch(() => '')).trim() || wantBranch || 'main';
			const key = storeKey(root);
			const prev = (await readStore())[key];
			const now = new Date().toISOString();
			const binding = {
				root,
				url,
				branch,
				...platformOf(url),
				boundAt: prev?.boundAt || now,
				lastSyncAt: prev?.lastSyncAt ?? null
			};
			await locked(async () => {
				const store = await readStore();
				store[key] = binding;
				await writeStore(store);
			});
			safeEmit('git:repoChanged', { root });
			return { ok: true, binding };
		} catch (e) {
			return { ok: false, error: errMsg(e) };
		}
	}

	async function doUnbind(rootOrNull) {
		try {
			const root = await resolveRoot(rootOrNull);
			if (root) {
				await locked(async () => {
					const store = await readStore();
					delete store[storeKey(root)];
					await writeStore(store);
				});
			}
			safeEmit('git:repoChanged', { root: root || null });
			return { ok: true };
		} catch (e) {
			return { ok: false, error: errMsg(e) };
		}
	}

	/** 只拉取并合并 @{u}，不推送；不覆盖挡路的本地未提交改动，冲突保留现场并如实报告 */
	async function pullOnly(root, auth, message) {
		const g = netGit(root, auth);
		const status = await g.status();
		if (!status.current || status.detached) {
			return { ok: false, failure: 'other', error: '当前不在一个分支上，无法拉取合并' };
		}
		const up = await upstreamOf(g, status.current);
		if (!up) return { ok: false, failure: 'no-upstream', error: failureMessage({ failure: 'no-upstream' }) };
		await g.raw(['fetch', '--prune', '--', up.remote]);
		if (!(await upstreamExists(root))) {
			return { ok: false, failure: 'no-upstream', error: '跟踪的远程分支已不存在' };
		}
		const [ahead, behind] = await aheadBehind(g);
		if (behind === 0) return { ok: true, ahead, behind: 0 };

		const blockers = await mergeBlockers(g, '@{u}');
		if (blockers.length) {
			return {
				ok: false,
				failure: 'dirty',
				hasConflicts: false,
				files: blockers,
				error: `以下文件有未提交的改动会被拉取覆盖，请先提交或保存它们：${blockers.join(', ')}`
			};
		}

		const msg = await outputOf(retryLocked(() => g.raw(['merge', '--no-edit', ...mergeMessage(message), '@{u}'])));
		const conflicted = (await g.status()).conflicted || [];
		if ((await mergeInProgress(g)) || conflicted.length) {
			return {
				ok: false,
				failure: 'conflict',
				hasConflicts: true,
				files: conflicted,
				error: msg.trim() || '拉取合并产生冲突，请解决冲突并提交后再同步'
			};
		}
		if (/would be overwritten/i.test(msg)) {
			return {
				ok: false,
				failure: 'dirty',
				hasConflicts: false,
				error: `未提交或未跟踪的文件会被合并覆盖，请先提交或移开：\n${msg.trim()}`
			};
		}
		const [afterAhead, afterBehind] = await aheadBehind(g);
		if (afterBehind > 0) return { ok: false, failure: 'other', hasConflicts: false, error: msg.trim() || '合并未能完成' };
		return { ok: true, ahead: afterAhead, behind: 0, merged: true };
	}

	async function runSyncMode(root, opts) {
		const mode = opts.mode || 'sync';
		if (!['sync', 'pull', 'push', 'commitAndSync'].includes(mode)) {
			return { ok: false, error: `未知的同步模式：${mode}` };
		}
		const rr = await resolveRepoRoot(root);
		if (!rr.repo) return { ok: false, reason: rr.reason || 'not-a-repo', error: '当前目录不是 git 仓库' };
		const cwd = rr.repo.root;

		return withRemoteCredentials(cwd, async (auth) => {
			if (mode === 'push') {
				const r = (await upstreamExists(cwd)) ? await gitPush(cwd, auth) : await gitPublish(cwd, 'origin', auth);
				return r.ok ? { ...r, ...(await localAheadBehind(cwd)) } : { ...r, error: failureMessage(r, '推送失败') };
			}
			if (mode === 'pull') {
				try {
					const r = await pullOnly(cwd, auth, opts.message);
					return { ...r, ...(await localAheadBehind(cwd)), ...(r.ok ? { behind: 0 } : {}) };
				} catch (e) {
					if (isMissingGit(e)) return { ok: false, reason: 'no-git', error: errMsg(e) };
					const msg = errMsg(e);
					return { ok: false, failure: classifyPushError(msg), error: msg };
				}
			}

			let commitInfo = {};
			if (mode === 'commitAndSync') {
				const staged = await gitStage(cwd, []);
				if (!staged.ok) return { ok: false, error: failureMessage(staged, '暂存改动失败') };
				const message = text(opts.message) || `Typwriter 自动保存 ${new Date().toISOString()}`;
				const committed = await gitCommit(cwd, message);
				if (!committed.ok) {
					const st = await gitStatus(cwd).catch(() => null);
					const clean = st?.ok && Array.isArray(st.entries) && st.entries.length === 0;
					const nothingToCommit = /nothing to commit|nothing added to commit|no changes added to commit/i.test(
						String(committed.error || '')
					);
					if (!clean && !nothingToCommit) {
						return { ok: false, error: committed.error || '提交失败' };
					}
					commitInfo = { commitSkipped: true };
				} else {
					commitInfo = { committed: true };
				}
			}

			// mode === 'sync' 或 commitAndSync 的后半段：分支尚无 upstream 时先发布到 origin 建立跟踪
			if (!(await upstreamExists(cwd))) {
				const r = await gitPublish(cwd, 'origin', auth);
				if (!r.ok) return { ...r, error: failureMessage(r, '首次发布失败') };
				return { ...r, ...commitInfo, published: true, ...(await localAheadBehind(cwd)) };
			}
			const r = await gitSync(cwd, text(opts.message), auth);
			if (!r.ok) return { ...r, error: failureMessage(r, '同步失败'), hasConflicts: r.failure === 'conflict' };
			return { ...r, ...commitInfo, ...(await localAheadBehind(cwd)) };
		});
	}

	async function doSync(opts) {
		try {
			const o = opts && typeof opts === 'object' ? opts : {};
			const root = await resolveRoot(o.root);
			if (!root) return { ok: false, error: '缺少要同步的本地目录（root）' };
			const r = await runSyncMode(root, o);
			if (r && r.ok) {
				const key = storeKey(root);
				const now = new Date().toISOString();
				await locked(async () => {
					const store = await readStore();
					if (store[key]) {
						store[key] = { ...store[key], lastSyncAt: now };
						await writeStore(store);
					}
				});
				safeEmit('git:repoChanged', { root });
			}
			return r && typeof r === 'object' ? r : { ok: false, error: '同步失败' };
		} catch (e) {
			return { ok: false, error: errMsg(e) };
		}
	}

	return {
		'gitlib:overview': buildOverview,
		'gitlib:bind': doBind,
		'gitlib:unbind': doUnbind,
		'gitlib:sync': doSync
	};
}
