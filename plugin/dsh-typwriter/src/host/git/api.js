// 平台 API 的请求，给提供方（GitHub、Gitee）用。返回的形状和 fetch 一样：{ ok, status, json(), text() }。
// 用 curl 而不是宿主的 fetch，原因只有一个：国内访问 GitHub 常常要代理。git 自己认 http.proxy 和
// 环境变量里的代理，Node 的 fetch 不认；curl 认环境变量，git 配了 http.proxy 的也一并带上，
// 这样建仓库的请求和 push / pull 走的是同一条路。令牌只走请求头和请求体，不进命令行。
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { runGit } from './run.js';

/** 多少秒没有回音算网络不通 */
const TIMEOUT_S = 30;

/**
 * 一个请求
 * @typedef {object} ApiRequest
 * @property {string} [method]
 * @property {Record<string, string>} [headers]
 * @property {string} [body]
 */

/**
 * 一个回答，形状同 fetch 的 Response 里用得到的那一部分
 * @typedef {object} ApiResponse
 * @property {boolean} ok 2xx
 * @property {number} status
 * @property {() => Promise<unknown>} json 不是 JSON 时 reject
 * @property {() => Promise<string>} text
 */

/** git 为 http(s) 配的代理，读一次就记着 */
let gitProxy = null;

/**
 * 要显式交给 curl 的代理。环境变量里有的不用管：curl 自己认。没有的，看 git 配没配 http.proxy
 * @returns {Promise<string | null>}
 */
async function proxyForCurl() {
	const env = process.env;
	if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy) return null;
	gitProxy ??= runGit(homedir(), ['config', '--get', 'http.proxy'])
		.then((out) => out.trim() || null)
		.catch(() => null);
	return gitProxy;
}

/**
 * @param {string} url
 * @param {ApiRequest} init
 * @returns {Promise<ApiResponse>}
 */
async function viaCurl(url, { method = 'GET', headers = {}, body }) {
	const args = ['--silent', '--show-error', '--max-time', String(TIMEOUT_S), '--request', method, '--write-out', '\n%{http_code}'];
	for (const [k, v] of Object.entries(headers)) args.push('--header', `${k}: ${v}`);
	if (body !== undefined) args.push('--data-binary', '@-');
	const proxy = await proxyForCurl();
	if (proxy) args.push('--proxy', proxy);
	args.push(url);
	return new Promise((resolve, reject) => {
		const child = spawn('curl', args, { windowsHide: true });
		let out = '';
		let err = '';
		child.stdout.on('data', (b) => (out += b.toString('utf8')));
		child.stderr.on('data', (b) => (err += b.toString('utf8')));
		child.on('error', reject);
		child.on('close', (code) => {
			if (code !== 0) {
				reject(new Error(err.trim() || `curl exited with ${code}`));
				return;
			}
			// 最后一行是状态码，其余是回答本身
			const nl = out.lastIndexOf('\n');
			const status = Number(out.slice(nl + 1).trim());
			const text = out.slice(0, nl);
			resolve({
				ok: status >= 200 && status < 300,
				status,
				json: async () => JSON.parse(text),
				text: async () => text
			});
		});
		child.stdin.end(body ?? '');
	});
}

/**
 * 没有带代理的 fetch：curl 不在这台机器上时的退路
 * @param {string} url
 * @param {ApiRequest} init
 * @returns {Promise<ApiResponse>}
 */
async function viaFetch(url, { method = 'GET', headers = {}, body }) {
	const res = await fetch(url, { method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(TIMEOUT_S * 1000) });
	return { ok: res.ok, status: res.status, json: () => res.json(), text: () => res.text() };
}

/**
 * 一次平台 API 的请求
 * @param {string} url
 * @param {ApiRequest} [init]
 * @returns {Promise<ApiResponse>}
 */
export async function apiFetch(url, init = {}) {
	try {
		return await viaCurl(url, init);
	} catch (e) {
		// curl 不在：Windows 10 以后都带着它，但精简版和某些服务器系统没有
		if (/** @type {NodeJS.ErrnoException} */ (e)?.code === 'ENOENT') return viaFetch(url, init);
		throw e;
	}
}
