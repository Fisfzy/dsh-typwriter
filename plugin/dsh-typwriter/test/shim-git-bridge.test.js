import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../src/browser/shim.js', import.meta.url), 'utf8');

function makeEl() {
	return {
		style: {},
		children: [],
		classList: { add() {}, remove() {}, toggle() {} },
		setAttribute() {},
		getAttribute() { return null; },
		addEventListener() {},
		removeEventListener() {},
		appendChild(c) { this.children.push(c); return c; },
		remove() {},
		focus() {},
		select() {},
		querySelector() { return null; },
		querySelectorAll() { return []; },
		textContent: '',
		value: '',
		innerHTML: '',
		className: ''
	};
}

function createSandbox(overrides = {}) {
	const rpcCalls = [];
	const opened = [];
	let sourceInstance = null;
	let respond = overrides.respond || (() => ({ ok: true, value: null }));

	class FakeEventSource {
		constructor() {
			this.listeners = Object.create(null);
			sourceInstance = this;
		}
		addEventListener(type, fn) {
			(this.listeners[type] ||= []).push(fn);
		}
		removeEventListener() {}
		close() {}
	}

	const window = {
		addEventListener() {},
		removeEventListener() {},
		location: { href: 'http://127.0.0.1:9999/typwriter/' },
		open: (...args) => {
			opened.push(args);
		}
	};
	window.parent = window;
	window.self = window;

	const document = {
		body: makeEl(),
		documentElement: makeEl(),
		head: makeEl(),
		createElement: () => makeEl(),
		createTextNode: (t) => ({ textContent: t }),
		getElementById: () => null,
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {}
	};

	const store = new Map();
	const localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k)
	};

	const sandbox = {
		window,
		document,
		console: { log() {}, warn() {}, error() {} },
		fetch: (url, init) => {
			if (url === '/typwriter/api/rpc') {
				const body = JSON.parse(init.body);
				rpcCalls.push({ ...body, signal: init.signal });
				if (body.oneway) return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ ok: true }) });
				const value = respond(body.fn, body.args);
				if (value instanceof Error) return Promise.reject(value);
				return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(value) });
			}
			return Promise.resolve({
				status: 200,
				ok: true,
				json: () => Promise.resolve({ result: { ok: true, value: { records: [], hasMore: false, groups: [] } } })
			});
		},
		EventSource: FakeEventSource,
		WebSocket: class { close() {} send() {} addEventListener() {} },
		URL,
		URLSearchParams,
		AbortController,
		TextEncoder,
		TextDecoder,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		Promise,
		JSON,
		Object,
		Array,
		Math,
		String,
		Number,
		Boolean,
		Date,
		RegExp,
		Error,
		Map,
		Set,
		localStorage,
		sessionStorage: localStorage,
		CustomEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
		location: window.location,
		navigator: { userAgent: 'node-test' },
		btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
		atob: (s) => Buffer.from(s, 'base64').toString('binary')
	};
	sandbox.globalThis = sandbox;
	vm.createContext(sandbox);
	vm.runInContext(code, sandbox);

	return {
		sandbox,
		window: sandbox.window,
		rpcCalls,
		opened,
		lastRpc: () => rpcCalls.filter((c) => !c.oneway).at(-1),
		emitSSE: (channel, payload) => {
			assert.ok(sourceInstance, 'EventSource created');
			for (const fn of sourceInstance.listeners[channel] || []) fn({ data: JSON.stringify(payload) });
		},
		setRespond: (fn) => { respond = fn; }
	};
}

test('shim preserves window.texpileSession and exposes all git/localHistory/github methods on texpileNative', async () => {
	const env = createSandbox();
	const { window, rpcCalls } = env;
	const native = window.texpileNative;

	assert.ok(window.texpileSession && typeof window.texpileSession === 'object');
	assert.equal(window.texpileSession.available(), true);
	assert.equal(typeof window.texpileSession.modelCatalog, 'function');

	const gitMethods = [
		'gitStatus', 'gitShow', 'gitInit', 'gitStage', 'gitUnstage', 'gitDiscard', 'gitCommit',
		'gitIdentity', 'gitSetIdentity', 'gitLog', 'gitFileLog', 'gitChangesSince', 'gitChangesIn',
		'gitFileAt', 'gitShowAt', 'gitRestore', 'gitRestoreInTheWay', 'gitPush', 'gitRecheck',
		'gitTrustRepo', 'gitPublish', 'gitSync', 'gitFetch', 'gitFetchQuiet', 'gitCombine',
		'gitFinishCombine', 'gitCancelCombine', 'gitKeepSide', 'gitBranches', 'gitSwitch', 'gitClone',
		'gitCancelClone', 'onGitCloneProgress', 'onGitAskpass', 'onGitAskpassClosed', 'gitAskpassUseGithub'
	];
	for (const m of gitMethods) assert.equal(typeof native[m], 'function', `texpileNative.${m} is function`);

	const check = async (promise, fn, args) => {
		await promise;
		const last = env.lastRpc();
		assert.equal(last.fn, fn);
		assert.deepEqual(last.args, args);
	};

	await check(native.gitStatus('/repo'), 'git:status', ['/repo']);
	await check(native.gitShow('/repo/a.typ'), 'git:show', ['/repo/a.typ']);
	await check(native.gitInit('/repo'), 'git:init', ['/repo']);
	await check(native.gitStage('/repo', ['a.typ']), 'git:stage', ['/repo', ['a.typ']]);
	await check(native.gitStage('/repo'), 'git:stage', ['/repo', []]);
	await check(native.gitUnstage('/repo', []), 'git:unstage', ['/repo', []]);
	await check(native.gitDiscard('/repo', ['a.typ']), 'git:discard', ['/repo', ['a.typ']]);
	await check(native.gitCommit('/repo', 'msg'), 'git:commit', ['/repo', 'msg']);
	await check(native.gitIdentity('/repo'), 'git:identity', ['/repo']);
	await check(native.gitSetIdentity('/repo', 'N', 'e@x'), 'git:setIdentity', ['/repo', 'N', 'e@x']);
	await check(native.gitLog('/repo', 5), 'git:log', ['/repo', 5]);
	await check(native.gitFileLog('/repo', 'a.typ', 3), 'git:fileLog', ['/repo', 'a.typ', 3]);
	await check(native.gitChangesSince('/repo', 'abc'), 'git:changesSince', ['/repo', 'abc']);
	await check(native.gitChangesIn('/repo', 'abc'), 'git:changesIn', ['/repo', 'abc']);
	await check(native.gitFileAt('/repo', 'a.typ', 'abc'), 'git:fileAt', ['/repo', 'a.typ', 'abc']);
	await check(native.gitShowAt('/repo/a.typ', 'abc'), 'git:showAt', ['/repo/a.typ', 'abc']);
	await check(native.gitRestore('/repo', 'abc', 'restore'), 'git:restore', ['/repo', 'abc', 'restore']);
	await check(native.gitRestoreInTheWay('/repo', 'abc'), 'git:restoreInTheWay', ['/repo', 'abc']);
	await check(native.gitPush('/repo'), 'git:push', ['/repo']);
	await check(native.gitRecheck(), 'git:recheck', []);
	await check(native.gitTrustRepo('/repo'), 'git:trustRepo', ['/repo']);
	await check(native.gitPublish('/repo', 'origin'), 'git:publish', ['/repo', 'origin']);
	await check(native.gitSync('/repo', 'm'), 'git:sync', ['/repo', 'm']);
	await check(native.gitSync('/repo'), 'git:sync', ['/repo', '']);
	await check(native.gitFetch('/repo'), 'git:fetch', ['/repo']);
	await check(native.gitFetchQuiet('/repo'), 'git:fetchQuiet', ['/repo']);
	await check(native.gitCombine('/repo', 'm'), 'git:combine', ['/repo', 'm']);
	await check(native.gitFinishCombine('/repo'), 'git:finishCombine', ['/repo']);
	await check(native.gitCancelCombine('/repo'), 'git:cancelCombine', ['/repo']);
	await check(native.gitKeepSide('/repo', 'a.typ', 'mine'), 'git:keepSide', ['/repo', 'a.typ', 'mine']);
	await check(native.gitBranches('/repo'), 'git:branches', ['/repo']);
	await check(native.gitSwitch('/repo', 'dev'), 'git:switch', ['/repo', 'dev']);
	await check(native.gitClone('https://x/y.git', '/parent', 'y', { shallow: true }), 'git:clone', ['https://x/y.git', '/parent', 'y', { shallow: true }]);
	await check(native.gitCancelClone(), 'git:cancelClone', []);

	const progress = [];
	const offProgress = native.onGitCloneProgress((p) => progress.push(p));
	assert.equal(typeof offProgress, 'function');
	env.emitSSE('git:cloneProgress', { stage: 'receiving', percent: 42 });
	assert.equal(progress.length, 1);
	assert.equal(progress[0].stage, 'receiving');
	assert.equal(progress[0].percent, 42);
	offProgress();
	env.emitSSE('git:cloneProgress', { stage: 'receiving', percent: 99 });
	assert.equal(progress.length, 1);

	assert.equal(typeof native.onGitAskpass(() => {}), 'function');
	assert.equal(typeof native.onGitAskpassClosed(() => {}), 'function');
	assert.equal(await native.gitAskpassUseGithub(1), true);

	const histMethods = [
		'localHistoryAdd', 'localHistoryList', 'localHistoryRead', 'localHistoryRemove',
		'localHistoryRename', 'localHistoryRemoveAll', 'localHistoryMove', 'localHistoryUsage', 'localHistoryAll'
	];
	for (const m of histMethods) assert.equal(typeof native[m], 'function', `texpileNative.${m} is function`);

	await check(native.localHistoryAdd('/p/a.typ', 'text', 'src'), 'history:add', ['/p/a.typ', 'text', 'src']);
	await check(native.localHistoryList('/p/a.typ'), 'history:list', ['/p/a.typ']);
	await check(native.localHistoryRead('/p/a.typ', 'abcd.typ'), 'history:read', ['/p/a.typ', 'abcd.typ']);
	await check(native.localHistoryRemove('/p/a.typ', 'abcd.typ'), 'history:remove', ['/p/a.typ', 'abcd.typ']);
	await check(native.localHistoryRename('/p/a.typ', 'abcd.typ', 'label'), 'history:rename', ['/p/a.typ', 'abcd.typ', 'label']);
	await check(native.localHistoryRemoveAll(), 'history:removeAll', []);
	await check(native.localHistoryMove('/p/a.typ', '/q/b.typ'), 'history:move', ['/p/a.typ', '/q/b.typ']);
	await check(native.localHistoryUsage(), 'history:usage', []);
	await check(native.localHistoryAll('/p'), 'history:all', ['/p']);
	assert.ok(env.lastRpc().signal, 'history:add is not PATIENT (write channel has timeout signal)');

	for (const m of ['githubSignInAvailable', 'githubAccount', 'githubStartSignIn', 'githubOpenVerification', 'githubFinishSignIn', 'githubCancelSignIn', 'githubSignOut', 'gitForgetSignIns']) {
		assert.equal(typeof native[m], 'function', `texpileNative.${m} is function`);
	}
	await check(native.githubSignInAvailable(), 'github:available', []);
	await check(native.githubAccount(), 'github:account', []);
	await check(native.githubFinishSignIn(), 'github:finishSignIn', []);
	await check(native.githubCancelSignIn(), 'github:cancelSignIn', []);
	await check(native.githubSignOut(), 'github:signOut', []);
	await check(native.gitForgetSignIns(), 'git:forgetSignIns', []);

	env.setRespond((fn) => {
		if (fn === 'github:startSignIn') return { ok: true, value: { ok: true, userCode: 'AAAA-BBBB', verificationUri: 'https://github.com/login/device' } };
		return { ok: true, value: { ok: true } };
	});
	await native.githubStartSignIn();
	assert.equal(env.lastRpc().fn, 'github:startSignIn');
	await native.githubOpenVerification();
	assert.equal(env.lastRpc().fn, 'git:openExternal');
	assert.deepEqual(env.lastRpc().args, ['https://github.com/login/device']);
	assert.equal(env.opened.length, 0);

	// PATIENT git/github/gitlib channels pass no 15s AbortSignal
	await native.gitPush('/repo');
	assert.equal(env.lastRpc().signal, undefined);
	await native.githubFinishSignIn();
	assert.equal(env.lastRpc().signal, undefined);

	// Fallback to window.open when git:openExternal fails at transport level
	env.setRespond((fn) => {
		if (fn === 'git:openExternal') return new Error('network down');
		return { ok: true, value: {} };
	});
	await native.githubOpenVerification();
	assert.equal(env.opened.length, 1);
	assert.equal(env.opened[0][0], 'https://github.com/login/device');
});

test('window.typwriterGit implements all 18 contract methods with exact channels and args', async () => {
	let settings = { githubClientId: 'initial-id' };
	let githubAvailableValue = true;
	const env = createSandbox({
		respond: (fn, args) => {
			if (fn === 'settings:get') return { ok: true, value: settings };
			if (fn === 'settings:set') {
				settings = { ...settings, ...args[0] };
				return { ok: true, value: settings };
			}
			if (fn === 'github:available') return { ok: true, value: githubAvailableValue };
			if (fn === 'github:startSignIn') {
				return { ok: true, value: { ok: true, userCode: 'CODE-1234', verificationUri: 'https://github.com/login/device' } };
			}
			return { ok: true, value: { ok: true, echoed: args } };
		}
	});
	const api = env.window.typwriterGit;
	assert.ok(api, 'window.typwriterGit exists');
	const names = [
		'overview', 'bind', 'unbind', 'sync', 'hostAccount', 'hostSignIn', 'hostSignOut', 'hostRepos',
		'githubStartSignIn', 'githubFinishSignIn', 'githubCancelSignIn', 'githubSignOut', 'githubAvailable',
		'getGithubClientId', 'setGithubClientId', 'openExternal', 'onAuthChanged', 'onRepoChanged'
	];
	assert.equal(names.length, 18);
	for (const name of names) assert.equal(typeof api[name], 'function', `typwriterGit.${name} is function`);

	const check = async (promise, fn, args) => {
		const result = await promise;
		const last = env.lastRpc();
		assert.equal(last.fn, fn);
		assert.deepEqual(last.args, args);
		return result;
	};

	await check(api.overview(), 'gitlib:overview', [null]);
	await check(api.overview('/r'), 'gitlib:overview', ['/r']);
	await check(api.bind({ url: 'x' }), 'gitlib:bind', [{ url: 'x' }]);
	await check(api.bind(), 'gitlib:bind', [{}]);
	await check(api.unbind('/r'), 'gitlib:unbind', ['/r']);
	await check(api.unbind(), 'gitlib:unbind', [null]);
	await check(api.sync({ mode: 'sync' }), 'gitlib:sync', [{ mode: 'sync' }]);
	await check(api.hostAccount('gitee.com'), 'git:hostAccount', [{ host: 'gitee.com' }]);
	await check(api.hostSignIn({ host: 'gitee.com', token: 'tok' }), 'git:hostSignIn', [{ host: 'gitee.com', token: 'tok' }]);
	await check(api.hostSignOut('github.com'), 'git:hostSignOut', [{ host: 'github.com' }]);
	await check(api.hostRepos({ page: 1 }), 'git:hostRepos', [{ page: 1 }]);

	const started = await api.githubStartSignIn();
	assert.equal(env.lastRpc().fn, 'github:startSignIn');
	assert.equal(started.userCode, 'CODE-1234');
	await check(api.openExternal(), 'git:openExternal', ['https://github.com/login/device']);
	await check(api.openExternal('https://github.com/Fisfzy/repo'), 'git:openExternal', ['https://github.com/Fisfzy/repo']);

	await check(api.githubFinishSignIn(), 'github:finishSignIn', []);
	await check(api.githubCancelSignIn(), 'github:cancelSignIn', []);
	await check(api.githubSignOut(), 'github:signOut', []);

	assert.equal(await check(api.githubAvailable(), 'github:available', []), true);
	githubAvailableValue = 0;
	assert.equal(await api.githubAvailable(), false);

	assert.equal(await check(api.getGithubClientId(), 'settings:get', []), 'initial-id');
	assert.equal(await check(api.setGithubClientId('  new-client-id  '), 'settings:set', [{ githubClientId: 'new-client-id' }]), 'new-client-id');
	assert.equal(settings.githubClientId, 'new-client-id');
	assert.equal(await api.getGithubClientId(), 'new-client-id');

	const authEvents = [];
	const repoEvents = [];
	const offAuth = api.onAuthChanged((p) => authEvents.push(p));
	const offRepo = api.onRepoChanged((p) => repoEvents.push(p));
	assert.equal(typeof offAuth, 'function');
	assert.equal(typeof offRepo, 'function');
	env.emitSSE('git:authChanged', { host: 'github.com' });
	env.emitSSE('git:repoChanged', { root: '/r' });
	assert.equal(authEvents.length, 1);
	assert.equal(authEvents[0].host, 'github.com');
	assert.equal(repoEvents.length, 1);
	assert.equal(repoEvents[0].root, '/r');
	offAuth();
	offRepo();
	env.emitSSE('git:authChanged', { host: 'gitee.com' });
	assert.equal(authEvents.length, 1);
});
