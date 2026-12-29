// Zotero 引文桥：只走 Better BibTeX 的本机 JSON-RPC（固定 127.0.0.1:23119）。
//
// 三个无状态调用：probe（Zotero 在不在、装没装 BBT）、search（item.search：库里的匹配项
// 连同 citekey，喂给应用内选择器）、export（item.export：选中的条目导出成 BibTeX/BibLaTeX）。
// 渲染端的 CSP 没给 Zotero 端口放 connect-src，所以请求只能由宿主发起。
//
// 刻意不用 BBT 自带的 CAYW 选择器：它弹的是 Zotero 自己的窗口，还握着一把"同时只能一个"
// 的集成锁，窗口开着期间请求一直阻塞——观感像卡死，窗口没人注意时就把自己卡住了。
// 在应用内搜索、挑选则全程可见、无锁。
//
// 零 Electron 依赖：只用全局 fetch + AbortSignal.timeout。

const DEFAULT_BASE = 'http://127.0.0.1:23119/better-bibtex';
const PROBE_TIMEOUT_MS = 2000;
const SEARCH_TIMEOUT_MS = 10_000;
const EXPORT_TIMEOUT_MS = 30_000;
// 空查询也是真请求：item.search('') 返回整个库，选择器打开时就靠它填满。封顶，因为"整个库"可能有几千条
const MAX_ITEMS = 100;

const errorMessage = (e) => (e instanceof Error ? e.message : String(e));

/** 只认回环地址：即便 baseUrl 被改写，请求也绝不会发到别的机器 */
export function isLoopbackUrl(url) {
  try {
    const host = new URL(String(url)).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function resolve(opts = {}) {
  return {
    fetch: opts.fetch ?? globalThis.fetch,
    baseUrl: String(opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, ''),
    timeoutMs: opts.timeoutMs
  };
}

/**
 * 一次 BBT JSON-RPC 调用。失败一律返回 { ok:false, error }，不抛：对渲染端来说
 * "Zotero 没开" 是常态而不是异常。
 */
async function bbtRpc(method, params, { fetch, baseUrl, timeoutMs }) {
  if (!isLoopbackUrl(baseUrl)) return { ok: false, error: 'refusing a non-loopback Zotero address' };
  let res;
  try {
    res = await fetch(`${baseUrl}/json-rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
  if (!res.ok) return { ok: false, error: `Zotero answered ${res.status}` };
  let rpc;
  try {
    rpc = await res.json();
  } catch {
    return { ok: false, error: 'unexpected Zotero response' };
  }
  if (!rpc || typeof rpc !== 'object') return { ok: false, error: 'unexpected Zotero response' };
  if (rpc.error) {
    const message = typeof rpc.error?.message === 'string' ? rpc.error.message : '';
    return { ok: false, error: message || `${method} failed` };
  }
  return { ok: true, result: rpc.result };
}

/**
 * Zotero 在不在、装没装 Better BibTeX。
 * running：端口有应答（Zotero 的 connector server）；bbt：better-bibtex 路由存在且报告 ready——
 * 裸 Zotero 会应答端口，但那个路径是 404。
 * @returns {Promise<{ ok: true, running: boolean, bbt: boolean }>}
 */
export async function zoteroProbe(opts = {}) {
  const { fetch, baseUrl, timeoutMs } = resolve(opts);
  if (!isLoopbackUrl(baseUrl)) return { ok: true, running: false, bbt: false };
  try {
    const res = await fetch(`${baseUrl}/cayw?probe=1`, { signal: AbortSignal.timeout(timeoutMs ?? PROBE_TIMEOUT_MS) });
    const text = await res.text();
    return { ok: true, running: true, bbt: res.ok && /ready/i.test(text) };
  } catch {
    return { ok: true, running: false, bbt: false };
  }
}

/**
 * 库里匹配 query 的条目（CSL-JSON），只保留选择器那一行要显示的字段，外加一切都靠它的 citekey。
 * 没有citekey 的条目丢弃（导出不了）。空查询返回整个库，封顶 MAX_ITEMS。
 * @returns {Promise<{ ok: true, items: Array<{ citekey: string, title: string, author: string, year: string }> } | { ok: false, error: string }>}
 */
export async function zoteroSearch(query, opts = {}) {
  const q = typeof query === 'string' ? query.trim() : '';
  const rpc = await bbtRpc('item.search', [q], resolve({ ...opts, timeoutMs: opts.timeoutMs ?? SEARCH_TIMEOUT_MS }));
  if (!rpc.ok) return rpc;
  const items = (Array.isArray(rpc.result) ? rpc.result : [])
    .map((raw) => {
      const o = raw && typeof raw === 'object' ? raw : {};
      const citekey = typeof o.citekey === 'string' ? o.citekey : typeof o['citation-key'] === 'string' ? o['citation-key'] : '';
      const author = (Array.isArray(o.author) ? o.author : [])
        .map((a) => (typeof a?.family === 'string' ? a.family : typeof a?.literal === 'string' ? a.literal : ''))
        .filter(Boolean)
        .join(', ');
      const issued = o.issued?.['date-parts'];
      const year = String(issued?.[0]?.[0] ?? '');
      return { citekey, title: typeof o.title === 'string' ? o.title : '', author, year };
    })
    .filter((i) => i.citekey)
    .slice(0, MAX_ITEMS);
  return { ok: true, items };
}

/**
 * 选中的条目按 translator（如 "Better BibTeX" / "Better BibLaTeX"）导出成 bib 文本。
 * 现版 BBT 直接返回文本；有些版本包在数组里——取第一个字符串。
 * @returns {Promise<{ ok: true, bib: string } | { ok: false, error: string }>}
 */
export async function zoteroExport(keys, translator, opts = {}) {
  const list = Array.isArray(keys) ? keys.filter((k) => typeof k === 'string' && k) : [];
  const tr = typeof translator === 'string' ? translator : '';
  if (!list.length || !tr) return { ok: false, error: 'nothing to export' };
  const rpc = await bbtRpc('item.export', [list, tr], resolve({ ...opts, timeoutMs: opts.timeoutMs ?? EXPORT_TIMEOUT_MS }));
  if (!rpc.ok) return rpc;
  const result = rpc.result;
  const bib = typeof result === 'string' ? result : Array.isArray(result) ? result.find((r) => typeof r === 'string') : null;
  if (typeof bib !== 'string') return { ok: false, error: 'unexpected export response' };
  return { ok: true, bib };
}

export const ZOTERO_BASE = DEFAULT_BASE;
