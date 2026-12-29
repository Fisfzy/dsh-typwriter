// 读取本机 DSH 的技能与插件清单，供偏好设置的「论文助手预设」选择。
// - 技能：<home>/skills/<id>/SKILL.md 的 frontmatter（name/description）
// - 插件：<home>/profiles/desktop/package.json 的 dependencies；是否在 bundles 里 = 是否启用
// - 模型：安装包 pi-ai catalog 过滤有凭证 provider；当前选择读 profile cordis.patch.yml 的 agent-default-model
import { readdir, readFile, writeFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const DESC_LIMIT = 240;

/** 简易 YAML frontmatter：只要顶层的 key: value 行，够用且不引依赖 */
function frontmatter(md) {
  const out = {};
  const m = FRONTMATTER.exec(md);
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

/** @returns {Promise<{id:string,name:string,description:string}[]>} */
export async function listSkills(home) {
  const dir = join(home, 'skills');
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const skills = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const md = await readFile(join(dir, e.name, 'SKILL.md'), 'utf8').catch(() => null);
    // 没有 SKILL.md 的目录不是技能（可能是杂物），跳过
    if (md === null) continue;
    const fm = frontmatter(md);
    skills.push({
      id: e.name,
      name: fm.name || e.name,
      description: (fm.description || '').slice(0, DESC_LIMIT)
    });
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

/** @returns {Promise<{name:string,version:string,enabled:boolean}[]>} */
export async function listPlugins(home) {
  const file = join(home, 'profiles', 'desktop', 'package.json');
  const raw = await readFile(file, 'utf8').catch(() => null);
  if (raw === null) return [];
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    return [];
  }
  const deps = pkg?.dependencies || {};
  const bundles = new Set(pkg?.dsh?.profile?.bundles || []);
  const list = Object.entries(deps).map(([name, version]) => ({
    name,
    version: String(version),
    enabled: bundles.has(name)
  }));
	// 启用的排前面；同名内保持字母序
	list.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
	return list;
}

// ---- 模型选择（AGENT 对话的工具栏） ----
// DSH 0.4.0-rc.1 的默认模型由 @deepseek-ai/dsh-agent-default-model 提供，持久化在 profile 的
// cordis.patch.yml 的 id: agent-default-model 条目 config（provider/model/reasoningEffort），
// 不再读 settings.json；settings.yaml.imported 只是旧 settings.yaml 的一次性迁移快照。
// desktop 长驻表面由 HMR 监听 patch 热加载，acp 新会话启动读取，因此写 desktop 与 acp 两个存在的 patch。
// 目录优先取已安装 DSH 内 pi-ai 的 models.generated.js（app.asar 内），按 .credentials.yaml 过滤有凭证
// provider；安装包 catalog 与旧 .pnpm catalog 都找不到时才回落迁移快照。

/** @typedef {{provider: string, id: string, name: string, contextWindow: number | null}} ModelEntry */
/** @typedef {{provider: string | null, model: string | null, reasoningEffort: string | null}} ModelSelection */

const EFFORTS = ['minimal', 'low', 'medium', 'high'];
const MODEL_ENTRY_ID = 'agent-default-model';
const MODEL_PLUGIN_NAME = '@deepseek-ai/dsh-agent-default-model';
const PI_AI_CATALOG_REL = ['@earendil-works', 'pi-ai', 'dist', 'models.generated.js'];

function cleanEnvValue(value) {
	return typeof value === 'string' ? value.trim().replace(/^"(.*)"$/, '$1') : '';
}

/** 已安装 DSH 内 pi-ai catalog 的候选路径：DSH_INSTALL_DIR（含祖先/兄弟 node_modules）、
 *  process.resourcesPath、process.execPath（macOS Contents/Resources、Win/Linux resources、.app 祖先） */
function installedCatalogFiles(env = process.env, execPath = process.execPath) {
	const out = new Set();
	const visitRoot = (root) => {
		out.add(join(root, ...PI_AI_CATALOG_REL));
		out.add(join(root, 'node_modules', ...PI_AI_CATALOG_REL));
		out.add(join(root, 'dsh', 'node_modules', ...PI_AI_CATALOG_REL));
	};
	const installDir = cleanEnvValue(env?.DSH_INSTALL_DIR);
	if (installDir) {
		let cur = resolve(installDir);
		for (let depth = 0; depth < 12; depth++) {
			visitRoot(cur);
			const parent = dirname(cur);
			if (parent === cur) break;
			cur = parent;
		}
	}
	if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
		for (const name of ['app.asar', 'app.asar.unpacked']) visitRoot(join(process.resourcesPath, name));
	}
	if (typeof execPath === 'string' && execPath.trim()) {
		const dir = dirname(execPath.trim());
		const resourceDirs = new Set([
			resolve(dir, '..', 'Resources'),
			resolve(dir, 'resources'),
			resolve(dir, '..', 'resources'),
			resolve(dir, 'Resources')
		]);
		let cur = dir;
		for (let depth = 0; depth < 10; depth++) {
			if (cur.toLowerCase().endsWith('.app')) resourceDirs.add(join(cur, 'Contents', 'Resources'));
			const parent = dirname(cur);
			if (parent === cur) break;
			cur = parent;
		}
		for (const r of resourceDirs) {
			for (const name of ['app.asar', 'app.asar.unpacked']) visitRoot(join(r, name));
		}
	}
	return [...out];
}

async function importCatalog(file) {
	try {
		const mod = await import(pathToFileURL(file).href);
		const models = mod.MODELS ?? mod.default?.MODELS;
		if (models && typeof models === 'object') return models;
	} catch {
		/* 换下一个候选 */
	}
	return null;
}

/** 先找已安装 DSH 的 pi-ai catalog（app.asar 内），找不到再回落 profile 工作区 .pnpm 里版本最高的 catalog */
async function loadPiAiCatalog(home) {
	for (const file of installedCatalogFiles()) {
		if (!existsSync(file)) continue;
		const models = await importCatalog(file);
		if (models) return models;
	}
	const found = [];
	for (const ws of ['dsh-browser', 'profiles']) {
		const pnpm = join(home, ws, 'node_modules', '.pnpm');
		const entries = await readdir(pnpm, { withFileTypes: true }).catch(() => []);
		for (const e of entries) {
			const m = /^@earendil-works\+pi-ai@(\d+)\.(\d+)\.(\d+)/.exec(e.name);
			if (!e.isDirectory() || !m) continue;
			found.push({ v: m.slice(1).map(Number), file: join(pnpm, e.name, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'models.generated.js') });
		}
	}
	found.sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
	for (const f of found) {
		const models = await importCatalog(f.file);
		if (models) return models;
	}
	return null;
}

/** 有凭证的 provider 名集合：refs 的 XXX_API_KEY → xxx-xxx（小写连字符），
 *  records 的账号键前缀（deepseek-account-platform/... → deepseek）。只在 catalog 里存在的保留 */
function credentialedProviders(credsText, catalog) {
	const out = new Set();
	for (const m of credsText.matchAll(/^\s*([A-Z0-9_]+)_API_KEY:/gm)) {
		const p = m[1].toLowerCase().replaceAll('_', '-');
		if (p in catalog) out.add(p);
	}
	for (const m of credsText.matchAll(/^  ([a-z0-9-]+)\/[^\s:]*:/gm)) {
		// deepseek-account-platform → deepseek（账号型凭证的 provider 是第一段去掉 -account-* 后缀）
		const p = m[1].replace(/-account(-platform)?$/, '');
		if (p in catalog) out.add(p);
	}
	return out;
}

/** 迷你解析：只认 settings.yaml.imported 里 providers 段的形状（llm-pi-ai: 下的两级缩进 + models 列表） */
function parseProvidersYaml(text) {
	const models = [];
	let baseIndent = -1; // providers: 行的缩进；-1 = 还没进入这一段
	let currentProvider = null;
	let item = null;
	for (const raw of text.split(/\r?\n/)) {
		if (!raw.trim()) continue;
		const indent = raw.length - raw.trimStart().length;
		const line = raw.trim();
		if (baseIndent < 0) {
			if (/^providers:$/.test(line)) baseIndent = indent;
			continue;
		}
		if (indent <= baseIndent) {
			// 段结束：回到 providers: 的层级或更外，最后一个模型随之落袋
			if (item) models.push(item);
			baseIndent = -1;
			currentProvider = null;
			item = null;
			continue;
		}
		if (indent === baseIndent + 2 && line.endsWith(':')) {
			if (item) models.push(item); // 上一个 provider 的最后一个模型，随段切换落袋
			currentProvider = line.slice(0, -1);
			item = null;
		} else if (currentProvider && line.startsWith('- id:')) {
			if (item) models.push(item);
			item = { provider: currentProvider, id: line.slice(5).trim().replace(/^["']|["']$/g, ''), name: '', contextWindow: null };
		} else if (item && line.startsWith('name:')) {
			item.name = line.slice(6).trim().replace(/^["']|["']$/g, '');
		} else if (item && line.startsWith('contextWindow:')) {
			const n = Number(line.slice(14).trim());
			if (Number.isFinite(n)) item.contextWindow = n;
		}
	}
	if (item) models.push(item);
	return models.map((m) => ({ ...m, name: m.name || m.id }));
}

async function readJson(file) {
	try {
		return JSON.parse(await readFile(file, 'utf8'));
	} catch {
		return null;
	}
}

// ---- cordis.patch.yml 的文本级读写（不引依赖；只动 agent-default-model 条目，保留其余条目与注释） ----
// patch 语义见 @deepseek-ai/cordis-plugin-include applyPatches：顶层 { id, name, config } 中 name 不匹配
// 会被跳过，config 为整体替换；后出现的 config 覆盖先出现的。与 dsh-config-editor 的顶层覆盖写法一致。

function yamlString(value) {
	const s = String(value);
	if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(s) && !/^(true|false|null|yes|no|on|off)$/i.test(s)) return s;
	return JSON.stringify(s);
}

function parseScalar(raw) {
	const s = String(raw ?? '').trim();
	if (!s || s.startsWith('!!') || s.startsWith('{') || s.startsWith('[')) return null;
	if (s[0] === "'") {
		let out = '';
		for (let i = 1; i < s.length; i++) {
			if (s[i] === "'") {
				if (s[i + 1] === "'") { out += "'"; i++; continue; }
				return out;
			}
			out += s[i];
		}
		return null;
	}
	if (s[0] === '"') {
		let out = '';
		for (let i = 1; i < s.length; i++) {
			const ch = s[i];
			if (ch === '\\') {
				const esc = s[i + 1];
				if (esc === 'n') out += '\n';
				else if (esc === 'r') out += '\r';
				else if (esc === 't') out += '\t';
				else if (esc !== undefined) out += esc;
				i++;
				continue;
			}
			if (ch === '"') return out;
			out += ch;
		}
		return null;
	}
	const plain = s.replace(/\s+#.*$/, '').trim();
	if (!plain || plain === 'null' || plain === '~' || plain === 'Null' || plain === 'NULL') return null;
	return plain;
}

function readKeyValue(text) {
	const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(text);
	return m ? [m[1], m[2]] : null;
}

/** 顶层匹配 agent-default-model 的非 insert 条目区间；同时标出 config: 所在行 */
function modelItemBlocks(lines) {
	const starts = [];
	for (let i = 0; i < lines.length; i++) {
		if (/^-(?:\s|$)/.test(lines[i])) starts.push(i);
	}
	const blocks = [];
	for (let k = 0; k < starts.length; k++) {
		const start = starts[k];
		const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
		let itemIndent = 2;
		for (let i = start + 1; i < end; i++) {
			const l = lines[i];
			if (!l.trim() || l.trimStart().startsWith('#')) continue;
			const ind = l.length - l.trimStart().length;
			if (ind > 0) itemIndent = ind;
			break;
		}
		let id = null;
		let name = null;
		let hasInsert = false;
		let cfgLine = -1;
		const accept = (kv, lineNo) => {
			if (!kv) return;
			if (kv[0] === 'id') id = parseScalar(kv[1]);
			else if (kv[0] === 'name') name = parseScalar(kv[1]);
			else if (kv[0] === 'insert') hasInsert = true;
			else if (kv[0] === 'config') cfgLine = lineNo;
		};
		const headText = lines[start].slice(1).trim();
		if (headText && !headText.startsWith('#')) accept(readKeyValue(headText), start);
		for (let i = start + 1; i < end; i++) {
			const l = lines[i];
			const ind = l.length - l.trimStart().length;
			if (ind !== itemIndent || !l.trim() || l.trimStart().startsWith('#')) continue;
			accept(readKeyValue(l.slice(ind)), i);
		}
		if (id === MODEL_ENTRY_ID && !hasInsert && (name === null || name === MODEL_PLUGIN_NAME)) {
			blocks.push({ start, end, itemIndent, cfgLine });
		}
	}
	return blocks;
}

/** config 块的有效字段范围（不含尾随空行/注释，避免吞掉下一个条目的说明注释） */
function configRange(lines, block) {
	if (block.cfgLine < 0) return null;
	const cfgIndent = block.cfgLine === block.start
		? block.itemIndent
		: lines[block.cfgLine].length - lines[block.cfgLine].trimStart().length;
	let rawEnd = block.end;
	for (let i = block.cfgLine + 1; i < block.end; i++) {
		const l = lines[i];
		if (!l.trim() || l.trimStart().startsWith('#')) continue;
		if (l.length - l.trimStart().length <= cfgIndent) { rawEnd = i; break; }
	}
	let fieldIndent = cfgIndent + 2;
	for (let i = block.cfgLine + 1; i < rawEnd; i++) {
		const l = lines[i];
		if (!l.trim() || l.trimStart().startsWith('#')) continue;
		fieldIndent = l.length - l.trimStart().length;
		break;
	}
	let fieldEnd = rawEnd;
	while (fieldEnd > block.cfgLine + 1) {
		const t = lines[fieldEnd - 1].trim();
		if (t && !t.startsWith('#')) break;
		fieldEnd--;
	}
	return { cfgIndent, fieldIndent, fieldEnd };
}

function readConfigFromBlock(lines, block) {
	const range = configRange(lines, block);
	if (!range) return null;
	const out = { provider: null, model: null, reasoningEffort: null };
	for (let i = block.cfgLine + 1; i < range.fieldEnd; i++) {
		const l = lines[i];
		if (!l.trim() || l.trimStart().startsWith('#')) continue;
		const ind = l.length - l.trimStart().length;
		if (ind !== range.fieldIndent) continue;
		const m = /^(provider|model|reasoningEffort)\s*:\s*(.*)$/.exec(l.slice(ind));
		if (!m) continue;
		const val = parseScalar(m[2]);
		if (val !== null) out[m[1]] = val;
	}
	return out;
}

/** patch 文本里生效的 agent-default-model.config（最后一个带 config 的覆盖项） */
function readModelConfigFromPatch(text) {
	const lines = text.split(/\r?\n/);
	const blocks = modelItemBlocks(lines).filter((b) => b.cfgLine >= 0);
	if (!blocks.length) return null;
	return readConfigFromBlock(lines, blocks[blocks.length - 1]);
}

function buildConfigLines(itemIndent, fields, firstKeyOnDash) {
	const pad = ' '.repeat(itemIndent);
	const fpad = ' '.repeat(itemIndent + 2);
	const out = [`${firstKeyOnDash ? '- ' : pad}config:`];
	if (fields.provider) out.push(`${fpad}provider: ${yamlString(fields.provider)}`);
	if (fields.model) out.push(`${fpad}model: ${yamlString(fields.model)}`);
	if (fields.reasoningEffort) out.push(`${fpad}reasoningEffort: ${yamlString(fields.reasoningEffort)}`);
	return out;
}

/** 把 agent-default-model.config 写进 patch 文本：有则就地改最后一个匹配条目，无则追加顶层条目 */
function withModelInPatch(text, fields) {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const blocks = modelItemBlocks(lines);
	const block = blocks.length ? blocks[blocks.length - 1] : null;
	let next;
	if (block) {
		const range = configRange(lines, block);
		if (range) {
			const interiorComments = [];
			for (let i = block.cfgLine + 1; i < range.fieldEnd; i++) {
				if (lines[i].trim().startsWith('#')) interiorComments.push(lines[i]);
			}
			const cfgLines = buildConfigLines(block.itemIndent, fields, block.cfgLine === block.start);
			cfgLines.splice(1, 0, ...interiorComments);
			next = lines.slice(0, block.cfgLine).concat(cfgLines, lines.slice(range.fieldEnd));
		} else {
			let pos = block.end;
			while (pos > block.start + 1 && !lines[pos - 1].trim()) pos--;
			next = lines.slice(0, pos).concat(buildConfigLines(block.itemIndent, fields, false), lines.slice(pos));
		}
	} else {
		const newBlock = [
			`- id: ${MODEL_ENTRY_ID}`,
			`  name: ${yamlString(MODEL_PLUGIN_NAME)}`,
			...buildConfigLines(2, fields, false)
		];
		const emptyIdx = lines.findIndex((l) => /^\[\]\s*(?:#.*)?$/.test(l));
		if (emptyIdx >= 0) {
			next = lines.slice(0, emptyIdx).concat(newBlock, lines.slice(emptyIdx + 1));
		} else if (!text.trim()) {
			next = newBlock;
		} else {
			let pos = lines.length;
			while (pos > 0 && !lines[pos - 1].trim()) pos--;
			next = lines.slice(0, pos).concat([''], newBlock, lines.slice(pos));
		}
	}
	return next.join(eol).replace(/(?:\r?\n)*$/, '') + eol;
}

/** 当前默认模型：desktop patch → acp patch → 旧 settings.json → settings.yaml.imported 开头快照 */
async function currentModelSelection(home) {
	const toSel = (sel) => {
		if (!sel || typeof sel !== 'object') return null;
		return {
			provider: typeof sel.provider === 'string' && sel.provider ? sel.provider : null,
			model: typeof sel.model === 'string' && sel.model ? sel.model : null,
			reasoningEffort: typeof sel.reasoningEffort === 'string' && sel.reasoningEffort ? sel.reasoningEffort : null
		};
	};
	for (const profile of ['desktop', 'acp']) {
		const text = await readFile(join(home, 'profiles', profile, 'cordis.patch.yml'), 'utf8').catch(() => null);
		if (text === null) continue;
		const sel = toSel(readModelConfigFromPatch(text));
		if (sel && sel.provider) return sel;
	}
	const user = await readJson(join(home, 'settings.json'));
	const fromSettings = toSel(user?.[MODEL_ENTRY_ID]);
	if (fromSettings && fromSettings.provider) return fromSettings;
	// settings.yaml.imported 是 YAML：迷你解析开头的 agent-default-model 三行
	const head = await readFile(join(home, 'settings.yaml.imported'), 'utf8').then((t) => t.split(/\r?\n/).slice(0, 12)).catch(() => []);
	const seg = {};
	let inSeg = false;
	for (const l of head) {
		if (/^agent-default-model:/.test(l)) { inSeg = true; continue; }
		if (inSeg && /^\S/.test(l)) break;
		if (inSeg) {
			const m = /^\s+(provider|model|reasoningEffort):\s*(\S+)/.exec(l);
			if (m) seg[m[1]] = m[2].replace(/^["']|["']$/g, '');
		}
	}
	return toSel(seg) || { provider: null, model: null, reasoningEffort: null };
}

/** @returns {Promise<{models: ModelEntry[], current: ModelSelection, efforts: string[]}>} */
export async function modelInfo(home) {
	// 主源：pi-ai catalog（dsh 本体同款）过滤到有凭证的 provider；找不到再回落迁移快照
	let models = [];
	const catalog = await loadPiAiCatalog(home);
	if (catalog) {
		const creds = await readFile(join(home, '.credentials.yaml'), 'utf8').catch(() => '');
		const providers = credentialedProviders(creds, catalog);
		for (const p of providers) {
			for (const m of Object.values(catalog[p])) {
				if (!m || typeof m.id !== 'string') continue;
				models.push({ provider: p, id: m.id, name: m.name || m.id, contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : null });
			}
		}
		models.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));
	}
	if (models.length === 0) models = parseProvidersYaml(await readFile(join(home, 'settings.yaml.imported'), 'utf8').catch(() => ''));
	const current = await currentModelSelection(home);
	// 当前选择可能是 provider 未广告的模型（如 deepseek-account 路由、或 kimi 的 k3）：也进列表，让下拉有可勾选项
	if (current.provider && current.model && !models.some((m) => m.provider === current.provider && m.id === current.model)) {
		models.unshift({ provider: current.provider, id: current.model, name: current.model, contextWindow: null });
	}
	return { models, current, efforts: EFFORTS };
}

let tmpFileSeq = 0;
async function writeFileAtomicLocal(file, text, mode) {
	const tmp = `${file}.typwriter-${process.pid}-${tmpFileSeq++}.tmp`;
	await writeFile(tmp, text, { encoding: 'utf8', mode: mode || 0o600 });
	try {
		await rename(tmp, file);
	} catch (err) {
		await rm(tmp, { force: true }).catch(() => {});
		throw err;
	}
}

let setModelQueue = Promise.resolve();

/** 持久化到 desktop 与 acp 两个存在的 profile 的 cordis.patch.yml（串行队列 + 读后再改 + 原子替换；
 *  reasoningEffort 为 null 时删除该字段；两者都无 patch 文件时回落旧 settings.json） */
export async function setModel(home, selection) {
	const run = setModelQueue.then(() => doSetModel(home, selection || {}));
	setModelQueue = run.catch(() => {});
	return run;
}

async function doSetModel(home, selection) {
	const base = await currentModelSelection(home);
	const targets = [];
	for (const profile of ['desktop', 'acp']) {
		const file = join(home, 'profiles', profile, 'cordis.patch.yml');
		const text = await readFile(file, 'utf8').catch(() => null);
		if (text === null) continue;
		const mode = await stat(file).then((s) => s.mode & 0o777).catch(() => 0o600);
		targets.push({ file, text, mode });
	}
	const resolveFields = (prev) => {
		const provider = typeof selection.provider === 'string' && selection.provider
			? selection.provider
			: (prev?.provider || base.provider);
		const model = typeof selection.model === 'string' && selection.model
			? selection.model
			: (prev?.model || base.model);
		let reasoningEffort;
		if (selection.reasoningEffort === null) reasoningEffort = null;
		else if (typeof selection.reasoningEffort === 'string') reasoningEffort = selection.reasoningEffort || null;
		else reasoningEffort = prev?.reasoningEffort || base.reasoningEffort || null;
		return { provider: provider || null, model: model || null, reasoningEffort };
	};
	if (targets.length) {
		const written = [];
		let resultCurrent = null;
		for (const t of targets) {
			const fields = resolveFields(readModelConfigFromPatch(t.text));
			if (!fields.provider || !fields.model) continue;
			if (!resultCurrent) resultCurrent = fields;
			const next = withModelInPatch(t.text, fields);
			// 幂等：内容未变不写盘，避免无谓触发 HMR 重载
			if (next !== t.text) await writeFileAtomicLocal(t.file, next, t.mode);
			written.push(t.file);
		}
		if (resultCurrent) return { ok: written.length > 0, current: resultCurrent, written };
		return { ok: false, current: null, written: [] };
	}
	// 旧式 home（无 desktop/acp patch 文件）：保持原 settings.json 行为
	const prev = (await readJson(join(home, 'settings.json'))) || {};
	const seg = { ...(prev[MODEL_ENTRY_ID] || {}) };
	if (typeof selection.provider === 'string') seg.provider = selection.provider;
	if (typeof selection.model === 'string') seg.model = selection.model;
	if (selection.reasoningEffort === null || selection.reasoningEffort === '') delete seg.reasoningEffort;
	else if (typeof selection.reasoningEffort === 'string') seg.reasoningEffort = selection.reasoningEffort;
	await mkdir(join(home), { recursive: true });
	await writeFile(join(home, 'settings.json'), JSON.stringify({ ...prev, [MODEL_ENTRY_ID]: seg }, null, 2) + '\n', 'utf8');
	const current = {
		provider: typeof seg.provider === 'string' && seg.provider ? seg.provider : null,
		model: typeof seg.model === 'string' && seg.model ? seg.model : null,
		reasoningEffort: typeof seg.reasoningEffort === 'string' && seg.reasoningEffort ? seg.reasoningEffort : null
	};
	return { ok: true, current, written: [] };
}
