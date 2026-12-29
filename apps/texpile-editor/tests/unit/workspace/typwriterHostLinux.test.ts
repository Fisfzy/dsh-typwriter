import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = createRequire(import.meta.url);
const base = '../../../../../plugin/dsh-typwriter/src/host/';
const { AcpHost } = host(base + 'acp.js');
const { LspHost } = host(base + 'lsp.js');
const { createDispatch } = host(base + 'rpc.js');
const { Terminals } = host(base + 'term.js');
const { targetFor, typstArchiveFor } = host(base + 'tinymist.js');

describe.skipIf(process.platform !== 'linux')('Typwriter host on Linux', () => {
	let root: string;
	let binDir: string;
	let pathDir: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'typwriter-linux-'));
		binDir = join(root, 'plugin bin');
		pathDir = join(root, 'system bin');
		await Promise.all([mkdir(binDir), mkdir(pathDir)]);
		vi.stubEnv('PATH', pathDir);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(root, { recursive: true, force: true });
	});

	async function program(dir: string, name: string, commands: string) {
		const file = join(dir, name);
		await writeFile(file, `#!/bin/sh\n${commands}\n`, { mode: 0o755 });
		return file;
	}

	it('runs a POSIX compile command with plugin and system executables on PATH', async () => {
		await program(binDir, 'typst', "printf 'plugin typst\\n'");
		await program(pathDir, 'latexmk', "printf 'system latexmk\\n'");
		vi.stubEnv('SHELL', '/not-a-posix-shell');
		const emit = vi.fn();
		const terminals = new Terminals(emit, binDir);
		try {
			expect(terminals.spawn({ id: 1, cwd: root })).toEqual({ ok: true, shell: 'sh' });
			expect(emit).toHaveBeenCalledWith('terminal:data', { id: 1, data: `Typwriter shell (sh) · ${root}\r\n` });
			terminals.input({ id: 1, data: 'typst && latexmk\r' });
			await vi.waitFor(() => {
				const stdout = emit.mock.calls
					.slice(2)
					.map(([, payload]) => payload.data)
					.join('');
				expect(stdout).toBe('plugin typst\nsystem latexmk\n');
			});
		} finally {
			terminals.killAll();
		}
	});

	it('resolves and launches PATH Tinymist without counting it as a managed installation', async () => {
		await writeFile(join(binDir, 'tinymist'), 'not an executable');
		await program(binDir, 'typst', "printf 'plugin typst\\n'");
		const command = await program(
			pathDir,
			'tinymist',
			"case \"$1\" in\n  --version) printf 'tinymist 0.15.12\\nTypst Version: 0.15.1\\n';;\n  lsp) typst >/dev/null && printf 'Content-Length: 2\\r\\n\\r\\n{}';;\nesac"
		);
		const dispatch = createDispatch({ binDir });
		expect(await dispatch.call('typst:resolve', [])).toEqual({
			command,
			version: '0.15.12',
			typstVersion: '0.15.1',
			source: 'path'
		});
		expect(await dispatch.call('typst:tinymist:status', [])).toMatchObject({ installed: null });
		const emit = vi.fn();
		const lsp = new LspHost(binDir, emit);
		try {
			expect(lsp.start(root)).toMatchObject({ ok: true, command });
			await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('typst:lsp:message', '{}'));
		} finally {
			lsp.stop();
		}
	});

	it('detects DSH and compiler tools only when the PATH candidate is executable', async () => {
		const acp = new AcpHost(vi.fn(), { binDir });
		await mkdir(join(binDir, 'dsh'));
		expect(acp.detect().dsh).toBe(false);
		await program(pathDir, 'dsh', 'exit 0');
		expect(acp.detect().dsh).toBe(true);

		await writeFile(join(binDir, 'latexmk'), 'not an executable');
		const command = await program(pathDir, 'latexmk', 'exit 0');
		const probes = await createDispatch({ binDir }).call('toolchain:probe', [{ refresh: true }]);
		expect(probes).toContainEqual({ id: 'latexmk', found: true, command, detail: command });
	});

	it('uses KDialog when Zenity is missing and does not reopen after cancellation', async () => {
		await program(pathDir, 'kdialog', "printf 'warning\\n' >&2; printf '%s\\n' \"$4\"");
		const dispatch = createDispatch({ binDir });
		const defaultPath = join(root, 'my paper.pdf');
		expect(await dispatch.call('dialog:saveFile', [{ defaultPath }])).toBe(defaultPath);
		await program(pathDir, 'zenity', 'exit 1');
		expect(await dispatch.call('dialog:saveFile', [{ defaultPath }])).toBeNull();
	});

	it('reveals the parent folder of a file and handles a missing xdg-open', async () => {
		const dispatch = createDispatch({ binDir });
		const target = join(root, 'paper.typ');
		await writeFile(target, '= Paper');
		expect(await dispatch.call('shell:revealItem', [target])).toMatchObject({ ok: false });
		const opened = join(root, 'opened');
		await program(pathDir, 'xdg-open', `printf '%s' "$1" > '${opened}'`);
		expect(await dispatch.call('shell:revealItem', [target])).toEqual({ ok: true });
		await vi.waitFor(async () => expect(await readFile(opened, 'utf8')).toBe(root));
	});
});

describe('Typwriter ACP model selection', () => {
	it('sets a model value from grouped provider options', async () => {
		const acp = new AcpHost(vi.fn());
		acp.sessionId = 'session-1';
		acp.configOptions = [
			{
				id: 'model',
				name: 'Model',
				options: [
					{
						group: 'deepseek-official',
						name: 'DeepSeek API',
						options: [{ name: 'DeepSeek-V4.1-Flash', value: '["deepseek-official","deepseek-flash"]' }]
					}
				]
			}
		];
		const setConfig = vi.fn(async () => true);
		acp.setConfig = setConfig;

		await expect(acp.setModel({ provider: 'deepseek-official', model: 'deepseek-flash' })).resolves.toBe(true);
		expect(setConfig).toHaveBeenCalledExactlyOnceWith('model', '["deepseek-official","deepseek-flash"]');
	});
});

it.each([
	['linux', 'x64', 'x86_64-unknown-linux-musl', '.tar.xz'],
	['linux', 'arm64', 'aarch64-unknown-linux-musl', '.tar.xz'],
	['darwin', 'arm64', 'aarch64-apple-darwin', '.tar.xz'],
	['win32', 'x64', 'x86_64-pc-windows-msvc', '.zip']
])('selects the Typst release archive for %s-%s', (platform, arch, triple, ext) => {
	expect(typstArchiveFor(targetFor(platform, arch))).toEqual({ triple, ext });
});
