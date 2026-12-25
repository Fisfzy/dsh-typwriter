import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createAuthChannels } from '../src/host/git/auth-channels.js';
import { forget, keep, useVault } from '../src/host/git/credentials.js';
import { defaultVault } from '../src/host/git/credentials.js';
import { githubClientId, netChannels, withRemoteCredentials } from '../src/host/git/publish.js';
import { pollForToken, requestDeviceCode } from '../src/host/git/github.js';

const execFileP = promisify(execFile);

const CLIENT_ID = 'Ov23liTestClientId1234';

function jsonRes(body, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
	};
}

function runGitCmd(cwd, args) {
	return execFileP('git', args, { cwd, windowsHide: true });
}

/** 临时本地 bare 远端，里面有一条 main 分支和一个文件 */
async function makeBareRemote(baseDir) {
	const work = join(baseDir, 'work');
	const bare = join(baseDir, 'remote.git');
	await mkdir(work, { recursive: true });
	await runGitCmd(work, ['init', '-b', 'main']);
	await writeFile(join(work, 'main.typ'), '= Hello\n');
	await runGitCmd(work, ['add', 'main.typ']);
	await runGitCmd(work, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init']);
	await runGitCmd(baseDir, ['init', '--bare', '-b', 'main', bare]);
	await runGitCmd(work, ['remote', 'add', 'origin', bare]);
	await runGitCmd(work, ['push', 'origin', 'main']);
	return bare;
}

describe('git auth channels', () => {
	/** @type {string} */
	let tmp;
	let savedEnv;
	const ENV_KEYS = [
		'GIT_CONFIG_NOSYSTEM',
		'GIT_CONFIG_GLOBAL',
		'GIT_CONFIG_COUNT',
		'GIT_CONFIG_KEY_0',
		'GIT_CONFIG_VALUE_0',
		'TYPWRITER_GITHUB_CLIENT_ID'
	];

	before(async () => {
		tmp = await mkdtemp(join(tmpdir(), 'typwriter-git-auth-'));
		savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
		const emptyGitConfig = join(tmp, 'gitconfig');
		await writeFile(emptyGitConfig, '');
		process.env.GIT_CONFIG_NOSYSTEM = '1';
		process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
		process.env.GIT_CONFIG_COUNT = '1';
		process.env.GIT_CONFIG_KEY_0 = 'credential.helper';
		process.env.GIT_CONFIG_VALUE_0 = '';
	});

	beforeEach(async () => {
		delete process.env.TYPWRITER_GITHUB_CLIENT_ID;
		const dir = await mkdtemp(join(tmp, 'vault-'));
		useVault(defaultVault(dir, process.platform === 'darwin' ? 'linux' : process.platform));
	});

	afterEach(async () => {
		await forget('github.com');
		await forget('gitee.com');
	});

	after(async () => {
		useVault(null);
		for (const [k, v] of Object.entries(savedEnv || {})) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await rm(tmp, { recursive: true, force: true });
	});

	it('保留 netChannels 全部 key，withRemoteCredentials 原样可用', () => {
		const nc = netChannels(async () => ({}));
		const ac = createAuthChannels({ getSettings: async () => ({}) });
		for (const key of Object.keys(nc)) {
			assert.equal(typeof ac[key], 'function', `缺少通道 ${key}`);
		}
		for (const k of ['git:hostRepos', 'git:clone', 'git:cancelClone', 'git:openExternal']) {
			assert.equal(typeof ac[k], 'function');
		}
		assert.equal(withRemoteCredentials.length, 2);
		assert.equal(typeof withRemoteCredentials, 'function');
	});

	it('githubClientId 读 settings 或环境变量，缺失时 startSignIn 给明确错误', async () => {
		assert.equal(githubClientId({ githubClientId: 'settings-id-123' }), 'settings-id-123');
		process.env.TYPWRITER_GITHUB_CLIENT_ID = 'env-client-id-123';
		assert.equal(githubClientId({ githubClientId: 'settings-id-123' }), 'env-client-id-123');
		delete process.env.TYPWRITER_GITHUB_CLIENT_ID;

		const ac = createAuthChannels({ getSettings: async () => ({}) });
		assert.equal(await ac['github:available'](), false);
		const r = await ac['github:startSignIn']();
		assert.deepEqual(r, { ok: false, failure: 'unavailable', error: '请先在面板中填写 GitHub OAuth Client ID' });
	});

	it('设备码登录完整流程：startSignIn → pending 后轮询成功 → finishSignIn 持久化并通知', async () => {
		const calls = [];
		const sleeps = [];
		let tokenPolls = 0;
		const mockFetch = async (url, init) => {
			calls.push({ url, init });
			if (url === 'https://github.com/login/device/code') {
				assert.ok(String(init.body).includes(`client_id=${CLIENT_ID}`));
				return jsonRes({
					device_code: 'dev-secret-1',
					user_code: 'WXYZ-9876',
					verification_uri: 'https://github.com/login/device',
					interval: 1,
					expires_in: 900
				});
			}
			if (url === 'https://github.com/login/oauth/access_token') {
				tokenPolls++;
				assert.ok(String(init.body).includes('device_code=dev-secret-1'));
				if (tokenPolls === 1) return jsonRes({ error: 'authorization_pending' });
				return jsonRes({ access_token: 'gho_device_token_abc', expires_in: 28800 });
			}
			if (url === 'https://api.github.com/user') {
				assert.equal(init.headers.Authorization, 'Bearer gho_device_token_abc');
				return jsonRes({ login: 'octocat', id: 583231 });
			}
			throw new Error(`unexpected fetch: ${url}`);
		};

		// 直接调 github.js 的 requestDeviceCode 验证底层导出
		const direct = await requestDeviceCode(mockFetch, CLIENT_ID);
		assert.equal(direct.deviceCode, 'dev-secret-1');
		assert.equal(direct.userCode, 'WXYZ-9876');

		const events = [];
		const ac = createAuthChannels({
			getSettings: async () => ({ githubClientId: CLIENT_ID }),
			emit: (ch, payload) => events.push([ch, payload]),
			fetchImpl: mockFetch,
			sleep: async (ms) => sleeps.push(ms)
		});

		assert.equal(await ac['github:available'](), true);
		const start = await ac['github:startSignIn']();
		assert.deepEqual(start, { ok: true, userCode: 'WXYZ-9876', verificationUri: 'https://github.com/login/device' });
		assert.equal(events.length, 0, 'startSignIn 尚未登录成功，不发 authChanged');

		const done = await ac['github:finishSignIn']();
		assert.deepEqual(done, { ok: true, login: 'octocat' });
		assert.equal(tokenPolls, 2, '先 authorization_pending 再成功');
		assert.deepEqual(sleeps, [1000, 1000]);
		assert.deepEqual(events, [['git:authChanged', { host: 'github.com' }]]);

		// 再查账号能拿到登录名（读持久化 vault）
		assert.equal(await ac['github:account'](), 'octocat');
		assert.equal(await ac['git:hostAccount']({ host: 'github.com' }), 'octocat');

		// finish 之后没有 pending，再调返回 ok:false 不抛
		const again = await ac['github:finishSignIn']();
		assert.equal(again.ok, false);

		// 退出登录触发 authChanged 并清空账号
		events.length = 0;
		assert.equal(await ac['github:signOut'](), true);
		assert.deepEqual(events, [['git:authChanged', { host: 'github.com' }]]);
		assert.equal(await ac['github:account'](), null);
	});

	it('设备码拒绝、取消、过期路径返回对应 failure 且不抛', async () => {
		let mode = 'denied';
		const mockFetch = async (url) => {
			if (url === 'https://github.com/login/device/code') {
				return jsonRes({
					device_code: 'dev-2',
					user_code: 'CODE-2222',
					verification_uri: 'https://github.com/login/device',
					interval: 1,
					expires_in: 900
				});
			}
			if (url === 'https://github.com/login/oauth/access_token') {
				if (mode === 'denied') return jsonRes({ error: 'access_denied', error_description: 'user denied' });
				if (mode === 'expired') return jsonRes({ error: 'expired_token' });
				return jsonRes({ error: 'authorization_pending' });
			}
			throw new Error(`unexpected fetch: ${url}`);
		};
		const ac = createAuthChannels({
			getSettings: async () => ({ githubClientId: CLIENT_ID }),
			fetchImpl: mockFetch,
			sleep: async () => {}
		});

		await ac['github:startSignIn']();
		mode = 'denied';
		assert.deepEqual(await ac['github:finishSignIn'](), { ok: false, failure: 'denied', error: 'user denied' });

		await ac['github:startSignIn']();
		mode = 'expired';
		assert.equal((await ac['github:finishSignIn']()).failure, 'expired');

		await ac['github:startSignIn']();
		mode = 'pending';
		assert.equal(ac['github:cancelSignIn'](), true);
		const cancelled = await ac['github:finishSignIn']();
		assert.equal(cancelled.ok, false);
		assert.equal(cancelled.failure, 'cancelled');

		// pollForToken 直接测超时（expiresAt 已过）
		const timeoutRes = await pollForToken(
			mockFetch,
			{ deviceCode: 'd', userCode: 'u', verificationUri: 'https://github.com/login/device', interval: 1, expiresAt: Date.now() - 10 },
			new AbortController().signal,
			CLIENT_ID,
			async () => {}
		);
		assert.deepEqual(timeoutRes, { failure: 'expired' });

		// device code 接口报错时 startSignIn 返回 network failure
		const badAc = createAuthChannels({
			getSettings: async () => ({ githubClientId: CLIENT_ID }),
			fetchImpl: async () => jsonRes({ error: 'bad client' }, 400)
		});
		assert.equal((await badAc['github:startSignIn']()).failure, 'network');
	});

	it('git:hostSignIn / hostSignOut / forgetSignIns 结果与 git:authChanged 事件正确', async () => {
		const mockFetch = async (url, init) => {
			if (url.startsWith('https://gitee.com/api/v5/user?')) {
				assert.ok(url.includes('access_token=gitee-good-pat'));
				return jsonRes({ login: 'gitee-owner', id: 42 });
			}
			if (url === 'https://api.github.com/user') {
				if (init.headers.Authorization === 'Bearer bad-token') return jsonRes({ message: 'Bad credentials' }, 401);
				return jsonRes({ login: 'gh-owner', id: 7 });
			}
			throw new Error(`unexpected fetch ${url}`);
		};
		const events = [];
		const ac = createAuthChannels({
			getSettings: async () => ({ githubClientId: CLIENT_ID }),
			fetchImpl: mockFetch,
			emit: (ch, p) => events.push([ch, p])
		});

		assert.deepEqual(await ac['git:hostSignIn']({ host: 'gitee.com', token: ' gitee-good-pat ' }), { ok: true, login: 'gitee-owner' });
		assert.deepEqual(events.pop(), ['git:authChanged', { host: 'gitee.com' }]);
		assert.equal(await ac['git:hostAccount']({ host: 'gitee.com' }), 'gitee-owner');

		const bad = await ac['git:hostSignIn']({ host: 'github.com', token: 'bad-token' });
		assert.equal(bad.ok, false);
		assert.equal(bad.failure, 'auth');
		assert.equal(events.length, 0);

		assert.equal((await ac['git:hostSignIn']({ host: 'evil.com', token: 'x' })).failure, 'unsupported');
		assert.equal(await ac['git:hostSignOut']({ host: 'gitee.com' }), true);
		assert.deepEqual(events.pop(), ['git:authChanged', { host: 'gitee.com' }]);
		assert.equal(await ac['git:hostAccount']({ host: 'gitee.com' }), null);

		await keep('github.com', { username: 'gh-owner', password: 'tok' });
		events.length = 0;
		assert.equal(await ac['git:forgetSignIns'](), true);
		assert.equal(events.filter(([c]) => c === 'git:authChanged').length, 2);
		assert.equal(await ac['git:hostAccount']({ host: 'github.com' }), null);
	});

	it('git:hostRepos：GitHub/Gitee URL 与 headers 带 token、字段映射、401/403 与未登录处理', async () => {
		const seen = [];
		const mockFetch = async (url, init) => {
			seen.push({ url, init });
			if (url.includes('github.com') && url.includes('forbidden')) return jsonRes({}, 403);
			return jsonRes(null, 500);
		};
		const ac = createAuthChannels({ getSettings: async () => ({}), fetchImpl: mockFetch });

		// 未登录：不发请求，直接 failure: 'auth'
		const notIn = await ac['git:hostRepos']({ host: 'github.com' });
		assert.equal(notIn.ok, false);
		assert.equal(notIn.failure, 'auth');
		assert.equal(seen.length, 0);

		await keep('github.com', { username: 'octocat', password: 'gho_repos_token' });
		const ghMock = async (url, init) => {
			seen.push({ url, init });
			return jsonRes([
				{
					name: 'paper',
					full_name: 'octocat/paper',
					clone_url: 'https://github.com/octocat/paper.git',
					ssh_url: 'git@github.com:octocat/paper.git',
					private: true,
					default_branch: 'main',
					description: '论文仓库'
				}
			]);
		};
		const ghAc = createAuthChannels({ getSettings: async () => ({}), fetchImpl: ghMock });
		const ghRes = await ghAc['git:hostRepos']({ host: 'github.com', page: 2 });
		assert.equal(ghRes.ok, true);
		assert.equal(seen.at(-1).url, 'https://api.github.com/user/repos?per_page=100&sort=updated&page=2');
		assert.equal(seen.at(-1).init.method, 'GET');
		assert.deepEqual(seen.at(-1).init.headers, {
			Authorization: 'Bearer gho_repos_token',
			Accept: 'application/vnd.github+json',
			'User-Agent': 'dsh-typwriter'
		});
		assert.deepEqual(ghRes.repos, [
			{
				name: 'paper',
				fullName: 'octocat/paper',
				cloneUrl: 'https://github.com/octocat/paper.git',
				sshUrl: 'git@github.com:octocat/paper.git',
				private: true,
				defaultBranch: 'main',
				description: '论文仓库'
			}
		]);

		// 默认 host 与默认 page
		await ghAc['git:hostRepos']();
		assert.equal(seen.at(-1).url, 'https://api.github.com/user/repos?per_page=100&sort=updated&page=1');

		await keep('gitee.com', { username: 'gitee-u', password: 'gitee_pat_123' });
		const giteeMock = async (url, init) => {
			seen.push({ url, init });
			return jsonRes([
				{
					name: 'latex',
					full_name: 'gitee-u/latex',
					html_url: 'https://gitee.com/gitee-u/latex',
					ssh_url: 'git@gitee.com:gitee-u/latex.git',
					private: false,
					default_branch: 'master',
					description: null
				}
			]);
		};
		const giteeAc = createAuthChannels({ getSettings: async () => ({}), fetchImpl: giteeMock });
		const giteeRes = await giteeAc['git:hostRepos']({ host: 'gitee.com', page: 1 });
		assert.equal(giteeRes.ok, true);
		assert.ok(seen.at(-1).url.startsWith('https://gitee.com/api/v5/user/repos?'));
		const q = new URL(seen.at(-1).url).searchParams;
		assert.equal(q.get('access_token'), 'gitee_pat_123');
		assert.equal(q.get('per_page'), '100');
		assert.equal(q.get('sort'), 'updated');
		assert.equal(q.get('page'), '1');
		assert.equal(seen.at(-1).init.headers['User-Agent'], 'dsh-typwriter');
		assert.deepEqual(giteeRes.repos[0], {
			name: 'latex',
			fullName: 'gitee-u/latex',
			cloneUrl: 'https://gitee.com/gitee-u/latex.git',
			sshUrl: 'git@gitee.com:gitee-u/latex.git',
			private: false,
			defaultBranch: 'master',
			description: null
		});

		for (const status of [401, 403]) {
			const errAc = createAuthChannels({
				getSettings: async () => ({}),
				fetchImpl: async () => jsonRes({ message: `status ${status}` }, status)
			});
			const r = await errAc['git:hostRepos']({ host: 'github.com' });
			assert.equal(r.ok, false);
			assert.equal(r.failure, 'auth');
			assert.ok(r.error);
		}

		const netErrAc = createAuthChannels({
			getSettings: async () => ({}),
			fetchImpl: async () => {
				throw new Error('socket hang up');
			}
		});
		const netErr = await netErrAc['git:hostRepos']({});
		assert.equal(netErr.ok, false);
		assert.equal(netErr.failure, 'network');
	});

	it('git:openExternal 只允许 github.com / gitee.com 的 https 前缀，Windows 走 rundll32', async () => {
		const spawns = [];
		const fakeSpawn = (cmd, args, opts) => {
			spawns.push({ cmd, args, opts });
			return { on() {}, unref() {} };
		};
		const ac = createAuthChannels({ getSettings: async () => ({}), spawnImpl: fakeSpawn });

		for (const bad of [
			'https://evil.com/',
			'http://github.com/login',
			'https://github.com.evil.com/x',
			'javascript:alert(1)',
			'file:///C:/Windows/notepad.exe',
			'https://github.com/\nother',
			'',
			null
		]) {
			const r = await ac['git:openExternal'](bad);
			assert.deepEqual(r, { ok: false, error: '不允许的地址' });
		}
		assert.equal(spawns.length, 0, '非白名单地址绝不能 spawn');

		const good = 'https://github.com/login/device';
		assert.deepEqual(await ac['git:openExternal'](good), { ok: true });
		assert.equal(spawns.length, 1);
		if (process.platform === 'win32') {
			assert.equal(spawns[0].cmd, 'rundll32.exe');
			assert.deepEqual(spawns[0].args, ['url.dll,FileProtocolHandler', good]);
		}
		assert.equal(spawns[0].opts.detached, true);
		assert.deepEqual(await ac['git:openExternal']('https://gitee.com/Fisfzy'), { ok: true });
	});

	it('git:clone 真实克隆本地 bare 仓库、进度事件、目录冲突与非法参数拒绝', async () => {
		const base = await mkdtemp(join(tmp, 'clone-real-'));
		const bare = await makeBareRemote(base);
		const fileUrl = pathToFileURL(bare).href;
		const events = [];
		const ac = createAuthChannels({
			getSettings: async () => ({}),
			emit: (ch, payload) => {
				if (ch === 'git:cloneProgress') events.push(payload);
			}
		});

		const target = join(base, 'cloned');
		const r = await ac['git:clone'](fileUrl, base, 'cloned', { shallow: false });
		assert.deepEqual(r, { ok: true, path: target });
		assert.equal(await readFile(join(target, 'main.typ'), 'utf8'), '= Hello\n');
		// file:// 强制走 git 传输，--progress 会输出 Receiving objects / Resolving deltas
		assert.ok(events.some((p) => p && typeof p.stage === 'string' && typeof p.percent === 'number'), '应有 { stage, percent } 进度事件');
		assert.ok(events.some((p) => p.stage === 'receiving'), '应有 receiving 阶段');

		// 非空目录冲突：按上游语义返回 failure: 'exists'，不动原文件
		const occupiedRes = await ac['git:clone'](fileUrl, base, 'cloned');
		assert.deepEqual(occupiedRes, { ok: false, failure: 'exists', path: target });
		assert.equal(await readFile(join(target, 'main.typ'), 'utf8'), '= Hello\n');

		// 已存在的空目录可以克隆进去
		await mkdir(join(base, 'empty-dir'));
		const intoEmpty = await ac['git:clone'](bare, base, 'empty-dir');
		assert.equal(intoEmpty.ok, true);
		assert.equal(intoEmpty.path, join(base, 'empty-dir'));

		// 不存在的远端：not-found 且不残留半成品目录
		const missing = await ac['git:clone'](join(base, 'no-such-repo.git'), base, 'missing-copy');
		assert.equal(missing.ok, false);
		assert.equal(missing.failure, 'not-found');
		assert.equal(existsSync(join(base, 'missing-copy')), false);

		// 危险地址 / 非法目录名 / 非绝对 parent
		assert.deepEqual(await ac['git:clone']('--upload-pack=touch x', base, 'a'), { ok: false, failure: 'invalid' });
		assert.deepEqual(await ac['git:clone']('ext::sh -c touch%20x', base, 'a'), { ok: false, failure: 'invalid' });
		assert.deepEqual(await ac['git:clone']('fd::7', base, 'a'), { ok: false, failure: 'invalid' });
		assert.deepEqual(await ac['git:clone'](fileUrl, base, '../escape'), { ok: false, failure: 'invalid' });
		assert.deepEqual(await ac['git:clone'](fileUrl, 'relative/dir', 'a'), { ok: false, failure: 'invalid' });
		assert.deepEqual(await ac['git:clone'](fileUrl, join(base, 'does-not-exist'), 'a'), { ok: false, failure: 'invalid' });
	});

	it('git:clone 对已存 token 的 github.com 地址注入内联 credential.helper 并在结束后清理临时文件', async () => {
		const parent = await mkdtemp(join(tmp, 'clone-auth-'));
		await keep('github.com', { username: 'octocat', password: 'gho_clone_secret' });
		/** @type {string[]} */
		let capturedArgs = [];
		/** @type {string | undefined} */
		let credFile;
		let credContent = '';
		const recordingSpawn = (cmd, args, opts) => {
			capturedArgs = args;
			credFile = opts.env.TYPWRITER_GIT_CREDENTIAL;
			credContent = credFile ? readFileSync(credFile, 'utf8') : '';
			const child = new EventEmitter();
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			child.stdin = { end() {} };
			child.exitCode = 0;
			setImmediate(() => child.emit('close', 0));
			return child;
		};
		const ac = createAuthChannels({ getSettings: async () => ({}), spawnImpl: recordingSpawn });
		const r = await ac['git:clone']('https://github.com/octocat/private-repo.git', parent, 'paper');
		assert.equal(r.ok, true);
		assert.ok(capturedArgs.includes('clone') && capturedArgs.includes('--progress'));
		assert.ok(capturedArgs.some((a, i) => a === '-c' && capturedArgs[i + 1]?.startsWith('credential.helper=')), '带上了内联 credential.helper');
		assert.ok(credContent.includes('username=octocat') && credContent.includes('password=gho_clone_secret'));
		assert.equal(existsSync(credFile), false, '克隆完成后临时凭据文件被删除');
	});

	it('git:cancelClone 中止正在跑的克隆并清理半成品目录，返回 true', async () => {
		const parent = await mkdtemp(join(tmp, 'clone-cancel-'));
		// 模拟一个慢慢下载并往目标目录写临时文件的 git 进程：被杀后 close 触发，clone.js 负责清理目录
		const slowSpawn = (cmd, args) => {
			const target = args[args.length - 1];
			const script = `
				const fs = require('fs');
				const path = require('path');
				const t = process.argv[1];
				fs.mkdirSync(t, { recursive: true });
				fs.writeFileSync(path.join(t, 'partial.pack'), 'partial-data');
				setInterval(() => { try { fs.appendFileSync(path.join(t, 'partial.pack'), 'x'); } catch {} }, 100);
			`;
			return execFile('node', ['-e', script, target], { windowsHide: true }, () => {});
		};
		const events = [];
		const ac = createAuthChannels({
			getSettings: async () => ({}),
			spawnImpl: slowSpawn,
			emit: (ch, payload) => events.push([ch, payload])
		});

		const cloneP = ac['git:clone']('https://github.com/someuser/someprivate.git', parent, 'partial', {});
		const partialDir = join(parent, 'partial');
		for (let i = 0; i < 50 && !existsSync(join(partialDir, 'partial.pack')); i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
		assert.equal(existsSync(join(partialDir, 'partial.pack')), true, '半成品文件已出现');

		assert.equal(await ac['git:cancelClone'](), true);
		const result = await cloneP;
		assert.equal(result.ok, false);
		assert.equal(result.failure, 'cancelled');
		assert.equal(existsSync(partialDir), false, '取消后半成品目录已清理');

		// 空闲时再调 cancelClone 也安全返回 true
		assert.equal(await ac['git:cancelClone'](), true);
	});
});
