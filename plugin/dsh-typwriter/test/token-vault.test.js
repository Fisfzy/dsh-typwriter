import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { defaultVault, forget, keep, recall, sealedFileVault, useVault } from '../src/host/git/credentials.js';

/** @type {string} */
let rootTmp;
let vaultDir;
let savedEnv = {};
const ENV_KEYS = ['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];

before(async () => {
	rootTmp = await mkdtemp(join(tmpdir(), 'typwriter-vault-test-'));
	vaultDir = join(rootTmp, 'vault');
	const emptyGitConfig = join(rootTmp, 'gitconfig');
	await writeFile(emptyGitConfig, '');
	for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
	process.env.GIT_CONFIG_NOSYSTEM = '1';
	process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
	process.env.GIT_CONFIG_COUNT = '1';
	process.env.GIT_CONFIG_KEY_0 = 'credential.helper';
	process.env.GIT_CONFIG_VALUE_0 = '';
});

beforeEach(async () => {
	await mkdir(vaultDir, { recursive: true });
	// 每个用例用全新的库，同时清掉 credentials.js 的内存缓存，确保真的读磁盘
	useVault(defaultVault(vaultDir, process.platform === 'darwin' ? 'linux' : process.platform));
});

after(async () => {
	useVault(null);
	for (const [k, v] of Object.entries(savedEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	await rm(rootTmp, { recursive: true, force: true });
});

test('sealedFileVault 覆盖多个 host，删除互不影响', async () => {
	const file = join(rootTmp, 'multi', 'signins.json');
	const plainSealer = { seal: async (s) => Buffer.from(s, 'utf8').toString('base64'), unseal: async (s) => Buffer.from(s, 'base64').toString('utf8') };
	const v = sealedFileVault(file, plainSealer);
	assert.equal(await v.get('github.com'), null);
	await v.set('github.com', 'token-gh');
	await v.set('gitee.com', 'token-gitee');
	const vAgain = sealedFileVault(file, plainSealer);
	assert.equal(await vAgain.get('github.com'), 'token-gh');
	await vAgain.delete('github.com');
	assert.equal(await vAgain.get('github.com'), null);
	assert.equal(await vAgain.get('gitee.com'), 'token-gitee');
});

test('真机 DPAPI 加解密往返：新实例重读解出、磁盘无明文、删除后为 null', { skip: process.platform !== 'win32' }, async () => {
	const token = `ghp_${randomBytes(24).toString('hex')}_秘密令牌`;
	const signIn = { username: 'octocat-vault-test', password: token };
	const v1 = defaultVault(vaultDir, 'win32');
	useVault(v1);
	await keep('github.com', signIn);

	const file = join(vaultDir, 'git-signins.json');
	assert.equal(existsSync(file), true);
	const raw = await readFile(file, 'utf8');
	assert.equal(raw.includes(token), false, '磁盘文件不能含明文 token');
	assert.equal(raw.includes('秘密令牌'), false, '磁盘文件不能含明文中文片段');
	assert.equal(raw.includes('octocat-vault-test'), false, '整个 JSON 都被 DPAPI 封存');
	const onDisk = JSON.parse(raw)['github.com'];
	assert.match(onDisk, /^[A-Za-z0-9+/=]+$/, '文件里存的是 DPAPI 密文的 base64');

	// 模拟重启进程：换一个全新的 vault 实例，并清空内存缓存
	useVault(defaultVault(vaultDir, 'win32'));
	assert.deepEqual(await recall('github.com'), signIn);

	// 直接调 vault API 也验证一次新实例解封
	const v3 = defaultVault(vaultDir, 'win32');
	const unsealed = JSON.parse(await v3.get('github.com'));
	assert.equal(unsealed.password, token);

	// 其他 host 的串不能拿到 github.com 用（换密文解不开时返回 null 而不是抛错）
	await v3.set('gitee.com', JSON.stringify({ username: 'gitee-u', password: 'gitee-secret-pat' }));
	const otherSealed = (JSON.parse(await readFile(file, 'utf8')))['gitee.com'];
	const tampered = Buffer.from(otherSealed, 'base64');
	tampered[tampered.length - 1] ^= 0xff;
	const all = JSON.parse(await readFile(file, 'utf8'));
	all['corrupt.test'] = tampered.toString('base64');
	await writeFile(file, JSON.stringify(all), 'utf8');
	const v4 = defaultVault(vaultDir, 'win32');
	assert.equal(await v4.get('corrupt.test'), null);

	useVault(defaultVault(vaultDir, 'win32'));
	assert.deepEqual(await recall('github.com'), signIn);

	await forget('github.com');
	assert.equal(await recall('github.com'), null);
	useVault(defaultVault(vaultDir, 'win32'));
	assert.equal(await recall('github.com'), null);
	assert.equal(JSON.parse(await readFile(file, 'utf8'))['github.com'], undefined);
});

test('未存 token 时 recall 返回 null 不抛错；底层 vault 写失败时 keep 也不抛错', async () => {
	assert.equal(await recall('nonexistent.example'), null);
	const blocker = join(rootTmp, 'not-a-dir');
	await writeFile(blocker, 'plain file');
	const brokenVault = defaultVault(join(blocker, 'child'), process.platform === 'darwin' ? 'linux' : process.platform);
	useVault(brokenVault);
	await keep('gitee.com', { username: 'u', password: 'p-fallback' });
	assert.deepEqual(await recall('gitee.com'), { username: 'u', password: 'p-fallback' });
	await forget('gitee.com');
});
