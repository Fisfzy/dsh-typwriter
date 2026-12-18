import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { cleanDirList, findExecutable, findTinymist, toolEnv } from './programs.js';

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_COMMAND_OUTPUT = 16 * 1024;
const COMPILE_TIMEOUT_MS = 120_000;
const SKIP_DIRS = new Set(['.git', '.texpile', 'build', 'node_modules', 'out', 'output', '__pycache__']);

export const TYPOWRITER_MCP_TOOLS = [
	{
		name: 'typwriter_status',
		description: 'Inspect the active Typwriter workspace, Typst files, and available toolchain.',
		inputSchema: { type: 'object', properties: { project_root: { type: 'string' } } }
	},
	{
		name: 'typwriter_compile',
		description: 'Compile the active Typwriter project to PDF and return diagnostics and timing.',
		inputSchema: {
			type: 'object',
			properties: {
				project_root: { type: 'string' },
				entry_file: { type: 'string', description: 'Optional .typ file, relative to the active workspace or absolute within it.' }
			}
		}
	},
	{
		name: 'typwriter_export',
		description: 'Export a Typst file to PDF, PNG, or SVG within the active workspace.',
		inputSchema: {
			type: 'object',
			properties: {
				project_root: { type: 'string' },
				entry_file: { type: 'string' },
				format: { type: 'string', enum: ['pdf', 'png', 'svg'] },
				output_path: { type: 'string', description: 'Optional output path within the active workspace.' }
			},
			required: ['entry_file']
		}
	},
	{
		name: 'typwriter_outline',
		description: 'Extract headings, labels, citations, and figures from a Typst file in the active workspace.',
		inputSchema: {
			type: 'object',
			properties: {
				file_path: { type: 'string', description: 'Absolute path or path relative to the active workspace.' },
				project_root: { type: 'string' }
			},
			required: ['file_path']
		}
	}
];

function within(root, target) {
	const rel = relative(root, target);
	return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function ensureWithin(root, target, message = 'Path must stay inside the active Typwriter workspace') {
	if (!within(root, target)) throw new Error(message);
	return target;
}

function resolveCandidate(root, input) {
	if (typeof input !== 'string' || !input.trim()) throw new Error('A path is required');
	const raw = input.trim();
	return resolve(isAbsolute(raw) ? raw : join(root, raw));
}

async function resolveWorkspace(store, inputRoot) {
	const active = await store.getActiveRoot();
	if (!active) throw new Error('No active Typwriter workspace is open');
	const root = await realpath(active);
	const requested = typeof inputRoot === 'string' && inputRoot.trim() ? resolveCandidate(root, inputRoot) : root;
	const requestedReal = await realpath(requested).catch(() => null);
	if (!requestedReal || requestedReal !== root) throw new Error('Tools are limited to the active Typwriter workspace');
	return root;
}

async function resolveInputFile(root, input, extension = null) {
	const candidate = ensureWithin(root, resolveCandidate(root, input));
	const canonical = await realpath(candidate).catch(() => null);
	if (!canonical || !within(root, canonical)) throw new Error(`File not found inside workspace: ${input}`);
	const info = await stat(canonical);
	if (!info.isFile()) throw new Error(`Not a file: ${input}`);
	if (extension && extname(canonical).toLowerCase() !== extension) throw new Error(`Expected a ${extension} file`);
	return canonical;
}

async function safeOutputPath(root, input) {
	const target = ensureWithin(root, resolveCandidate(root, input));
	const parent = dirname(target);
	const segments = relative(root, parent).split(sep).filter(Boolean);
	let current = root;
	for (const segment of segments) {
		current = join(current, segment);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Output path cannot traverse links or non-directories');
		} catch (error) {
			if (error?.code !== 'ENOENT') throw error;
			await mkdir(current).catch((mkdirError) => {
				if (mkdirError?.code !== 'EEXIST') throw mkdirError;
			});
			const info = await lstat(current);
			if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Output path cannot traverse links or non-directories');
		}
	}
	const parentReal = await realpath(parent);
	ensureWithin(root, parentReal);
	try {
		const info = await lstat(target);
		if (info.isSymbolicLink() || !info.isFile()) throw new Error('Output target must be a regular file');
		ensureWithin(root, await realpath(target));
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	return target;
}

async function listTypFiles(root, max = 100) {
	const files = [];
	async function walk(dir, depth) {
		if (depth > 6 || files.length >= max) return;
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			if (files.length >= max) break;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name.toLowerCase())) await walk(full, depth + 1);
			} else if (entry.isFile() && extname(entry.name).toLowerCase() === '.typ') {
				files.push(relative(root, full).split(sep).join('/'));
			}
		}
	}
	await walk(root, 0);
	return files.sort();
}

function parseTypstOutline(text) {
	const headings = [];
	const labels = [];
	const citations = new Set();
	const figures = [];
	let inCode = false;
	for (const [index, line] of text.split(/\r?\n/).entries()) {
		const lineNo = index + 1;
		if (/^\s*```/.test(line)) {
			inCode = !inCode;
			continue;
		}
		if (inCode) continue;
		const heading = /^(=+)\s+(.+?)(?:\s+<([A-Za-z0-9_.:-]+)>)?\s*$/.exec(line);
		if (heading) headings.push({ line: lineNo, level: heading[1].length, title: heading[2].trim(), label: heading[3] || null });
		for (const match of line.matchAll(/<([A-Za-z0-9_.:-]+)>/g)) labels.push({ line: lineNo, label: match[1] });
		for (const match of line.matchAll(/@([A-Za-z0-9_.:-]+)/g)) citations.add(match[1]);
		if (/^\s*#?figure\s*\(/.test(line)) figures.push({ line: lineNo, preview: line.trim().slice(0, 100) });
	}
	return { headings, labels, citations: [...citations].sort(), figures };
}

function runVersion(command) {
	return new Promise((resolveVersion) => {
		let child;
		try {
			child = execFile(command, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => {
				resolveVersion(error ? null : parseToolVersion(stdout || stderr));
			});
		} catch {
			resolveVersion(null);
			return;
		}
		child.on('error', () => resolveVersion(null));
	});
}

export function parseToolVersion(output) {
	const text = String(output ?? '').trim();
	const version = /Build Git Describe:\s*v?([^\s]+)/i.exec(text)?.[1] ?? /^\s*tinymist\s+v?([^\s]+)/im.exec(text)?.[1];
	return version || text.split(/\r?\n/)[0] || null;
}

function runTypstCompile(executable, args, cwd, env) {
	return new Promise((resolveResult) => {
		const started = Date.now();
		let output = '';
		let settled = false;
		let timer;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveResult({ ...result, output: output.trim(), ms: Date.now() - started });
		};
		let child;
		try {
			child = spawn(executable, args, { cwd, env, windowsHide: true });
		} catch (error) {
			finish({ ok: false, code: -1, output: String(error?.message || error) });
			return;
		}
		timer = setTimeout(() => {
			child.kill();
			output += '\n[timeout after 120s]';
			finish({ ok: false, code: -1, output });
		}, COMPILE_TIMEOUT_MS);
		const append = (chunk) => {
			output = (output + String(chunk)).slice(-MAX_COMMAND_OUTPUT);
		};
		child.stdout?.on('data', append);
		child.stderr?.on('data', append);
		child.on('error', (error) => finish({ ok: false, code: -1, output: String(error?.message || error) }));
		child.on('close', (code) => finish({ ok: code === 0, code: code ?? -1, output }));
	});
}

async function readCompileConfig(root) {
	const configDir = join(root, '.texpile');
	try {
		const dirInfo = await lstat(configDir);
		if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new Error('Project config directory cannot be a link');
	} catch (error) {
		if (error?.code === 'ENOENT') return {};
		throw error;
	}
	const configPath = join(configDir, 'config.json');
	try {
		const info = await lstat(configPath);
		if (info.isSymbolicLink() || !info.isFile()) throw new Error('Project config must be a regular file');
		ensureWithin(root, await realpath(configPath));
		return JSON.parse(await readFile(configPath, 'utf8')) ?? {};
	} catch (error) {
		if (error?.code === 'ENOENT') return {};
		throw error;
	}
}

async function readVersion(executable) {
	return executable ? runVersion(executable) : null;
}

export class TypwriterMcpServer {
	constructor({ store, compiler, binDir, getExtraDirs = () => [], logger, version = '0.0.0' }) {
		this.store = store;
		this.compiler = compiler;
		this.binDir = binDir;
		this.getExtraDirs = getExtraDirs;
		this.logger = logger;
		this.version = version;
		this.token = randomBytes(32).toString('hex');
		this.server = null;
		this.origin = null;
		this.url = null;
	}

	async #listen() {
		if (this.server?.listening) return;
		this.server = createServer((req, res) => {
			void this.#handle(req, res).catch((error) => {
				if (!res.headersSent) this.#send(res, 500, { error: 'internal error' });
				else res.end();
				this.logger?.write?.(`[mcp] request failed: ${String(error?.message || error)}`);
			});
		});
		await new Promise((resolveListen, rejectListen) => {
			this.server.once('error', rejectListen);
			this.server.listen(0, '127.0.0.1', () => {
				this.server.off('error', rejectListen);
				resolveListen();
			});
		});
		const address = this.server.address();
		if (!address || typeof address === 'string') throw new Error('Could not bind local MCP server');
		this.origin = `http://127.0.0.1:${address.port}`;
		this.url = `${this.origin}/mcp`;
	}

	async connection() {
		await this.#listen();
		return {
			type: 'http',
			name: 'typwriter',
			url: this.url,
			headers: [{ name: 'Authorization', value: `Bearer ${this.token}` }]
		};
	}

	async close() {
		const server = this.server;
		this.server = null;
		this.url = null;
		this.origin = null;
		if (!server?.listening) return;
		await new Promise((resolveClose) => {
			server.close(() => resolveClose());
			server.closeAllConnections?.();
		});
	}

	#send(res, status, body = undefined) {
		const headers = {
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		};
		if (body === undefined) {
			res.writeHead(status, headers).end();
			return;
		}
		res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify(body));
	}

	#authorized(req) {
		const raw = req.headers.authorization;
		if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return false;
		const actual = Buffer.from(raw.slice(7));
		const expected = Buffer.from(this.token);
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	}

	async #handle(req, res) {
		if (req.url !== '/mcp') return this.#send(res, 404, { error: 'not found' });
		if (req.method !== 'POST') {
			res.setHeader('allow', 'POST');
			return this.#send(res, 405, { error: 'method not allowed' });
		}
		const address = this.server.address();
		if (req.headers.host !== `127.0.0.1:${address.port}`) return this.#send(res, 403, { error: 'invalid host' });
		const origin = req.headers.origin;
		if (origin && origin !== this.origin) return this.#send(res, 403, { error: 'invalid origin' });
		if (!this.#authorized(req)) return this.#send(res, 401, { error: 'unauthorized' });
		if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) {
			return this.#send(res, 415, { error: 'application/json required' });
		}
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) return this.#send(res, 413, { error: 'request too large' });
			chunks.push(chunk);
		}
		let message;
		try {
			message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		} catch {
			return this.#send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
		}
		if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
			return this.#send(res, 400, { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid Request' } });
		}
		const hasId = Object.hasOwn(message, 'id');
		if (!hasId) return this.#send(res, 202);
		try {
			const result = await this.#dispatch(message);
			return this.#send(res, 200, { jsonrpc: '2.0', id: message.id, result });
		} catch (error) {
			return this.#send(res, 200, {
				jsonrpc: '2.0',
				id: message.id,
				error: { code: Number.isInteger(error?.code) ? error.code : -32603, message: String(error?.message || 'Internal error') }
			});
		}
	}

	async #dispatch(message) {
		if (message.method === 'initialize') {
			const requestedVersion = message.params?.protocolVersion;
			const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
			const version = supportedVersions.includes(requestedVersion) ? requestedVersion : '2025-03-26';
			return {
				protocolVersion: version,
				capabilities: { tools: {} },
				serverInfo: { name: 'dsh-typwriter', version: this.version }
			};
		}
		if (message.method === 'ping') return {};
		if (message.method === 'tools/list') return { tools: TYPOWRITER_MCP_TOOLS };
		if (message.method !== 'tools/call') throw Object.assign(new Error('Method not found'), { code: -32601 });
		const name = message.params?.name;
		const args = message.params?.arguments && typeof message.params.arguments === 'object' ? message.params.arguments : {};
		try {
			const value = await this.#callTool(name, args);
			return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
		} catch (error) {
			return { isError: true, content: [{ type: 'text', text: String(error?.message || 'Tool call failed') }] };
		}
	}

	async #callTool(name, args) {
		if (!TYPOWRITER_MCP_TOOLS.some((tool) => tool.name === name)) throw new Error(`Unknown tool: ${name}`);
		if (name === 'typwriter_status') return this.#status(args);
		if (name === 'typwriter_compile') return this.#compile(args);
		if (name === 'typwriter_export') return this.#export(args);
		return this.#outline(args);
	}

	#extraDirs() {
		try {
			const dirs = this.getExtraDirs();
			return cleanDirList(Array.isArray(dirs) ? dirs : []);
		} catch {
			return [];
		}
	}

	async #status(args) {
		const active = await this.store.getActiveRoot();
		const root = active ? await resolveWorkspace(this.store, args.project_root) : null;
		if (!active && args.project_root) throw new Error('No active Typwriter workspace is open');
		const extraDirs = this.#extraDirs();
		const tinymist = findTinymist(this.binDir, false, extraDirs);
		const typst = findExecutable('typst', { binDir: this.binDir, extraDirs }) ?? tinymist?.command ?? null;
		const [tinymistVersion, typstVersion, typFiles] = await Promise.all([
			readVersion(tinymist?.command),
			readVersion(typst),
			root ? listTypFiles(root) : []
		]);
		return {
			active_root: active,
			inspected_root: root,
			typ_files: typFiles,
			toolchain: {
				tinymist: {
					available: Boolean(tinymist?.command),
					path: tinymist?.command || null,
					source: tinymist?.source || null,
					version: tinymistVersion
				},
				typst: { available: Boolean(typst), path: typst || null, version: typstVersion },
				toolchain_dirs: extraDirs
			}
		};
	}

	async #compile(args) {
		const root = await resolveWorkspace(this.store, args.project_root);
		const files = await listTypFiles(root, 40);
		let entry = typeof args.entry_file === 'string' && args.entry_file.trim() ? args.entry_file : null;
		if (!entry) entry = files.find((file) => /(^|\/)(main|paper|thesis)\.typ$/i.test(file)) || files[0];
		if (!entry) return { ok: false, error: 'no-main', ms: 0 };
		const saved = await resolveInputFile(root, entry, '.typ');
		const config = await readCompileConfig(root);
		let main = null;
		if (typeof config.main === 'string' && config.main.trim() && /\.typ$/i.test(config.main)) {
			main = await resolveInputFile(root, config.main, '.typ');
		}
		const stem = (main || saved)
			.replace(/\\/g, '/')
			.split('/')
			.pop()
			.replace(/\.[^.]+$/, '');
		const output =
			typeof config.outputs?.pdf === 'string' && config.outputs.pdf.trim() ? config.outputs.pdf.trim() : join('output', `${stem}.pdf`);
		const outputPath = await safeOutputPath(root, output);
		return this.compiler.compile(root, {
			saved,
			mainOverride: main || saved,
			outputOverride: outputPath,
			confinePaths: true,
			ignoreProjectConfig: true
		});
	}

	async #export(args) {
		const root = await resolveWorkspace(this.store, args.project_root);
		const entry = await resolveInputFile(root, args.entry_file, '.typ');
		const format = ['pdf', 'png', 'svg'].includes(args.format) ? args.format : 'pdf';
		const extraDirs = this.#extraDirs();
		const executable = findExecutable('typst', { binDir: this.binDir, extraDirs }) ?? findTinymist(this.binDir, false, extraDirs)?.command;
		if (!executable) throw new Error('Neither typst nor tinymist executable was found');
		const stem = entry
			.replace(/\\/g, '/')
			.split('/')
			.pop()
			.replace(/\.[^.]+$/, '');
		const defaultOutput = format === 'pdf' ? join('output', `${stem}.pdf`) : join('output', `${stem}-{p}.${format}`);
		const outputPath = await safeOutputPath(root, args.output_path || defaultOutput);
		const result = await runTypstCompile(
			executable,
			['compile', '--root', root, '--format', format, entry, outputPath],
			root,
			toolEnv(this.binDir, [], extraDirs)
		);
		return { ...result, output_path: outputPath, format };
	}

	async #outline(args) {
		const root = await resolveWorkspace(this.store, args.project_root);
		const target = await resolveInputFile(root, args.file_path, '.typ');
		const info = await stat(target);
		if (info.size > MAX_SOURCE_BYTES) throw new Error('Typst source exceeds the 2 MiB outline limit');
		return { file: target, ...parseTypstOutline(await readFile(target, 'utf8')) };
	}
}
