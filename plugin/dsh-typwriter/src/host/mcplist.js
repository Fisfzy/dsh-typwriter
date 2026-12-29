// AGENT 对话外接 MCP 服务器的管理：配置的源头是插件设置（typwriter 的 settings.json），
// 派生物是 DSH 的 profile patch（<home>/profiles/acp/cordis.patch.yml）里带 MANAGED_MARK 的
// 那一段 insert——每次增删改只重生成这一段，保留文件里其余条目与注释（例如模型选择、权限预设）。
// profile 的 patch 热重载或新会话启动时生效（restartAgentSession 即重启）。
//
// 一个 MCP server = patch 里一条 @deepseek-ai/dsh-mcp-client 插件条目（streamable-http +
// Bearer 头）。Zotero 联动的 token 可从 llm-for-zotero 写在 Zotero prefs 里的值自动读出。
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** @typedef {{name: string, url: string, token: string}} McpServer */

const MANAGED_MARK = '# typwriter-mcp-managed';
const PATCH_FILE = ['profiles', 'acp', 'cordis.patch.yml'];

async function readJson(file) {
	try {
		return JSON.parse(await readFile(file, 'utf8'));
	} catch {
		return null;
	}
}

/** 设置里的服务器列表；缺省为空 */
export async function mcpList(settings) {
	const list = settings?.mcpServers;
	return Array.isArray(list)
		? list.filter((s) => s && typeof s.name === 'string' && typeof s.url === 'string').map((s) => ({ name: s.name, url: s.url, token: typeof s.token === 'string' ? s.token : '' }))
		: [];
}

/** dsh-mcp-client 的 serverName 须匹配 /^[A-Za-z0-9_-]{1,32}$/ 且在同一作用域内唯一；
 *  返回设置用的 name 不动，这里只生成派生 patch 用的唯一短标识。 */
function uniqueToken(raw, fallback, used) {
	let base = String(raw).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
	if (!base) base = fallback;
	base = base.slice(0, 32);
	let candidate = base;
	let n = 2;
	while (used.has(candidate.toLowerCase())) {
		const suffix = `-${n++}`;
		candidate = base.slice(0, 32 - suffix.length) + suffix;
	}
	used.add(candidate.toLowerCase());
	return candidate;
}

function managedBlockLines(clean) {
	const lines = [
		MANAGED_MARK,
		'# 本段由 Typwriter 偏好设置（AI 助手 → MCP 服务器）生成管理，文件内其余条目原样保留。',
		'# 每个 MCP server 是一条 dsh-mcp-client 插件条目；改后重启 AGENT 对话生效。'
	];
	if (clean.length === 0) return lines;
	lines.push('- insert:');
	const usedIds = new Set();
	const usedNames = new Set();
	clean.forEach((s, index) => {
		const id = uniqueToken(`mcp-${s.name.toLowerCase()}`, `mcp-server-${index + 1}`, usedIds);
		const serverName = uniqueToken(s.name, `server-${index + 1}`, usedNames);
		lines.push(`    - id: ${id}`);
		lines.push(`      name: '@deepseek-ai/dsh-mcp-client'`);
		lines.push('      config:');
		// JSON.stringify 输出即合法 YAML 1.2 双引号字符串，保证 serverName/url 解析为 string
		lines.push(`        serverName: ${JSON.stringify(serverName)}`);
		lines.push('        transport: streamable-http');
		lines.push(`        url: ${JSON.stringify(s.url)}`);
		if (s.token) {
			lines.push('        headers:');
			// token 走 YAML 单引号：内部单引号转义为两个单引号
			lines.push(`          Authorization: 'Bearer ${s.token.replaceAll("'", "''")}'`);
		} else {
			lines.push('        headers: {}');
		}
	});
	return lines;
}

/** 只替换 MANAGED_MARK 管理段；无管理段时替换纯 [] 或追加，绝不清空其他条目 */
function withManagedBlock(prev, clean) {
	const eol = prev !== null && prev.includes('\r\n') ? '\r\n' : '\n';
	const block = clean.length ? managedBlockLines(clean) : [];
	if (prev === null) {
		return (block.length ? block : ['[]']).join(eol) + eol;
	}
	const lines = prev.split(/\r?\n/);
	const markIdx = lines.findIndex((l) => l.includes(MANAGED_MARK));
	if (markIdx < 0) {
		if (block.length === 0) return prev;
		const emptyIdx = lines.findIndex((l) => /^\[\]\s*(?:#.*)?$/.test(l));
		let next;
		if (emptyIdx >= 0) {
			next = lines.slice(0, emptyIdx).concat(block, lines.slice(emptyIdx + 1));
		} else {
			let pos = lines.length;
			while (pos > 0 && !lines[pos - 1].trim()) pos--;
			next = pos === 0 ? block : lines.slice(0, pos).concat([''], block);
		}
		return next.join(eol).replace(/(?:\r?\n)*$/, '') + eol;
	}
	// 管理段 = 标记注释 + 紧随的 insert 块或旧版纯 [] 行；不能吞掉后面的非托管条目。
	let contentIdx = -1;
	for (let i = markIdx + 1; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!t || t.startsWith('#')) continue;
		contentIdx = i;
		break;
	}
	let endIdx = contentIdx >= 0 ? contentIdx : lines.length;
	if (contentIdx >= 0) {
		const head = lines[contentIdx].trim();
		if (/^\[\]\s*(?:#.*)?$/.test(head)) {
			endIdx = contentIdx + 1;
		} else if (/^-\s*insert\s*:/.test(head)) {
			let rawEnd = lines.length;
			for (let i = contentIdx + 1; i < lines.length; i++) {
				const line = lines[i];
				if (!line.trim()) continue;
				if (!/^\s/.test(line)) { rawEnd = i; break; }
			}
			endIdx = rawEnd;
		} else {
			// 只有标记注释、没有管理内容：只删标记注释，保留后面的非托管条目。
			endIdx = contentIdx;
		}
	}
	let next = lines.slice(0, markIdx).concat(block, lines.slice(endIdx));
	// 移除空管理段后若只剩注释/空行，补回 []，保证顶层仍是 YAML 数组
	const hasContent = next.some((l) => l.trim() && !l.trim().startsWith('#'));
	if (!hasContent) next = [...next.filter((l) => l.trim()), '[]'];
	return next.join(eol).replace(/(?:\r?\n)*$/, '') + eol;
}

/** 生成 DSH profile patch（Typwriter 管理段）并返回规范化后的列表；
 * 设置持久化由调用方（rpc 层）负责——设置是源头，patch 是派生物。 */
export async function mcpSet(servers, dshHome) {
	const clean = (Array.isArray(servers) ? servers : [])
		.filter((s) => s && typeof s.name === 'string' && s.name.trim() && typeof s.url === 'string' && s.url.trim())
		.map((s) => ({ name: s.name.trim(), url: s.url.trim(), token: typeof s.token === 'string' ? s.token.trim() : '' }));
	const home = dshHome();
	const file = join(home, ...PATCH_FILE);
	const prev = await readFile(file, 'utf8').catch(() => null);
	const next = withManagedBlock(prev, clean);
	if (next !== prev) {
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, next, 'utf8');
	}
	return { ok: true, servers: clean, patch: file };
}

/** 连通测试：对 streamable-http 端点做一次 MCP initialize 握手，返回 server 信息与工具数 */
export async function mcpTest(server) {
	const url = typeof server?.url === 'string' ? server.url : '';
	if (!url) return { ok: false, error: 'missing url' };
	const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
	if (server.token) headers.Authorization = `Bearer ${server.token}`;
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), 6000);
	// streamable-http 的会话用 DELETE 收尾：initialize 建的 session 不关会在服务端
	// 堆积（实测把 llm-for-zotero 的服务池拖死过），测试必须自己清理
	let session = null;
	try {
		let res = await fetch(url, {
			method: 'POST',
			headers,
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'typwriter', version: '0.1.0' } } }),
			signal: ctrl.signal
		});
		session = res.headers.get('mcp-session-id');
		if (session) headers['mcp-session-id'] = session;
		const parse = (t) => {
			try {
				return JSON.parse(t);
			} catch {
				// streamable-http 可能以 SSE 帧返回：取 data: 行拼 JSON
				const m = /data:\s*(\{.*\})/.exec(t);
				return m ? JSON.parse(m[1]) : null;
			}
		};
		const init = parse(await res.text());
		if (!res.ok || !init?.result) return { ok: false, error: `HTTP ${res.status}` + (init?.error ? ` ${init.error.message}` : '') };
		let tools = null;
		if (session) {
			await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: ctrl.signal }).catch(() => {});
			res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), signal: ctrl.signal });
			tools = parse(await res.text())?.result?.tools?.length ?? null;
		}
		return { ok: true, serverInfo: init.result.serverInfo ?? null, tools };
	} catch (e) {
		return { ok: false, error: e?.name === 'AbortError' ? '超时（服务器无响应）' : String(e?.message || e) };
	} finally {
		// 无论成败都关掉这次握手建立的会话
		if (session) await fetch(url, { method: 'DELETE', headers }).catch(() => {});
		clearTimeout(timer);
	}
}

/** llm-for-zotero 的 MCP token：它写在 Zotero prefs.js 里（codexZoteroMcpBearerToken）。
 * 找不到返回 null，UI 让用户手填。 */
export async function zoteroMcpToken() {
	const dir = join(homedir(), 'AppData', 'Roaming', 'Zotero', 'Zotero', 'Profiles');
	if (!existsSync(dir)) return null;
	let token = null;
	for (const p of await readdir(dir).catch(() => [])) {
		const prefs = await readFile(join(dir, p, 'prefs.js'), 'utf8').catch(() => '');
		const m = /llmforzotero\.codexZoteroMcpBearerToken",\s*"([0-9a-f]+)"/.exec(prefs);
		if (m) {
			token = m[1];
			break;
		}
	}
	return token;
}
