import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { after, describe, it } from 'node:test';
import { buildToolEnv, findDshCli, findExecutable, findTinymist, resolveToolDirs } from '../src/host/programs.js';
import { AcpHost } from '../src/host/acp.js';
import { parseToolVersion, TypwriterMcpServer } from '../src/host/mcp-tools.js';
import { createDispatch } from '../src/host/rpc.js';
import { verifyArchiveSha256 } from '../src/host/tinymist.js';
import { TypstProjectCompiler } from '../src/host/typst-compile.js';

async function tempDir(prefix) {
	return mkdtemp(join(tmpdir(), prefix));
}

function executableName(name) {
	return process.platform === 'win32' ? `${name}.exe` : name;
}

async function touchExecutable(dir, name) {
	await mkdir(dir, { recursive: true });
	const file = join(dir, executableName(name));
	await writeFile(file, 'test');
	// programs.js 的 isProgram 在非 Windows 上要 X_OK（accessSync(path, constants.X_OK)）；
	// writeFile 落盘的是 0o666，没有 x 位的话 findExecutable 会把这些假工具当成不存在
	if (process.platform !== 'win32') await chmod(file, 0o755);
	return file;
}

async function requestMcp(config, method, params = {}, id = 1, extraHeaders = {}) {
	const response = await fetch(config.url, {
		method: 'POST',
		headers: {
			...Object.fromEntries(config.headers.map((header) => [header.name, header.value])),
			'content-type': 'application/json',
			...extraHeaders
		},
		body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
	});
	const body = response.status === 202 ? null : await response.json();
	return { response, body };
}

describe('tool version parsing', () => {
	it('extracts tinymist versions from its multiline version output', () => {
		assert.equal(parseToolVersion('tinymist\nBuild Git Describe: v0.15.12\nTypst Version: 0.15.1'), '0.15.12');
		assert.equal(parseToolVersion('typst 0.15.1 (9dfd3a08)'), 'typst 0.15.1 (9dfd3a08)');
	});
});

describe('toolchain resolution', () => {
	it('prefers configured, managed, bundled, then PATH directories', async (t) => {
		const root = await tempDir('typwriter-tools-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const user = join(root, 'user');
		const managed = join(root, 'managed');
		const bundled = join(root, 'bundled');
		const system = join(root, 'system');
		const env = { Path: system };
		const userTool = await touchExecutable(user, 'typst');
		await touchExecutable(managed, 'typst');
		await touchExecutable(bundled, 'typst');
		await touchExecutable(system, 'typst');
		await touchExecutable(user, 'tinymist');

		assert.equal(findExecutable('typst', { extraDirs: [user], binDir: managed, pluginBin: bundled, env }), userTool);
		assert.equal(findTinymist(managed, false, [user], { pluginBin: bundled, env })?.source, 'user');
		assert.deepEqual(resolveToolDirs({ extraDirs: [user], binDir: managed, pluginBin: bundled, env }), [user, managed, bundled, system]);
	});

	it('builds child PATH without mutating the inherited environment', async (t) => {
		const root = await tempDir('typwriter-path-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const user = join(root, 'user');
		const managed = join(root, 'managed');
		const system = join(root, 'system');
		for (const dir of [user, managed, system]) await mkdir(dir, { recursive: true });
		const env = { Path: system, KEEP: 'value' };
		const child = buildToolEnv({ extraDirs: [user], binDir: managed, windowsDirs: [system], env, pluginBin: join(root, 'missing') });
		assert.equal(child.PATH, [user, managed, system].join(delimiter));
		assert.equal(child.Path, undefined);
		assert.equal(child.KEEP, 'value');
		assert.equal(env.Path, system);
	});
});

describe('RPC toolchain handlers', () => {
	it('resolves tools when dispatch is created without a store', async (t) => {
		const root = await tempDir('typwriter-rpc-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const dispatch = createDispatch({ binDir: root });

		assert.equal(await dispatch.call('typst:resolve', []), null);
		assert.ok(Array.isArray(await dispatch.call('toolchain:probe', [{ refresh: true }])));
	});
});

describe('tinymist archive verification', () => {
	it('accepts the pinned digest and deletes a mismatched archive', async (t) => {
		const root = await tempDir('typwriter-checksum-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const archive = join(root, 'asset.zip');
		await writeFile(archive, 'verified archive');
		const good = '040a1170825ade3ff37b189dd280153ecfafb99ee929d1cbebb40fe135afdf26';
		await verifyArchiveSha256(archive, 'asset.zip', { 'asset.zip': good });
		await assert.rejects(verifyArchiveSha256(archive, 'asset.zip', { 'asset.zip': '0'.repeat(64) }), { reason: 'checksum' });
		await assert.rejects(stat(archive), { code: 'ENOENT' });
	});
});

describe('confined shared compiler', () => {
	it('rejects an output or source path that escapes the project root', async (t) => {
		const root = await tempDir('typwriter-compiler-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const main = join(root, 'main.typ');
		await writeFile(main, '= Title');
		const compiler = new TypstProjectCompiler({ binDir: join(root, 'bin'), logger: null, store: null });
		const rootReal = await realpath(root);

		const validSource = await compiler.compile(root, {
			saved: main,
			mainOverride: await realpath(main),
			outputOverride: join(rootReal, 'output.pdf'),
			confinePaths: true,
			ignoreProjectConfig: true
		});
		assert.ok(validSource.ok || validSource.error === 'unsupported');

		const savedSource = await compiler.compile(root, {
			saved: main,
			outputOverride: join(rootReal, 'saved-output.pdf'),
			confinePaths: true,
			ignoreProjectConfig: true
		});
		assert.ok(savedSource.ok || savedSource.error === 'unsupported');

		const outputEscape = await compiler.compile(root, {
			saved: main,
			mainOverride: main,
			outputOverride: join(root, '..', 'outside.pdf'),
			confinePaths: true,
			ignoreProjectConfig: true
		});
		assert.equal(outputEscape.error, 'compile-failed');
		assert.match(outputEscape.detail, /Output path must stay inside/);

		const sourceEscape = await compiler.compile(root, {
			saved: main,
			mainOverride: join(root, '..', 'outside.typ'),
			outputOverride: join(root, 'output.pdf'),
			confinePaths: true,
			ignoreProjectConfig: true
		});
		assert.equal(sourceEscape.error, 'compile-failed');
		assert.match(sourceEscape.detail, /Input path must stay inside/);
	});
});

describe('authenticated Typwriter MCP endpoint', () => {
	const servers = [];
	after(async () => Promise.all(servers.map((server) => server.close())));

	it('limits tools to the active workspace and returns outline data', async (t) => {
		const root = await tempDir('typwriter-mcp-');
		t.after(() => rm(root, { recursive: true, force: true }));
		await writeFile(join(root, 'main.typ'), '= Intro <intro>\n@cite\n#figure(image("x.png"))\n```\n= ignored\n```');
		const server = new TypwriterMcpServer({
			store: { getActiveRoot: async () => root },
			compiler: { compile: async () => ({ ok: true }) },
			binDir: join(root, 'bin')
		});
		servers.push(server);
		const config = await server.connection();

		const denied = await fetch(config.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
		assert.equal(denied.status, 401);
		const tools = await requestMcp(config, 'tools/list');
		assert.deepEqual(
			tools.body.result.tools.map((tool) => tool.name),
			['typwriter_status', 'typwriter_compile', 'typwriter_export', 'typwriter_outline']
		);
		const outline = await requestMcp(config, 'tools/call', { name: 'typwriter_outline', arguments: { file_path: 'main.typ' } });
		const value = JSON.parse(outline.body.result.content[0].text);
		assert.equal(relative(await realpath(root), value.file), 'main.typ');
		assert.deepEqual(
			value.headings.map(({ title }) => title),
			['Intro']
		);
		assert.deepEqual(value.labels, [{ line: 1, label: 'intro' }]);
		assert.deepEqual(value.citations, ['cite']);
		assert.equal(value.figures.length, 1);

		const escaped = await requestMcp(config, 'tools/call', { name: 'typwriter_outline', arguments: { file_path: '../outside.typ' } });
		assert.equal(escaped.body.result.isError, true);
		assert.match(escaped.body.result.content[0].text, /inside the active Typwriter workspace/);
		const wrongOrigin = await requestMcp(config, 'ping', {}, 2, { origin: 'https://invalid.example' });
		assert.equal(wrongOrigin.response.status, 403);
	});

	it('passes a validated, confined compile request to the shared compiler', async (t) => {
		const root = await tempDir('typwriter-mcp-compile-');
		t.after(() => rm(root, { recursive: true, force: true }));
		await writeFile(join(root, 'main.typ'), '= Title');
		await mkdir(join(root, '.texpile'));
		await writeFile(join(root, '.texpile', 'config.json'), JSON.stringify({ main: 'main.typ', outputs: { pdf: 'build/final.pdf' } }));
		let compileArgs;
		const server = new TypwriterMcpServer({
			store: { getActiveRoot: async () => root },
			compiler: {
				compile: async (_root, args) => {
					compileArgs = args;
					return { ok: true };
				}
			},
			binDir: join(root, 'bin')
		});
		servers.push(server);
		const config = await server.connection();
		const result = await requestMcp(config, 'tools/call', { name: 'typwriter_compile', arguments: {} });
		assert.equal(JSON.parse(result.body.result.content[0].text).ok, true);
		assert.equal(compileArgs.confinePaths, true);
		assert.equal(compileArgs.ignoreProjectConfig, true);
		const rootReal = await realpath(root);
		assert.equal(compileArgs.mainOverride, join(rootReal, 'main.typ'));
		assert.equal(compileArgs.outputOverride, join(rootReal, 'build', 'final.pdf'));

		await writeFile(join(root, '.texpile', 'config.json'), JSON.stringify({ outputs: { pdf: '../outside.pdf' } }));
		const escaped = await requestMcp(config, 'tools/call', { name: 'typwriter_compile', arguments: {} });
		assert.equal(escaped.body.result.isError, true);
		assert.match(escaped.body.result.content[0].text, /inside the active Typwriter workspace/);
	});

	it('reports no active workspace instead of inspecting the host process directory', async () => {
		const server = new TypwriterMcpServer({
			store: { getActiveRoot: async () => null },
			compiler: { compile: async () => ({ ok: true }) },
			binDir: null
		});
		servers.push(server);
		const config = await server.connection();
		const status = await requestMcp(config, 'tools/call', { name: 'typwriter_status', arguments: {} });
		const value = JSON.parse(status.body.result.content[0].text);
		assert.equal(value.active_root, null);
		assert.equal(value.inspected_root, null);
		assert.deepEqual(value.typ_files, []);
	});
});

describe('ACP HTTP MCP registration', () => {
	it('passes the authenticated Typwriter server to session/new when HTTP MCP is supported', async (t) => {
		const root = await tempDir('typwriter-acp-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const mcpServer = {
			type: 'http',
			name: 'typwriter',
			url: 'http://127.0.0.1:43210/mcp',
			headers: [{ name: 'Authorization', value: 'Bearer test-token' }]
		};
		const configOptions = [{ id: 'model', name: 'Model' }];
		const requests = [];
		const spawn = () => {
			const child = new EventEmitter();
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.stdin = new Writable({
				write(chunk, _encoding, callback) {
					const request = JSON.parse(chunk.toString());
					requests.push(request);
					const result = request.method === 'initialize'
						? { agentCapabilities: { mcpCapabilities: { http: true } } }
						: { sessionId: 'mock-session', configOptions };
					child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
					callback();
				}
			});
			child.kill = () => {
				child.emit('close', 0);
				return true;
			};
			return child;
		};
		const host = new AcpHost(() => {}, {
			spawn,
			workspace: () => root,
			mcpServer: async () => mcpServer
		});
		host.detect = () => ({ dsh: true });
		t.after(() => host.close());

		assert.deepEqual(await host.start(), { ok: true, agent: 'dsh' });
		const newSession = requests.find((request) => request.method === 'session/new');
		assert.deepEqual(newSession?.params.mcpServers, [mcpServer]);
		assert.deepEqual(host.configOptions, configOptions);
	});
});

async function touchCli(file) {
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
	await chmod(file, 0o755);
	return file;
}

function mockAcpSpawn(calls) {
	return (command, args, options) => {
		calls.push({ command, args, options });
		const child = new EventEmitter();
		child.stdout = new PassThrough();
		child.stderr = new PassThrough();
		child.stdin = new Writable({
			write(chunk, _encoding, callback) {
				const request = JSON.parse(chunk.toString());
				const result = request.method === 'initialize'
					? { agentCapabilities: {} }
					: { sessionId: 'mock-session' };
				child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
				callback();
			}
		});
		child.kill = () => {
			child.emit('close', 0);
			return true;
		};
		return child;
	};
}

describe('dsh CLI resolution', () => {
	it('prefers explicit commands and PATH before the desktop bundled CLI', async (t) => {
		const root = await tempDir('typwriter-dsh-priority-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const pathDir = join(root, 'path-bin');
		const explicit = await touchCli(join(root, 'explicit', 'my-dsh'));
		const customOnPath = await touchCli(join(pathDir, 'custom-dsh'));
		const pathDsh = await touchCli(join(pathDir, 'dsh'));
		const execPath = join(root, 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness');
		await touchCli(join(root, 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'));
		const env = { PATH: pathDir };

		assert.equal(findDshCli(explicit, { env, execPath, platform: 'darwin' }), explicit);
		assert.equal(findDshCli({ command: 'custom-dsh', env, execPath, platform: 'darwin' }), customOnPath);
		assert.equal(findDshCli({ env, execPath, platform: 'darwin' }), pathDsh);
	});

	it('derives bundled CLI paths from execPath on macOS, Windows, and Linux layouts', async (t) => {
		const root = await tempDir('typwriter-dsh-exec-');
		t.after(() => rm(root, { recursive: true, force: true }));

		const macExec = join(root, 'mac', 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness');
		const macCli = await touchCli(join(root, 'mac', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'));
		assert.equal(findDshCli({ env: { PATH: '' }, execPath: macExec, platform: 'darwin' }), macCli);

		const winExec = join(root, 'win', 'DeepSeek Harness.exe');
		const winCli = await touchCli(join(root, 'win', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
		assert.equal(findDshCli({ env: { PATH: '' }, execPath: winExec, platform: 'win32' }), winCli);

		const linuxExec = join(root, 'linux', 'deepseek-harness');
		const linuxCli = await touchCli(join(root, 'linux', 'resources', 'runtime', 'cli', 'bin', 'dsh'));
		assert.equal(findDshCli({ env: { PATH: '' }, execPath: linuxExec, platform: 'linux' }), linuxCli);
	});

	it('derives bundled CLI from DSH_INSTALL_DIR and tolerates missing environment values', async (t) => {
		const root = await tempDir('typwriter-dsh-install-dir-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const isolatedPluginBin = join(root, 'missing-plugin-bin');

		const resources = join(root, 'Contents', 'Resources');
		const installDir = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh');
		const cli = await touchCli(join(resources, 'runtime', 'cli', 'bin', 'dsh'));
		assert.equal(
			findDshCli({
				env: { DSH_INSTALL_DIR: `"${installDir}"` },
				execPath: join(root, 'elsewhere', 'node'),
				platform: 'darwin',
				pluginBin: isolatedPluginBin
			}),
			cli
		);

		const winResources = join(root, 'win', 'resources');
		const winInstallDir = join(winResources, 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh');
		const winCli = await touchCli(join(winResources, 'runtime', 'cli', 'bin', 'dsh.cmd'));
		assert.equal(
			findDshCli({ env: { DSH_INSTALL_DIR: winInstallDir }, execPath: '', platform: 'win32', pluginBin: isolatedPluginBin }),
			winCli
		);

		assert.equal(
			findDshCli({ env: {}, execPath: '', platform: 'darwin', pluginBin: isolatedPluginBin }),
			null
		);
		assert.equal(
			findDshCli({ env: null, execPath: null, platform: 'darwin', pluginBin: isolatedPluginBin }),
			null
		);
	});

	it('uses the resolved CLI in AcpHost detect() and spawn while keeping custom commands and args', async (t) => {
		const root = await tempDir('typwriter-acp-resolve-');
		t.after(() => rm(root, { recursive: true, force: true }));
		const ws = join(root, 'workspace');
		const emptyPath = join(root, 'empty-path');
		await mkdir(ws, { recursive: true });
		await mkdir(emptyPath, { recursive: true });
		const execPath = join(root, 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness');
		const bundledCli = await touchCli(join(root, 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'));
		const common = { env: { PATH: emptyPath }, execPath, platform: 'darwin', binDir: join(root, 'missing-bin') };

		const defaultCalls = [];
		const defaultHost = new AcpHost(() => {}, {
			...common,
			command: 'dsh',
			spawn: mockAcpSpawn(defaultCalls),
			workspace: () => ws
		});
		t.after(() => defaultHost.close());
		assert.equal(defaultHost.command, bundledCli);
		assert.equal(defaultHost.detect().dsh, true);
		assert.deepEqual(await defaultHost.start(), { ok: true, agent: 'dsh' });
		assert.equal(defaultCalls.length, 1);
		assert.equal(defaultCalls[0].command, bundledCli);
		assert.deepEqual(defaultCalls[0].args, ['--profile', 'acp']);
		assert.equal(defaultCalls[0].options.cwd, ws);

		const omittedHost = new AcpHost(() => {}, { ...common, spawn: mockAcpSpawn([]), workspace: () => ws });
		t.after(() => omittedHost.close());
		assert.equal(omittedHost.command, bundledCli);
		assert.equal(omittedHost.detect().dsh, true);

		const customCalls = [];
		const customHost = new AcpHost(() => {}, {
			...common,
			command: 'custom-dsh',
			argsFor: () => ['--profile', 'acp', '--custom'],
			spawn: mockAcpSpawn(customCalls),
			detect: () => ({ dsh: true, marker: 'stub' }),
			workspace: () => ws
		});
		t.after(() => customHost.close());
		assert.equal(customHost.command, 'custom-dsh');
		assert.deepEqual(customHost.detect(), { dsh: true, marker: 'stub' });
		assert.deepEqual(await customHost.start(), { ok: true, agent: 'dsh' });
		assert.equal(customCalls.length, 1);
		assert.equal(customCalls[0].command, 'custom-dsh');
		assert.deepEqual(customCalls[0].args, ['--profile', 'acp', '--custom']);
	});
});
