// 模板：用户从自己工程里存下来的（<dataDir>/templates/<id>/：template.json 是选择器显示的，
// files/ 是存下来时的工程原样），以及 Typst Universe 画廊（packages.typst.org 的包索引，
// 只在用户打开画廊时才联网；之后只向宿主要缩略图和选中的那一个包）。
//
// 路径围栏两层：
//  - 对外的 root 参数（survey / save / apply / adopt 的目标目录）必须落在 allowedRoots 之内，
//    由 confineToRoots 走 fsops.assertInsideRoots；
//  - 渲染端给的相对路径（files / mainFile）只能是"夹在文件夹里"的相对路径（isInsidePath），
//    暂存目录只认 .staging 的直接子目录（ownStagedDir），包清单里的路径不能爬出解包目录（inside）。
//
// 零 Electron 依赖：全局 fetch + 系统自带的 tar（与 tinymist.js 的解包方式一致）。
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as fsops from './fsops.js';

const MANIFEST = 'template.json';
const FILES_DIR = 'files';
const MAX_NAME = 120;
const MAX_DESCRIPTION = 500;
// 一次保存或下载中途死掉会留下工作目录；够老的就没主了
const STALE_WORK_MS = 60 * 60 * 1000;
// 超过这么多文件遍历就停：那么大的文件夹是数据堆，不是模板
const SURVEY_MAX_FILES = 2000;
const SURVEY_MAX_DEPTH = 16;
// 点开头的目录（.git、.texpile、.cache…）处处跳过；scan/search 当噪音的编译产物目录也不进模板
const SURVEY_IGNORE_DIRS = new Set(['node_modules', '_draft', 'build', 'dist', 'out', 'output']);

const MAX_SLUG = 48;
// con / aux 这种名字的文件夹在 Windows 上建不出来，带不带扩展名都一样
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

export const UNIVERSE_ENDPOINTS = Object.freeze({
  index: 'https://packages.typst.org/preview/index.json',
  thumbnails: 'https://packages.typst.org/preview/thumbnails',
  packages: 'https://packages.typst.org/preview'
});
const UNIVERSE_TIMEOUT_MS = 20_000;
// 这份列表一次会话里几乎不变；重开画廊不该再下一次
const INDEX_FRESH_MS = 15 * 60 * 1000;
const PACKAGE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const PACKAGE_VERSION = /^\d+\.\d+\.\d+$/;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const EXTRACT_TIMEOUT_MS = 60_000;
// 一个模板包几百 KB 到几 MB；再大就不对劲了，不等它下完
const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;

const OUTSIDE = 'path outside the open workspace';
const errorMessage = (e) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// 路径围栏
// ---------------------------------------------------------------------------

/** c 是否在 r 之内（词法前缀，按路径分量） */
function insidePrefix(r, c) {
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** 还不存在的路径：对最近的已存在祖先做 realpath，再把尾巴接回去 */
async function realish(path) {
  let cur = path;
  const tail = [];
  for (;;) {
    const real = await realpath(cur).catch(() => null);
    if (real) return tail.length ? join(real, ...tail.reverse()) : real;
    const parent = dirname(cur);
    if (parent === cur) return path;
    tail.push(cur.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    cur = parent;
  }
}

/**
 * path 必须落在 roots 之一里面，返回它的绝对路径；否则抛错。
 *
 * 两边都 realpath：系统自己的符号链接（macOS 的 /tmp → /private/tmp）不会误判成"在外面"，
 * 而工程里一条指向外面的符号链接会被拦下。
 *
 * 优先用 fsops.assertInsideRoots（签名 (path, roots) → 绝对路径 / false / 抛错）；它落地之前用本地实现顶上。
 */
export async function confineToRoots(path, roots = []) {
  const list = (Array.isArray(roots) ? roots : []).filter((r) => typeof r === 'string' && r).map((r) => resolve(r));
  const target = resolve(String(path ?? ''));
  const theirs = assertInsideRootsOverride ?? fsops.assertInsideRoots;
  if (typeof theirs === 'function') {
    const r = await theirs(target, list);
    if (r === false) throw new Error(OUTSIDE);
    return typeof r === 'string' ? r : target;
  }
  if (!(await insideRoots(target, list))) throw new Error(OUTSIDE);
  return target;
}

/** fsops.assertInsideRoots 的替换点。只给测试用：ESM 命名空间是只读的，没法直接改 fsops 上的那个 */
let assertInsideRootsOverride = null;
export function setAssertInsideRootsOverride(fn) {
  assertInsideRootsOverride = typeof fn === 'function' ? fn : null;
}

async function insideRoots(target, roots) {
  if (!roots.length) return false;
  const real = await realish(target);
  for (const root of roots) {
    const realRoot = await realish(root);
    if (insidePrefix(realRoot, real)) return true;
  }
  return false;
}

/**
 * 渲染端给的"夹在文件夹里"的相对路径：相对、不爬出去、不含 NUL。读写之前先过它。
 */
export function isInsidePath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return false;
  return !normalize(rel).split(/[\\/]/).includes('..');
}

/** rel 在 base 之下，爬出去则 null；清单里的路径按正斜杠写 */
function inside(base, rel) {
  const full = resolve(base, ...rel.split('/'));
  return full === base || full.startsWith(base + sep) ? full : null;
}

// ---------------------------------------------------------------------------
// 拷贝算子
// ---------------------------------------------------------------------------

/** 拷一个文件，建好它的文件夹；目标已存在则 false */
async function copyNew(from, to) {
  await mkdir(dirname(to), { recursive: true });
  try {
    // EXCL 而不是先 stat：检查与写入是一步，中间冒出来的文件也不会被替换
    await copyFile(from, to, constants.COPYFILE_EXCL);
    return true;
  } catch (e) {
    if (e?.code === 'EEXIST') return false;
    throw e;
  }
}

/**
 * 把 from 下的每个文件拷到 to 的同一位置，已有的文件保留。
 * 模板落地的文件夹是用户的：里面可能已经有 references.bib 或一张图，那些优先。
 * 符号链接跳过而不是跟随：一条链接拉不进模板外面的东西，.git 也一样留在后面。
 */
async function copyMissing(from, to) {
  const entries = await readdir(from, { withFileTypes: true });
  for (const e of entries) {
    // 克隆的历史留在原地：这个文件夹要变成作者的工程，不是模板的仓库
    if (e.name === '.git') continue;
    const src = join(from, e.name);
    const dest = join(to, e.name);
    if (e.isDirectory()) await copyMissing(src, dest);
    else if (e.isFile()) await copyNew(src, dest);
  }
}

/** 根相对路径换成平台自己的分隔符 */
function nativeRel(rel) {
  return rel.split(/[\\/]/).join(sep);
}

// ---------------------------------------------------------------------------
// 命名
// ---------------------------------------------------------------------------

/** 名字作为文件夹名：小写 ASCII 字母、数字和连字符 */
function templateSlug(name) {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, '');
  if (!slug) return 'template';
  return WINDOWS_RESERVED.test(slug) ? `template-${slug}` : slug;
}

/**
 * slug，或 slug 后面带第一个空出来的编号。
 * 比较不分大小写：macOS 与 Windows 的文件系统把 "Paper" 和 "paper" 当同一个文件夹，
 * 只差标点的两个名字（"My paper!" 与 "my paper?"）slug 反正一样。
 */
function uniqueTemplateId(name, taken) {
  const base = templateSlug(name);
  const used = new Set(taken.map((id) => id.toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** 渲染端送回来的 id：一个纯文件夹名，绝不是路径或隐藏文件夹 */
export function isTemplateId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id) && id.length <= MAX_SLUG + 12;
}

/** 一个能用的仓库地址：非空、不以 - 开头（会被当成选项）、无空白、不是 ext::/fd:: 这类传输 */
function isRemoteUrl(url) {
  const u = url.trim();
  return !!u && !u.startsWith('-') && !/\s/.test(u) && !/^(ext|fd)::/i.test(u);
}

/** 地址里的登录信息不进 template.json；私有仓库到用时再请用户登录 */
function withoutSignIn(url) {
  return url.replace(/^(https?:\/\/)[^/]*@/i, '$1');
}

// ---------------------------------------------------------------------------
// 用户模板
// ---------------------------------------------------------------------------

function cleanText(text, max) {
  return typeof text === 'string' ? text.trim().slice(0, max) : '';
}

function manifestOf(raw, id) {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanText(raw.name, MAX_NAME);
  const lang = raw.lang === 'typst' || raw.lang === 'latex' ? raw.lang : null;
  if (!name || !lang || !isInsidePath(raw.mainFile)) return null;
  const remote = typeof raw.remote === 'string' && isRemoteUrl(raw.remote) ? raw.remote.trim() : undefined;
  return {
    id,
    name,
    description: cleanText(raw.description, MAX_DESCRIPTION),
    lang,
    mainFile: raw.mainFile,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    ...(remote ? { remote } : {})
  };
}

async function readManifest(dir, id) {
  try {
    return manifestOf(JSON.parse(await readFile(join(dir, id, MANIFEST), 'utf8')), id);
  } catch {
    return null;
  }
}

async function writeManifest(folder, t) {
  // id 就是文件夹名，不存第二遍
  const stored = { name: t.name, description: t.description, lang: t.lang, mainFile: t.mainFile, createdAt: t.createdAt, remote: t.remote };
  await writeFile(join(folder, MANIFEST), `${JSON.stringify(stored, null, '\t')}\n`, 'utf8');
}

/** 清掉崩溃留下的工作目录（".saving-*"、".staging/*"） */
async function sweepStaleWork(dir) {
  const now = Date.now();
  async function sweep(parent, match) {
    let names;
    try {
      names = await readdir(parent);
    } catch {
      return;
    }
    for (const name of names.filter(match)) {
      const path = join(parent, name);
      const age = now - (await stat(path).catch(() => ({ mtimeMs: now }))).mtimeMs;
      if (age > STALE_WORK_MS) await rm(path, { recursive: true, force: true }).catch(() => {});
    }
  }
  await sweep(dir, (name) => name.startsWith('.saving-'));
  await sweep(join(dir, '.staging'), () => true);
}

/** 每个可读的模板，按名字排序；没有合法 template.json 的文件夹不算 */
export async function listUserTemplates(dir) {
  await sweepStaleWork(dir);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = await Promise.all(entries.filter((e) => e.isDirectory() && isTemplateId(e.name)).map((e) => readManifest(dir, e.name)));
  return found.filter((t) => !!t).sort((a, b) => a.name.localeCompare(b.name));
}

function checkRequest(req) {
  if (!cleanText(req.name, MAX_NAME)) throw new Error('A template needs a name.');
  if (req.lang !== 'latex' && req.lang !== 'typst') throw new Error('Unknown template format.');
  if (req.replaceId !== undefined && !isTemplateId(req.replaceId)) throw new Error('Unknown template.');
  if (req.remote !== undefined) {
    // 主文件只是克隆之后该打开哪儿，前提是仓库里还有它
    if (typeof req.remote !== 'string' || !isRemoteUrl(req.remote)) throw new Error('That Git address cannot be used.');
    if (!isInsidePath(req.mainFile)) throw new Error('The main file lies outside the folder.');
    return;
  }
  if (!Array.isArray(req.files) || !req.files.every(isInsidePath)) throw new Error('A template file lies outside the folder.');
  if (!isInsidePath(req.mainFile) || !req.files.includes(req.mainFile)) throw new Error('The main file is not among the files to save.');
}

/**
 * 把选中的文件拷进一个新模板（或覆盖 replaceId）。
 *
 * 先建在隐藏的工作目录里，完整了才 rename 到位，所以中途失败（某个文件读不了、磁盘满）
 * 绝不会让选择器里出现半个模板。替换是换文件夹：新的就位之后旧的才被删。
 */
export async function saveUserTemplate(dir, req) {
  checkRequest(req || {});
  await mkdir(dir, { recursive: true });
  const work = join(dir, `.saving-${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(work);
    // 地址里的 token 不进 template.json；私有仓库到用时再请用户登录
    const remote = req.remote === undefined ? undefined : withoutSignIn(req.remote.trim());
    if (!remote) for (const rel of req.files) await copyNew(join(req.root, nativeRel(rel)), join(work, FILES_DIR, nativeRel(rel)));
    const taken = (await readdir(dir)).filter(isTemplateId);
    const id = req.replaceId ?? uniqueTemplateId(req.name, taken);
    const template = {
      id,
      name: cleanText(req.name, MAX_NAME),
      description: cleanText(req.description, MAX_DESCRIPTION),
      lang: req.lang,
      mainFile: req.mainFile,
      createdAt: Date.now(),
      ...(remote ? { remote } : {})
    };
    await writeManifest(work, template);
    if (req.replaceId) await replaceWith(work, join(dir, id));
    else await rename(work, join(dir, id));
    return template;
  } catch (e) {
    await rm(work, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** 把 work 换到 dest：先把旧 dest 挪开，失败再挪回来 */
async function replaceWith(work, dest) {
  const previous = `${work}-previous`;
  const hadPrevious = await rename(dest, previous).then(
    () => true,
    () => false
  );
  try {
    await rename(work, dest);
  } catch (e) {
    if (hadPrevious) await rename(previous, dest).catch(() => {});
    throw e;
  }
  if (hadPrevious) await rm(previous, { recursive: true, force: true }).catch(() => {});
}

export async function updateUserTemplate(dir, id, name, description) {
  if (!isTemplateId(id)) throw new Error('Unknown template.');
  const current = await readManifest(dir, id);
  if (!current) throw new Error('That template no longer exists.');
  const next = { ...current, name: cleanText(name, MAX_NAME) || current.name, description: cleanText(description, MAX_DESCRIPTION) };
  await writeManifest(join(dir, id), next);
  return next;
}

export async function deleteUserTemplate(dir, id) {
  if (!isTemplateId(id)) throw new Error('Unknown template.');
  await rm(join(dir, id), { recursive: true, force: true });
}

/** 把一个模板拷进 root，保留用户自己的文件；返回主文件的绝对路径 */
export async function applyUserTemplate(dir, id, root) {
  if (!isTemplateId(id)) throw new Error('Unknown template.');
  const template = await readManifest(dir, id);
  if (!template) throw new Error('That template no longer exists.');
  if (template.remote) throw new Error('That template is cloned from its Git address.');
  await copyMissing(join(dir, id, FILES_DIR), root);
  return join(root, nativeRel(template.mainFile));
}

// ---------------------------------------------------------------------------
// 暂存目录（Universe 模板进工程之前的落脚处）
// ---------------------------------------------------------------------------

function stagingRoot(templatesDir) {
  return join(templatesDir, '.staging');
}

/** 渲染端还回来的文件夹，只认我们自己的：.staging 的直接子目录 */
export function ownStagedDir(templatesDir, dir) {
  if (typeof dir !== 'string' || !dir) throw new Error('Unknown staging folder.');
  const rel = relative(stagingRoot(templatesDir), resolve(dir));
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || /[\\/]/.test(rel)) throw new Error('Unknown staging folder.');
  return resolve(dir);
}

/** 一个新的空文件夹，给解包用 */
export async function createStagedDir(templatesDir) {
  const dir = join(stagingRoot(templatesDir), randomUUID());
  await mkdir(dir, { recursive: true });
  return dir;
}

/** 把暂存目录里的东西拷进 root（绝不覆盖），然后删掉暂存目录 */
export async function adoptStagedDir(templatesDir, dir, root) {
  const staged = ownStagedDir(templatesDir, dir);
  try {
    await copyMissing(staged, root);
  } finally {
    await rm(staged, { recursive: true, force: true }).catch(() => {});
  }
}

export async function discardStagedDir(templatesDir, dir) {
  await rm(ownStagedDir(templatesDir, dir), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 工程盘点（"存为模板"要拷走哪些文件）
// ---------------------------------------------------------------------------

/**
 * 工程里的每个文件，带大小，去掉扫描与搜索当噪音的目录（点目录如 .git / .texpile、
 * node_modules、Draft 模式的 _draft、编译产物）。哪些是编译草稿由渲染端判断。
 */
export async function surveyProject(root, maxFiles = SURVEY_MAX_FILES) {
  const files = [];
  let truncated = false;
  async function walk(dir, rel, depth) {
    if (depth > SURVEY_MAX_DEPTH || truncated) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (truncated) return;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      // 不跟随符号链接：指向父目录的链接永远走不完，指向别处库的链接也不属于这个工程
      if (e.isDirectory()) {
        if (!(e.name.startsWith('.') || SURVEY_IGNORE_DIRS.has(e.name))) await walk(join(dir, e.name), childRel, depth + 1);
      } else if (e.isFile()) {
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        try {
          files.push({ path: childRel, size: (await stat(join(dir, e.name))).size });
        } catch {
          /* 遍历途中消失 */
        }
      }
    }
  }
  await walk(root, '', 0);
  return { files, truncated, limit: maxFiles };
}

// ---------------------------------------------------------------------------
// Typst Universe
// ---------------------------------------------------------------------------

function strings(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

/** 清单里的作者写成 "Name <email, url or @handle>"：只留显示名 */
function authorName(author) {
  const contact = author.indexOf('<');
  return (contact < 0 ? author : author.slice(0, contact)).trim();
}

/** 版本 a 比 b 新（都 X.Y.Z 开头） */
function newer(a, b) {
  const pa = a.split(/[.-]/, 3).map(Number);
  const pb = b.split(/[.-]/, 3).map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/** 清单的 compiler 字段是这个版本能编译的最老 Typst，不比 typst 新 */
function buildsWith(entry, typst) {
  const compiler = entry?.compiler;
  if (!typst || !/^\d+\.\d+\.\d+/.test(typst) || typeof compiler !== 'string' || !PACKAGE_VERSION.test(compiler)) return true;
  return !newer(compiler, typst);
}

function templateOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const template = entry.template;
  if (typeof entry.name !== 'string' || !PACKAGE_NAME.test(entry.name)) return null;
  if (typeof entry.version !== 'string' || !PACKAGE_VERSION.test(entry.version)) return null;
  if (!template || typeof template !== 'object' || typeof template.entrypoint !== 'string') return null;
  return {
    name: entry.name,
    version: entry.version,
    description: typeof entry.description === 'string' ? entry.description : '',
    authors: strings(entry.authors).map(authorName).filter(Boolean),
    keywords: strings(entry.keywords),
    categories: strings(entry.categories),
    thumbnail: typeof template.thumbnail === 'string'
  };
}

/**
 * 包索引里的模板，每个包取最新版本，按名字排序。给了 typst（tinymist 编译用的 Typst 版本），
 * 需要更新 Typst 的版本就跳过。
 *
 * 索引列出每个包的每个版本；只有带 template 段的才是模板。格式不对的跳过而不是让整份列表失败：
 * 名字和版本会进 URL、进交给解包的包名，所以查得严。
 */
export function templatesFromIndex(index, typst = null) {
  const newest = new Map();
  for (const entry of Array.isArray(index) ? index : []) {
    const t = templateOf(entry);
    if (!t || !buildsWith(entry, typst)) continue;
    const seen = newest.get(t.name);
    if (!seen || newer(t.version, seen.version)) newest.set(t.name, t);
  }
  return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 按索引地址缓存的原始索引；换地址（测试的 mock）不会串 */
const indexCache = new Map();

/** 忘掉缓存的列表；给测试用 */
export function clearTemplateIndexCache() {
  indexCache.clear();
}

/** typst 是建工程的 tinymist 的 Typst 版本，没找到时传 null（不过滤） */
export async function fetchTemplateIndex({ fetch = globalThis.fetch, userAgent = 'Typwriter/0', typst = null, endpoints = {}, timeoutMs = UNIVERSE_TIMEOUT_MS, maxAgeMs = INDEX_FRESH_MS } = {}) {
  const url = endpoints.index ?? UNIVERSE_ENDPOINTS.index;
  const cached = indexCache.get(url);
  if (cached && Date.now() - cached.at < maxAgeMs) return { ok: true, templates: templatesFromIndex(cached.index, typst) };
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { ok: false, reason: 'offline', error: errorMessage(e) };
  }
  if (!res.ok) return { ok: false, reason: 'failed', error: `HTTP ${res.status}` };
  let parsed;
  try {
    parsed = await res.json();
  } catch (e) {
    return { ok: false, reason: 'failed', error: errorMessage(e) };
  }
  if (!Array.isArray(parsed) || !templatesFromIndex(parsed).length) return { ok: false, reason: 'failed', error: 'The index lists no templates.' };
  indexCache.set(url, { at: Date.now(), index: parsed });
  return { ok: true, templates: templatesFromIndex(parsed, typst) };
}

export function thumbnailUrl(name, version, endpoints = {}) {
  if (typeof name !== 'string' || typeof version !== 'string' || !PACKAGE_NAME.test(name) || !PACKAGE_VERSION.test(version)) return null;
  return `${endpoints.thumbnails ?? UNIVERSE_ENDPOINTS.thumbnails}/${name}-${version}-small.webp`;
}

export function packageUrl(name, version, endpoints = {}) {
  if (typeof name !== 'string' || typeof version !== 'string' || !PACKAGE_NAME.test(name) || !PACKAGE_VERSION.test(version)) return null;
  return `${endpoints.packages ?? UNIVERSE_ENDPOINTS.packages}/${name}-${version}.tar.gz`;
}

/**
 * 模板的预览图；页面自己加载不了它（CSP 不许远程图片）。
 * 宿主与渲染端之间是 JSON，所以字节以 base64 过河，由 shim 还原成 Uint8Array。
 */
export async function fetchThumbnail(name, version, { fetch = globalThis.fetch, userAgent = 'Typwriter/0', endpoints = {}, timeoutMs = UNIVERSE_TIMEOUT_MS } = {}) {
  const url = thumbnailUrl(name, version, endpoints);
  if (!url) return { ok: false };
  try {
    const res = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return { ok: false };
    return { ok: true, bytes: { base64: Buffer.from(await res.arrayBuffer()).toString('base64') }, type };
  } catch {
    return { ok: false };
  }
}

/** typst.toml 的 [template] 段；不是模板的包返回 null */
export function templateManifest(toml) {
  const table = /^\s*\[template\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(String(toml ?? ''))?.[1];
  if (table === undefined) return null;
  const stringKey = (name) => new RegExp(`^\\s*${name}\\s*=\\s*(?:"([^"\\\\]*)"|'([^']*)')`, 'm').exec(table);
  const path = stringKey('path');
  const entrypoint = stringKey('entrypoint');
  if (!path || !entrypoint) return null;
  return { path: path[1] ?? path[2], entrypoint: entrypoint[1] ?? entrypoint[2] };
}

/** Windows 10+ 的 tar.exe 在 System32；其它平台就是 PATH 上的 tar */
function tarCommand(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar';
  return join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'tar.exe');
}

function untar(archive, into) {
  return new Promise((done, fail) => {
    execFile(
      tarCommand(),
      ['-xzf', archive, '-C', into],
      { timeout: EXTRACT_TIMEOUT_MS, windowsHide: true },
      (err, _out, stderr) => (err ? fail(new Error(String(stderr).trim().split(/\r?\n/)[0] || err.message)) : done())
    );
  });
}

/**
 * 下载 name:version 的包，把它的模板拷进空目录 dest；返回入口文件（相对 dest）。
 *
 * 包是不可信数据：下到 tmpdir 里一个新的空目录、解到另一个空目录，只从清单指名、
 * 且 realpath 仍在解包目录内的那个文件夹往外拷。
 */
export async function unpackUniverseTemplate(name, version, dest, { fetch = globalThis.fetch, userAgent = 'Typwriter/0', endpoints = {}, timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  const url = packageUrl(name, version, endpoints);
  if (!url) throw new Error('Unknown template.');
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`failed to download package (${errorMessage(e)})`, { cause: e });
  }
  if (!res.ok) throw new Error(`failed to download package (HTTP ${res.status})`);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_PACKAGE_BYTES) throw new Error('failed to download package (too large)');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new Error('failed to download package (too large)');
  const work = await mkdtemp(join(tmpdir(), 'typwriter-universe-'));
  try {
    const archive = join(work, 'package.tar.gz');
    await writeFile(archive, bytes);
    const pkg = join(work, 'package');
    await mkdir(pkg);
    await untar(archive, pkg);
    const manifest = templateManifest(await readFile(join(pkg, 'typst.toml'), 'utf8'));
    if (!manifest) throw new Error(`${String(name)} is not a template`);
    const templateDir = inside(pkg, manifest.path);
    const entry = templateDir && inside(templateDir, manifest.entrypoint);
    // 解出来的 template 目录不能是一条指向包外的链接
    const realPkg = await realpath(pkg);
    const realTemplateDir = templateDir ? await realpath(templateDir).catch(() => null) : null;
    if (!templateDir || !entry || !realTemplateDir || !insidePrefix(realPkg, realTemplateDir) || !(await stat(entry).catch(() => null))?.isFile()) {
      throw new Error(`${String(name)} names a template entry file it does not ship`);
    }
    await copyMissing(templateDir, dest);
    return { entryPath: manifest.entrypoint.split('/').filter((p) => p && p !== '.').join('/') };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
