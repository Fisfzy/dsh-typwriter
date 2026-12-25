// 克隆一个项目地址到 <parent>/<name>：上游 electron/src/git/remote/gitClone.ts 的纯 Node 版。
// 不带 simple-git，直接 spawn 系统 git，解析 stderr 里的进度百分比，支持 AbortSignal 取消并清掉半成品目录。
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { gitEnv, runGit } from './run.js';
import { errMsg, isMissingGit } from './service.js';
import { classifyPushError, isRemoteUrl, netEnv } from './remote.js';

const NOT_FOUND_RE = /repository not found|does not appear to be a git repository|returned error: 404|not found|does not exist/i;
const CHECKOUT_FAILED_RE = /clone succeeded, but checkout failed/i;
const HELPER_FROM_FILE = `!f() { test "$1" = get && cat "$TYPWRITER_GIT_CREDENTIAL"; }; f`;

/**
 * 分类克隆失败原因（与上游 classifyCloneError 一致）
 * @param {string} message
 * @returns {'exists' | 'not-found' | 'invalid' | 'auth' | 'network' | 'cancelled' | 'checkout' | 'other'}
 */
export function classifyCloneError(message) {
	const push = classifyPushError(message);
	if (push === 'auth') return 'auth';
	if (push === 'forbidden') return 'not-found';
	if (NOT_FOUND_RE.test(message)) return 'not-found';
	return push === 'network' ? 'network' : 'other';
}

/**
 * 一个文件夹名，不是路径
 * @param {string} name
 */
export function isFolderName(name) {
	const s = String(name ?? '');
	const refused = [...s].some((c) => c.charCodeAt(0) < 32 || '/\\:*?"<>|'.includes(c));
	return !!s && s === s.trim() && !refused && s !== '.' && s !== '..';
}

/**
 * @param {string} dir
 */
async function occupied(dir) {
	try {
		return (await readdir(dir)).length > 0;
	} catch {
		return false;
	}
}

/**
 * 仓库文件已经检出了（可能只是 submodule 没拉下来）
 * @param {string} dir
 */
async function checkedOut(dir) {
	try {
		const head = (await runGit(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).trim();
		return head !== '' && (await occupied(join(dir, '.git')));
	} catch {
		return false;
	}
}

/**
 * 杀掉克隆进程及其子进程（Windows 上 git 会再起子进程跑传输）
 * @param {import('node:child_process').ChildProcess} child
 */
function killTree(child) {
	if (!child.pid || child.exitCode !== null) return;
	if (process.platform === 'win32') {
		try {
			const tk = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
			tk.on('error', () => {});
		} catch {
			/* fall through to child.kill */
		}
	}
	try {
		child.kill('SIGKILL');
	} catch {
		/* already gone */
	}
}

/**
 * 解析 stderr 的一段内容，产出 { stage, percent }
 * @param {string} chunk
 * @param {(p: { stage: string, percent: number }) => void} emit
 */
export function parseProgressChunk(chunk, emit) {
	const re = /([A-Za-z][A-Za-z ]*?):\s*(\d+)%/g;
	let m;
	let last = null;
	while ((m = re.exec(chunk))) last = m;
	if (!last) return;
	const percent = Math.max(0, Math.min(100, Number(last[2])));
	const stage = last[1].trim().toLowerCase().split(' ', 1)[0] || 'unknown';
	emit({ stage, percent });
}

/**
 * @param {string} url
 * @param {string} parent
 * @param {string} name
 * @param {import('./types.js').GitAuthEnv} [auth]
 * @param {(p: { stage: string, percent: number }) => void} [onProgress]
 * @param {AbortSignal} [signal]
 * @param {{ shallow?: boolean, spawnImpl?: typeof spawn }} [opts]
 * @returns {Promise<{ ok: boolean, reason?: 'no-git', failure?: string, error?: string, path?: string, submodules?: string }>}
 */
export async function gitClone(url, parent, name, auth = {}, onProgress, signal, opts = {}) {
	const rawUrl = typeof url === 'string' ? url : '';
	const parentDir = typeof parent === 'string' ? parent : '';
	if (!isRemoteUrl(rawUrl) || !isFolderName(name) || !isAbsolute(parentDir)) return { ok: false, failure: 'invalid' };
	try {
		if (!(await stat(parentDir)).isDirectory()) return { ok: false, failure: 'invalid' };
		await access(parentDir, constants.W_OK);
	} catch {
		return { ok: false, failure: 'invalid' };
	}
	const target = join(parentDir, String(name));
	if (await occupied(target)) return { ok: false, failure: 'exists', path: target };
	if (signal?.aborted) return { ok: false, failure: 'cancelled' };

	const spawnFn = opts.spawnImpl || spawn;
	const depth = opts.shallow ? ['--depth', '1', '--shallow-submodules'] : [];
	const helper = auth.TYPWRITER_GIT_CREDENTIAL ? ['-c', `credential.helper=${HELPER_FROM_FILE}`] : [];
	const args = [
		'-c',
		'core.quotePath=false',
		'-c',
		'core.fsmonitor=false',
		...helper,
		'clone',
		'--progress',
		'--recurse-submodules',
		...depth,
		'--',
		rawUrl.trim(),
		target
	];

	return new Promise((resolve) => {
		/** @type {import('node:child_process').ChildProcess | null} */
		let child = null;
		let out = '';
		let err = '';
		let tail = '';
		let settled = false;
		let killTimer = null;

		const cleanupSignal = () => {
			signal?.removeEventListener('abort', onAbort);
			if (killTimer) clearTimeout(killTimer);
		};
		const finish = async (fn) => {
			if (settled) return;
			settled = true;
			cleanupSignal();
			try {
				resolve(await fn());
			} catch (e) {
				resolve({ ok: false, failure: 'other', error: errMsg(e) });
			}
		};
		const onAbort = () => {
			if (child) killTree(child);
			killTimer = setTimeout(() => {
				if (!settled) void finish(async () => {
					await rm(target, { recursive: true, force: true }).catch(() => {});
					return { ok: false, failure: 'cancelled' };
				});
			}, 5000);
			killTimer.unref?.();
		};

		try {
			child = spawnFn('git', args, { cwd: parentDir, env: gitEnv(netEnv(auth)), windowsHide: true });
		} catch (e) {
			if (isMissingGit(e)) return void finish(async () => ({ ok: false, reason: 'no-git' }));
			return void finish(async () => ({ ok: false, failure: 'other', error: errMsg(e) }));
		}

		signal?.addEventListener('abort', onAbort, { once: true });
		child.stdin?.end();
		child.stdout?.on('data', (b) => {
			out = (out + b.toString('utf8')).slice(-65536);
		});
		child.stderr?.on('data', (b) => {
			const s = b.toString('utf8');
			err = (err + s).slice(-65536);
			if (onProgress) {
				const parts = (tail + s).split(/[\r\n]+/);
				tail = parts.pop() ?? '';
				for (const line of parts) parseProgressChunk(line, onProgress);
				parseProgressChunk(tail, onProgress);
			}
		});
		child.on('error', (e) => {
			void finish(async () => {
				await rm(target, { recursive: true, force: true }).catch(() => {});
				if (signal?.aborted) return { ok: false, failure: 'cancelled' };
				if (isMissingGit(e)) return { ok: false, reason: 'no-git' };
				return { ok: false, failure: classifyCloneError(e.message), error: e.message };
			});
		});
		child.on('close', (code) => {
			void finish(async () => {
				if (signal?.aborted) {
					await rm(target, { recursive: true, force: true }).catch(() => {});
					return { ok: false, failure: 'cancelled' };
				}
				if (code === 0) return { ok: true, path: target };
				const msg = (out + err).trim() || `git clone exited with ${code}`;
				if (CHECKOUT_FAILED_RE.test(msg)) {
					await rm(target, { recursive: true, force: true }).catch(() => {});
					return { ok: false, failure: 'checkout', error: msg };
				}
				if (await checkedOut(target)) return { ok: true, path: target, submodules: msg };
				await rm(target, { recursive: true, force: true }).catch(() => {});
				return { ok: false, failure: classifyCloneError(msg), error: msg };
			});
		});
	});
}
