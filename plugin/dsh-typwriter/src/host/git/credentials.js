// 凭据的存放。次序和上游一样：git 自己的 helper 先（系统凭据管理器、gh auth、钥匙串——`git credential fill`），
// 我们替作者存的令牌后（Gitee 的私人令牌、GitHub 设备码登录换来的访问令牌）。存下来的令牌交给 git 的
// helper 记住（有就存在那儿，之后推送直接用），也存进我们自己的库：没有 helper 的机器上，联网命令会挂一个
// 读它的内联 helper（remote.js）。
// 库里的内容按平台封存：Windows 用 DPAPI（只有这个 Windows 用户能解），macOS 进钥匙串，其它系统是
// 仅本人可读的明文文件。
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { dshHome } from '../state.js';
import { runGit } from './run.js';
import { gitCredentialFill, gitCredentialVerdict } from './remote.js';

/** @typedef {import('./types.js').GitAuthEnv} GitAuthEnv */

/**
 * 一个主机的登录：username 是 git 问 "Username for" 时的答案，password 是令牌
 * @typedef {object} SignIn
 * @property {string} username
 * @property {string} password
 * @property {number} [expiresAt] 令牌什么时候失效，毫秒时间戳；不失效的没有这一项
 */

/**
 * 一个 host 一个值的库
 * @typedef {object} Vault
 * @property {(host: string) => Promise<string | null>} get 没有是 null
 * @property {(host: string, value: string) => Promise<void>} set
 * @property {(host: string) => Promise<void>} delete
 */

/**
 * 一个把明文封存、解开的办法
 * @typedef {object} Sealer
 * @property {(plain: string) => Promise<string>} seal
 * @property {(sealed: string) => Promise<string | null>} unseal 解不开是 null：别的用户的钥匙串，或者它被重置过
 */

const SERVICE = 'typwriter-git';

// 读过、写过的都记在这儿：封存一次要调一个外部程序，不该每次同步都来一遍
/** @type {Map<string, SignIn>} */
const memory = new Map();

/** 当前进程默认的库 */
let vault = null;

/**
 * git 的凭据协议里一个登录的拼法
 * @param {string} host
 * @param {SignIn} signIn
 * @returns {GitCredential}
 */
const forGit = (host, signIn) => ({ protocol: 'https', host, ...signIn });

/**
 * 这个平台上该用的那个库
 * @param {string} [dir] 文件库所在的目录；默认是插件在 DSH 家目录里的那一格
 * @param {NodeJS.Platform} [platform]
 * @returns {Vault}
 */
export function defaultVault(dir = join(dshHome(), 'typwriter'), platform = process.platform) {
	const file = join(dir, 'git-signins.json');
	if (platform === 'darwin') return keychainVault(SERVICE);
	if (platform === 'win32') return sealedFileVault(file, dpapi());
	// 没有系统级钥匙串可用的系统：明文，但只有本人读得到
	return sealedFileVault(file, plain());
}

/**
 * 一个 JSON 文件，host → 封存过的值
 * @param {string} file
 * @param {Sealer} sealer
 * @returns {Vault}
 */
export function sealedFileVault(file, sealer) {
	/**
	 * @returns {Promise<Record<string, string>>}
	 */
	async function read() {
		try {
			const parsed = JSON.parse(await readFile(file, 'utf8'));
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch {
			return {};
		}
	}
	/**
	 * @param {Record<string, string>} all
	 * @returns {Promise<void>}
	 */
	async function write(all) {
		await mkdir(dirname(file), { recursive: true });
		const tmp = `${file}.tmp`;
		await writeFile(tmp, JSON.stringify(all), { mode: 0o600 });
		await chmod(tmp, 0o600).catch(() => {});
		await rename(tmp, file);
	}
	return {
		async get(host) {
			const sealed = (await read())[host];
			return sealed ? await sealer.unseal(sealed).catch(() => null) : null;
		},
		async set(host, value) {
			const all = await read();
			all[host] = await sealer.seal(value);
			await write(all);
		},
		async delete(host) {
			const all = await read();
			if (!(host in all)) return;
			delete all[host];
			await write(all);
		}
	};
}

/**
 * macOS 的钥匙串：每个 host 一项通用密码
 * @param {string} service
 * @returns {Vault}
 */
function keychainVault(service) {
	// find 没找到时退出码 44；-w 只打印密码本身
	/** @param {string} host */
	const find = (host) => runProcess('security', ['find-generic-password', '-s', service, '-a', host, '-w']).catch(() => null);
	return {
		get: (host) => find(host),
		set: (host, value) => runProcess('security', ['add-generic-password', '-U', '-s', service, '-a', host, '-w', value]),
		delete: (host) => runProcess('security', ['delete-generic-password', '-s', service, '-a', host]).catch(() => {})
	};
}

/**
 * 什么也不封：给没有钥匙串的系统，也给测试
 * @returns {Sealer}
 */
function plain() {
	return {
		seal: async (text) => text,
		unseal: async (sealed) => sealed
	};
}

/**
 * Windows 的 DPAPI，经 PowerShell 调 ProtectedData，作用域是当前用户：别的 Windows 账号拿到了文件也解不开。
 * 两头走的都是 base64，不经过控制台的代码页。
 * @returns {Sealer}
 */
function dpapi() {
	const head =
		'$ErrorActionPreference="Stop"; [Console]::OutputEncoding=[Text.Encoding]::ASCII; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); Add-Type -AssemblyName System.Security; ';
	const run = (body, input) =>
		runProcess(
			'powershell.exe',
			['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${head}[Convert]::ToBase64String(${body})`],
			input,
			20_000
		);
	return {
		seal: (text) =>
			run('[Security.Cryptography.ProtectedData]::Protect($b,$null,"CurrentUser")', Buffer.from(text, 'utf8').toString('base64')).then((s) =>
				s.trim()
			),
		unseal: (sealed) =>
			run('[Security.Cryptography.ProtectedData]::Unprotect($b,$null,"CurrentUser")', String(sealed).trim())
				.then((b64) => (b64.trim() ? Buffer.from(b64.trim(), 'base64').toString('utf8') : null))
				.catch(() => null)
	};
}

/**
 * 跑一个外部程序，把 `input` 喂进 stdin，返回 stdout；非零退出或超时时 reject
 * @param {string} command
 * @param {string[]} args
 * @param {string} [input]
 * @param {number} [timeoutMs]
 * @returns {Promise<string>}
 */
function runProcess(command, args, input, timeoutMs = 20_000) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { windowsHide: true });
		let out = '';
		let err = '';
		let settled = false;
		const timer =
			timeoutMs > 0
				? setTimeout(() => {
						if (settled) return;
						settled = true;
						child.kill();
						reject(new Error(`${command} timed out after ${timeoutMs}ms`));
					}, timeoutMs)
				: null;
		timer?.unref?.();
		child.stdout.on('data', (b) => (out += b.toString('utf8')));
		child.stderr.on('data', (b) => (err += b.toString('utf8')));
		child.on('error', (e) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			reject(e);
		});
		child.on('close', (code) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			code === 0 ? resolve(out) : reject(new Error(err.trim() || `${command} exited with ${code}`));
		});
		child.stdin.on('error', () => {});
		child.stdin.end(input ?? '');
	});
}

/**
 * 换掉当前进程的库（同时清掉内存缓存，让下一次 recall 重新读新库）
 * @param {Vault} next
 */
export function useVault(next) {
	memory.clear();
	vault = next;
}

/**
 * 我们自己存的某个主机的登录
 * @param {string} host
 * @returns {Promise<SignIn | null>}
 */
export async function recall(host) {
	if (memory.has(host)) return /** @type {SignIn} */ (memory.get(host));
	vault ??= defaultVault();
	const text = await vault.get(host).catch(() => null);
	if (!text) return null;
	try {
		const parsed = JSON.parse(text);
		return typeof parsed?.password === 'string' ? parsed : null;
	} catch {
		return null;
	}
}

/**
 * @param {string} host
 * @param {SignIn} signIn
 * @returns {Promise<void>}
 */
export async function keep(host, signIn) {
	memory.set(host, signIn);
	vault ??= defaultVault();
	await vault.set(host, JSON.stringify(signIn)).catch((e) => console.error('[typwriter] could not keep the sign-in', e?.message || e));
}

/**
 * @param {string} host
 * @returns {Promise<void>}
 */
export async function forget(host) {
	memory.delete(host);
	vault ??= defaultVault();
	await vault.delete(host).catch(() => {});
}

/**
 * 这台机器上 git 有没有凭据 helper（Git for Windows 自带 Git Credential Manager）
 * @param {string} root
 * @returns {Promise<boolean>}
 */
export async function hasCredentialHelper(root) {
	return (await runGit(root, ['config', '--get-all', 'credential.helper']).catch(() => '')).trim() !== '';
}

/**
 * 记住一个登录：git 的 helper 和我们自己的库都记
 * @param {string} root
 * @param {string} host
 * @param {SignIn} signIn
 * @returns {Promise<void>}
 */
export async function signIn(root, host, signIn) {
	await gitCredentialVerdict(root, forGit(host, signIn), true);
	await keep(host, signIn);
}

/**
 * 退出登录：两处都忘掉
 * @param {string} root
 * @param {string} host
 * @returns {Promise<void>}
 */
export async function signOut(root, host) {
	const had = await recall(host);
	if (had) await gitCredentialVerdict(root, forGit(host, had), false);
	await forget(host);
}

/**
 * 这个主机现在用谁的账号：git 的 helper 里有就是它（也许不是从这里登录的，Git Credential Manager
 * 里早就有），否则看我们自己的库。只是问一下，所以不许凭据管理器弹它自己的登录窗口
 * @param {string} root
 * @param {string} host
 * @returns {Promise<SignIn | null>}
 */
export async function account(root, host) {
	const own = await gitCredentialFill(root, host, { GCM_INTERACTIVE: 'never' });
	if (own.ok && own.credential?.password) return { username: own.credential.username ?? '', password: own.credential.password };
	return recall(host);
}

/**
 * 联网命令要带的环境。有系统 helper 就什么都不加：git 自己会去问它。没有、而我们库里有这个主机的
 * 登录，就把它写进一个只本人可读的临时文件，让内联 helper 去读；用完删掉。
 * @template T
 * @param {string} root
 * @param {string} host
 * @param {(auth: GitAuthEnv) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withCredentials(root, host, run) {
	if (await hasCredentialHelper(root)) return run({});
	const signIn = await recall(host);
	if (!signIn) return run({});
	const dir = await mkdtemp(join(tmpdir(), 'typwriter-cred-'));
	try {
		const file = join(dir, 'credential');
		await writeFile(file, `protocol=https\nhost=${host}\nusername=${signIn.username}\npassword=${signIn.password}\n`, { mode: 0o600 });
		return await run({ TYPWRITER_GIT_CREDENTIAL: file });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/**
 * 一个远程地址的主机：'https://gitee.com/u/r.git' 是 'gitee.com'，'git@github.com:u/r.git' 是
 * 'github.com'。读不出来是 null
 * @param {string} url
 * @returns {string | null}
 */
export function hostOf(url) {
	const https = /^https?:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url.trim());
	if (https) return https[1].toLowerCase();
	const ssh = /^[^@/\s]+@([^:/\s]+):/.exec(url.trim());
	return ssh ? ssh[1].toLowerCase() : null;
}
