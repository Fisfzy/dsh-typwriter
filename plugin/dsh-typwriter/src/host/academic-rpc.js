// 学术写作后端的 RPC 处理器：Zotero（Better BibTeX）、DOI / ISBN / PMID 在线查询、
// 模板（用户存下来的 + Typst Universe 画廊）。通道名与 Texpile 的 electron/preload.ts 一一对应，
// 返回形状对齐 apps/texpile-editor 的桥类型（app.d.ts 的 TexpileZoteroBridge / TexpileDoiBridge，
// templateBridge.types.ts 的 TexpileTemplatesBridge）。
//
// 宿主的 RPC 传输（index.js）已经把每个处理器的结果包成 { ok, value } / { ok, error }，shim 的
// invoke() 再拆包、把错误重新抛出。所以这里与 rpc.js 的风格一致：成功返回裸值，失败抛 Error。
// Zotero / DOI / 画廊索引三路例外——它们的结果本身就是 { ok, ... }，对话框按 reason 定文案。
//
// Wave 2 接线（已接）：
//   rpc.js 的 createDispatch：const academic = createAcademicHandlers({ dataDir, allowedRoots, logger, version,
//   getTypstVersion }); Object.assign(handlers, academic)——优先于 rpc.js 里的 SILENT 桩，SILENT 里的三条已删。
//   浏览器 shim（src/browser/shim.js）是原样下发的经典脚本，不能 import 这里的 buildAcademicBridges，所以
//   window.texpileZotero / texpileDoi / texpileTemplates 在那边按 ACADEMIC_SHIM_METHODS 手写了一份；
//   academic.test.js 会逐通道核对两边一致。PATIENT 里加了 templates:universeUnpack / zotero:export / doi:*
//   （它们是下载与联网查询，默认 15s 超时会把一次正常的下载掐断）。
import { join } from 'node:path';
import * as doi from './doi.js';
import * as templates from './templates.js';
import * as zotero from './zotero.js';

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** (…位置参数) 或 ({…字段}) 两种写法统一成字段值列表：后者是参考实现 ipcMain.handle 收到的对象体 */
function fields(args, names) {
  const [first] = args;
  if (first && typeof first === 'object' && !Array.isArray(first)) return names.map((n) => first[n]);
  return names.map((_, i) => args[i]);
}

const text = (v) => (typeof v === 'string' ? v : '');

/** 宿主与渲染端之间是 JSON：缩略图字节以 base64 过河，shim 这边还原成 Uint8Array */
export function base64ToBytes(b64) {
  const bin = atob(String(b64 ?? ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 学术通道的处理器表，键是通道名，值是 async (...args) => value。
 *
 * @param {object} o
 * @param {string} o.dataDir       插件数据目录（$DSH_HOME/typwriter）；模板存在 <dataDir>/templates
 * @param {string[] | (() => string[] | Promise<string[]>)} o.allowedRoots 工作区围栏：survey/save/apply/adopt 的 root
 *                                 必须落在其中。可以是异步的（rpc.js 传的就是 Git 围栏那个 async 帮助函数，每次调用现取）
 * @param {{ write?(line: string): void }} [o.logger]
 * @param {typeof fetch} [o.fetch]  默认 globalThis.fetch；测试注入
 * @param {object} [o.endpoints]   覆写各服务基址（zotero / doiResolver / crossref / datacite / openLibrary /
 *                                 pubmed / index / thumbnails / packages）；测试注入，生产用默认
 * @param {string} [o.version]     插件版本，进 User-Agent（Typwriter/<version>）
 * @param {() => Promise<string | null>} [o.getTypstVersion] tinymist 的 Typst 版本；画廊按它过滤需要更新 Typst 的模板
 */
export function createAcademicHandlers({
  dataDir,
  allowedRoots,
  logger,
  fetch = globalThis.fetch,
  endpoints = {},
  version,
  getTypstVersion
} = {}) {
  const templatesDir = join(String(dataDir ?? ''), 'templates');
  const userAgent = `Typwriter/${version ?? '0'}`;
  const log = (line) => {
    try {
      logger?.write?.(line);
    } catch {
      /* 日志写不进去不影响功能 */
    }
  };
  const roots = async () => {
    const r = typeof allowedRoots === 'function' ? await allowedRoots() : allowedRoots;
    return Array.isArray(r) ? r : [];
  };
  const zoteroOpts = { fetch, baseUrl: endpoints.zotero };
  const doiOpts = { fetch, userAgent, endpoints };
  const universeOpts = { fetch, userAgent, endpoints };
  const typstVersion = async () => {
    try {
      const v = await getTypstVersion?.();
      return typeof v === 'string' && v ? v : null;
    } catch {
      return null;
    }
  };

  // 对外来的 root 先过围栏（fsops.assertInsideRoots），再交给模板算子
  const confinedRoot = async (root) => {
    if (typeof root !== 'string' || !root.trim()) throw new Error('Missing folder');
    try {
      return await templates.confineToRoots(root, await roots());
    } catch (e) {
      log(`[templates] refused root ${root}: ${e?.message || e}`);
      throw e;
    }
  };

  // 每个处理器都是 async：参数校验的失败也走 rejected promise，与传输层 `await h(...args)` 的接法一致
  return {
    // ---- Zotero（Better BibTeX 的本机 JSON-RPC）----
    'zotero:probe': async () => zotero.zoteroProbe(zoteroOpts),
    'zotero:search': async (...args) => {
      const [query] = fields(args, ['query']);
      return zotero.zoteroSearch(text(query), zoteroOpts);
    },
    'zotero:export': async (...args) => {
      const [keys, translator] = fields(args, ['keys', 'translator']);
      return zotero.zoteroExport(keys, text(translator), zoteroOpts);
    },

    // ---- DOI / ISBN / PMID（doi.org、Crossref、DataCite、Open Library、PubMed）----
    'doi:lookup': async (...args) => {
      const [id] = fields(args, ['doi']);
      return doi.lookupDoi(id, doiOpts);
    },
    'doi:search': async (...args) => {
      const [query] = fields(args, ['query']);
      return doi.searchWorks(query, doiOpts);
    },
    'doi:isbn': async (...args) => {
      const [isbn] = fields(args, ['isbn']);
      return doi.lookupIsbn(isbn, doiOpts);
    },
    'doi:pmid': async (...args) => {
      const [pmid] = fields(args, ['pmid']);
      return doi.lookupPmid(pmid, doiOpts);
    },

    // ---- 模板：用户存下来的 ----
    'templates:list': async () => templates.listUserTemplates(templatesDir),
    'templates:survey': async (...args) => {
      const [root] = fields(args, ['root']);
      return templates.surveyProject(await confinedRoot(root));
    },
    'templates:save': async (req) => {
      const r = req && typeof req === 'object' ? req : {};
      return templates.saveUserTemplate(templatesDir, { ...r, root: await confinedRoot(r.root) });
    },
    'templates:update': async (...args) => {
      const [id, name, description] = fields(args, ['id', 'name', 'description']);
      return templates.updateUserTemplate(templatesDir, id, name, description);
    },
    'templates:delete': async (...args) => {
      const [id] = fields(args, ['id']);
      await templates.deleteUserTemplate(templatesDir, id);
      return null;
    },
    'templates:apply': async (...args) => {
      const [id, root] = fields(args, ['id', 'root']);
      return templates.applyUserTemplate(templatesDir, id, await confinedRoot(root));
    },
    'templates:stage': async () => templates.createStagedDir(templatesDir),
    'templates:adopt': async (...args) => {
      const [dir, root] = fields(args, ['dir', 'root']);
      // dir 只认我们自己的暂存目录（.staging 的直接子目录），先验它再过 root 的围栏
      templates.ownStagedDir(templatesDir, dir);
      await templates.adoptStagedDir(templatesDir, dir, await confinedRoot(root));
      return null;
    },
    'templates:discard': async (...args) => {
      const [dir] = fields(args, ['dir']);
      await templates.discardStagedDir(templatesDir, dir);
      return null;
    },

    // ---- 模板：Typst Universe 画廊（只在画廊打开时联网）----
    'templates:universeIndex': async () => templates.fetchTemplateIndex({ ...universeOpts, typst: await typstVersion() }),
    'templates:universeThumbnail': async (...args) => {
      const [name, version] = fields(args, ['name', 'version']);
      return templates.fetchThumbnail(name, version, universeOpts);
    },
    'templates:universeUnpack': async (...args) => {
      const [name, version, dir] = fields(args, ['name', 'version', 'dir']);
      // dir 只认我们自己的暂存目录：.staging 的直接子目录
      return templates.unpackUniverseTemplate(name, version, templates.ownStagedDir(templatesDir, dir), universeOpts);
    }
  };
}

/** 学术通道名全集 */
export const ACADEMIC_CHANNELS = Object.freeze([
  'zotero:probe',
  'zotero:search',
  'zotero:export',
  'doi:lookup',
  'doi:search',
  'doi:isbn',
  'doi:pmid',
  'templates:list',
  'templates:survey',
  'templates:save',
  'templates:update',
  'templates:delete',
  'templates:apply',
  'templates:stage',
  'templates:adopt',
  'templates:discard',
  'templates:universeIndex',
  'templates:universeThumbnail',
  'templates:universeUnpack'
]);

/**
 * 浏览器 shim 的方法清单：window 上的 bridge 全局名 → 方法 → 宿主通道与参数名。
 * 参数按位置原样透传给 invoke(channel, ...args)；`decode: 'thumbnail'` 的方法把宿主的 base64
 * 字节还原成 Uint8Array（编辑器直接 new Blob([bytes])）。
 */
export const ACADEMIC_SHIM_METHODS = Object.freeze([
  { bridge: 'texpileZotero', method: 'probe', channel: 'zotero:probe', args: [] },
  { bridge: 'texpileZotero', method: 'search', channel: 'zotero:search', args: ['query'] },
  { bridge: 'texpileZotero', method: 'exportBib', channel: 'zotero:export', args: ['keys', 'translator'] },

  { bridge: 'texpileDoi', method: 'lookup', channel: 'doi:lookup', args: ['doi'] },
  { bridge: 'texpileDoi', method: 'search', channel: 'doi:search', args: ['query'] },
  { bridge: 'texpileDoi', method: 'isbn', channel: 'doi:isbn', args: ['isbn'] },
  { bridge: 'texpileDoi', method: 'pmid', channel: 'doi:pmid', args: ['pmid'] },

  { bridge: 'texpileTemplates', method: 'list', channel: 'templates:list', args: [] },
  { bridge: 'texpileTemplates', method: 'survey', channel: 'templates:survey', args: ['root'] },
  { bridge: 'texpileTemplates', method: 'save', channel: 'templates:save', args: ['req'] },
  { bridge: 'texpileTemplates', method: 'update', channel: 'templates:update', args: ['id', 'name', 'description'] },
  { bridge: 'texpileTemplates', method: 'remove', channel: 'templates:delete', args: ['id'] },
  { bridge: 'texpileTemplates', method: 'apply', channel: 'templates:apply', args: ['id', 'root'] },
  { bridge: 'texpileTemplates', method: 'stage', channel: 'templates:stage', args: [] },
  { bridge: 'texpileTemplates', method: 'adopt', channel: 'templates:adopt', args: ['dir', 'root'] },
  { bridge: 'texpileTemplates', method: 'discard', channel: 'templates:discard', args: ['dir'] },
  { bridge: 'texpileTemplates', method: 'universeIndex', channel: 'templates:universeIndex', args: [] },
  { bridge: 'texpileTemplates', method: 'universeThumbnail', channel: 'templates:universeThumbnail', args: ['name', 'version'], decode: 'thumbnail' },
  { bridge: 'texpileTemplates', method: 'universeUnpack', channel: 'templates:universeUnpack', args: ['name', 'version', 'dir'] }
]);

/**
 * 用 shim 的 invoke 生成三个 bridge 对象（window.texpileZotero / texpileDoi / texpileTemplates）。
 * invoke(channel, ...args) 返回宿主的裸值、失败时抛 Error——就是 shim.js 里那个 invoke。
 */
export function buildAcademicBridges(invoke) {
  const out = {};
  for (const def of ACADEMIC_SHIM_METHODS) {
    const bridge = (out[def.bridge] ??= {});
    bridge[def.method] = async (...values) => {
      const got = await invoke(def.channel, ...values);
      if (def.decode !== 'thumbnail') return got;
      const b64 = got?.ok ? got.bytes?.base64 : null;
      return typeof b64 === 'string' ? { ok: true, bytes: base64ToBytes(b64), type: got.type } : { ok: false };
    };
  }
  return out;
}
