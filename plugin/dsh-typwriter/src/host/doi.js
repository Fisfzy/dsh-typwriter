// 在线引文查询：按 DOI 拿 BibTeX、按标题搜论文、按 ISBN 查书、按 PMID 查 PubMed 记录。
//
// 来源：doi.org 的内容协商（它把请求转给发行该 DOI 的注册机构——Crossref、DataCite、mEDRA、
// JaLC…——每家都能答 application/x-bibtex；答不了的发落地页且同样是 200，所以只有真是一个
// 条目才算拿到）、Crossref + DataCite（arXiv 的记录，标题搜索）、Open Library（ISBN）、
// NCBI eutils（PMID）。
//
// 全部走全局 fetch + AbortSignal.timeout，零 Electron 依赖。失败返回 { ok:false, reason } 不抛：
// offline（网络不通）/ not-found / no-bibtex / failed（HTTP 错误、不是 JSON），对话框按它定文案。
// 各服务的基址可用 endpoints 覆写——只为本地 mock 服务器测试，生产用默认常量。

export const DOI_ENDPOINTS = Object.freeze({
  doiResolver: 'https://doi.org',
  crossref: 'https://api.crossref.org',
  datacite: 'https://api.datacite.org',
  openLibrary: 'https://openlibrary.org',
  pubmed: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
});

const TIMEOUT_MS = 15_000;
// 比对话框显示的多：排序需要余量才能把对的论文从某个来源的顺序里提上来
const CROSSREF_ROWS = 20;
const DATACITE_ROWS = 25;
// 一个人会引用的东西；Crossref 还登记期刊、期、图、同行评审
const CITABLE = new Set([
  'journal-article',
  'proceedings-article',
  'book',
  'book-chapter',
  'monograph',
  'edited-book',
  'reference-book',
  'reference-entry',
  'posted-content',
  'report',
  'dissertation',
  'standard'
]);

const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/;
const ISBN_PATTERN = /^\d{9}[\dX]$|^\d{13}$/;
const PMID_PATTERN = /^\d{1,9}$/;

const errorMessage = (e) => (e instanceof Error ? e.message : String(e));

function resolve(opts = {}) {
  return {
    fetch: opts.fetch ?? globalThis.fetch,
    userAgent: opts.userAgent ?? 'Typwriter/0',
    endpoints: { ...DOI_ENDPOINTS, ...(opts.endpoints || {}) },
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS
  };
}

/**
 * doi.org 给某个 DOI 的 BibTeX。404 = 没登记；406/415 = 这家注册机构不给 BibTeX；
 * 200 但不是条目（落地页）同样算 no-bibtex。
 * @returns {Promise<{ ok: true, bibtex: string } | { ok: false, reason: 'not-found' | 'no-bibtex' | 'offline' | 'failed', error?: string }>}
 */
export async function lookupDoi(doi, opts = {}) {
  const o = resolve(opts);
  const id = typeof doi === 'string' ? doi.trim() : '';
  if (!DOI_PATTERN.test(id)) return { ok: false, reason: 'not-found' };
  // 每一段各自转义：斜杠是 DOI 自己的，doi.org 按原样读
  const url = `${o.endpoints.doiResolver}/${id.split('/').map(encodeURIComponent).join('/')}`;
  let res;
  try {
    res = await o.fetch(url, {
      headers: { Accept: 'application/x-bibtex; charset=utf-8', 'User-Agent': o.userAgent },
      redirect: 'follow',
      signal: AbortSignal.timeout(o.timeoutMs)
    });
  } catch (e) {
    return { ok: false, reason: 'offline', error: errorMessage(e) };
  }
  if (res.status === 404) return { ok: false, reason: 'not-found' };
  if (res.status === 406 || res.status === 415) return { ok: false, reason: 'no-bibtex' };
  if (!res.ok) return { ok: false, reason: 'failed', error: `HTTP ${res.status}` };
  let bibtex;
  try {
    bibtex = await res.text();
  } catch (e) {
    return { ok: false, reason: 'offline', error: errorMessage(e) };
  }
  return /^\s*@\w+\s*\{/.test(bibtex) ? { ok: true, bibtex } : { ok: false, reason: 'no-bibtex' };
}

/**
 * 标题搜索：Crossref 一路，DataCite 两路（短语精确匹配 + 每个词都出现），结果合并去重、不排序。
 * 三路全败才算失败；其中任何一路是网络不通就报 offline。
 * @returns {Promise<{ ok: true, hits: Array<{ doi: string, title: string, authors: string[], venue: string, year: string, cites: number }> } | { ok: false, reason: 'offline' | 'failed', error?: string }>}
 */
export async function searchWorks(query, opts = {}) {
  const o = resolve(opts);
  const q = (typeof query === 'string' ? query : '').trim().slice(0, 300);
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => w.length > 1) ?? [];
  if (!words.length) return { ok: true, hits: [] };

  const datacite = (dsQuery) =>
    getJson(
      `${o.endpoints.datacite}/dois?query=${encodeURIComponent(dsQuery)}&client-id=arxiv.content&page%5Bsize%5D=${DATACITE_ROWS}` +
        '&fields%5Bdois%5D=doi,titles,creators,publicationYear',
      o
    );
  const crossref = getJson(
    `${o.endpoints.crossref}/works?query.bibliographic=${encodeURIComponent(q)}&rows=${CROSSREF_ROWS}` +
      '&select=DOI,title,author,container-title,publisher,issued,type,is-referenced-by-count',
    o
  );
  const phrase = datacite(`titles.title:"${words.join(' ')}"`);
  const everyWord = datacite(words.map((w) => `(titles.title:${w} OR creators.familyName:${w})`).join(' AND '));

  const [c, p, e] = await Promise.all([crossref, phrase, everyWord]);
  if (!c.ok && !p.ok && !e.ok) {
    const offline = [c, p, e].some((a) => !a.ok && a.reason === 'offline');
    return { ok: false, reason: offline ? 'offline' : 'failed', error: c.error };
  }

  const hits = [];
  const seen = new Set();
  const add = (hit) => {
    if (!hit || seen.has(hit.doi.toLowerCase())) return;
    seen.add(hit.doi.toLowerCase());
    hits.push(hit);
  };
  if (c.ok) for (const item of asArray(field(field(c.body, 'message'), 'items'))) add(crossrefHit(item));
  for (const answer of [p, e]) if (answer.ok) for (const item of asArray(field(answer.body, 'data'))) add(dataciteHit(item));
  return { ok: true, hits };
}

/**
 * 一本书的条目：Open Library 的版本记录（书名、出版社、年份）+ 搜索接口（作者名）。
 * @returns {Promise<{ ok: true, bibtex: string } | { ok: false, reason: 'not-found' | 'offline' | 'failed', error?: string }>}
 */
export async function lookupIsbn(isbn, opts = {}) {
  const o = resolve(opts);
  const id = typeof isbn === 'string' ? isbn.trim() : '';
  if (!ISBN_PATTERN.test(id)) return { ok: false, reason: 'not-found' };
  const [edition, work] = await Promise.all([
    getJson(`${o.endpoints.openLibrary}/isbn/${id}.json`, o),
    getJson(`${o.endpoints.openLibrary}/search.json?isbn=${id}&fields=author_name&limit=1`, o)
  ]);
  if (!edition.ok) return failure(edition);
  const title = [text(field(edition.body, 'title')), text(field(edition.body, 'subtitle'))].filter(Boolean).join(': ');
  if (!title) return { ok: false, reason: 'not-found' };
  const authors = work.ok ? asArray(field(asArray(field(work.body, 'docs'))[0], 'author_name')).map(text).filter(Boolean) : [];
  const fields = {
    title,
    // "Donald E. Knuth" 是 BibTeX 自己会拆的名字；"van"、"de" 这类前缀保留在名字里
    author: authors.join(' and '),
    publisher: asArray(field(edition.body, 'publishers')).map(text).find(Boolean) ?? '',
    year: /\b(\d{4})\b/.exec(text(field(edition.body, 'publish_date')))?.[1] ?? '',
    isbn: id
  };
  return { ok: true, bibtex: entry('book', 'isbn', fields) };
}

/**
 * 一条 PubMed 记录：有 DOI 就给 DOI（交给 doi.org 拿条目）；没有就用记录本身拼一条。
 * @returns {Promise<{ ok: true, doi: string } | { ok: true, bibtex: string } | { ok: false, reason: 'not-found' | 'offline' | 'failed', error?: string }>}
 */
export async function lookupPmid(pmid, opts = {}) {
  const o = resolve(opts);
  const id = typeof pmid === 'string' ? pmid.trim() : '';
  if (!PMID_PATTERN.test(id)) return { ok: false, reason: 'not-found' };
  const got = await getJson(`${o.endpoints.pubmed}/esummary.fcgi?db=pubmed&id=${id}&retmode=json`, o);
  if (!got.ok) return failure(got);
  const record = field(field(got.body, 'result'), id);
  if (!record || field(record, 'error') || !text(field(record, 'title'))) return { ok: false, reason: 'not-found' };

  const doi = asArray(field(record, 'articleids'))
    .filter((x) => text(field(x, 'idtype')) === 'doi')
    .map((x) => text(field(x, 'value')))
    .find((v) => DOI_PATTERN.test(v));
  if (doi) return { ok: true, doi };

  const names = asArray(field(record, 'authors'))
    .map((a) => (text(field(a, 'authtype')) === 'CollectiveName' ? `{${text(field(a, 'name'))}}` : medlineName(text(field(a, 'name')))))
    .filter(Boolean);
  const fields = {
    // 记录自带的标点：结尾的句点、译名标题外的方括号
    title: text(field(record, 'title')).replace(/^\[(.*)\]\.?$/, '$1').replace(/\.$/, ''),
    author: names.join(' and '),
    journal: text(field(record, 'fulljournalname')).replace(/\s*\([^)]*\)$/, '') || text(field(record, 'source')),
    volume: text(field(record, 'volume')),
    number: text(field(record, 'issue')),
    pages: fullRange(text(field(record, 'pages'))),
    year: /^(\d{4})/.exec(text(field(record, 'pubdate')))?.[1] ?? '',
    eprint: id,
    eprinttype: 'pubmed'
  };
  return { ok: true, bibtex: entry('article', `pmid${id}`, fields) };
}

/** 一次 GET：网络异常 → offline；非 2xx → failed（带状态码）；不是 JSON → failed */
async function getJson(url, { fetch, userAgent, timeoutMs }) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': userAgent },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    return { ok: false, reason: 'offline', error: errorMessage(e) };
  }
  if (!res.ok) return { ok: false, reason: 'failed', status: res.status, error: `HTTP ${res.status}` };
  try {
    return { ok: true, body: await res.json() };
  } catch {
    return { ok: false, reason: 'failed', error: 'not JSON' };
  }
}

function failure(got) {
  return got.status === 404 ? { ok: false, reason: 'not-found' } : { ok: false, reason: got.reason, error: got.error };
}

function crossrefHit(item) {
  const doi = text(field(item, 'DOI'));
  const title = plain(text(asArray(field(item, 'title'))[0]));
  if (!doi || !title || !CITABLE.has(text(field(item, 'type')))) return null;
  const year = asArray(asArray(field(field(item, 'issued'), 'date-parts'))[0])[0];
  return {
    doi,
    title,
    authors: asArray(field(item, 'author')).map((a) => text(field(a, 'family')) || text(field(a, 'name'))).filter(Boolean),
    venue: plain(text(asArray(field(item, 'container-title'))[0])) || text(field(item, 'publisher')),
    year: typeof year === 'number' ? String(year) : '',
    cites: Number(field(item, 'is-referenced-by-count')) || 0
  };
}

function dataciteHit(item) {
  const a = field(item, 'attributes');
  const doi = text(field(a, 'doi'));
  const title = plain(text(field(asArray(field(a, 'titles'))[0], 'title')));
  if (!doi || !title) return null;
  return {
    // DataCite 把前缀小写；arXiv 自己写的是 10.48550/arXiv.<id>
    doi: doi.replace(/^10\.48550\/arxiv\./i, '10.48550/arXiv.'),
    title,
    authors: asArray(field(a, 'creators')).map((c) => text(field(c, 'familyName')) || text(field(c, 'name'))).filter(Boolean),
    venue: 'arXiv',
    year: String(field(a, 'publicationYear') ?? ''),
    cites: 0
  };
}

/** MEDLINE 的 "Smith JA" 写成 BibTeX 的 "Smith, J. A."；它老记录里全大写的姓转成首字母大写 */
function medlineName(name) {
  const m = /^(.*\S)\s+([A-Z]{1,4})$/.exec(name.trim());
  if (!m) return name.trim();
  const family = m[1] === m[1].toUpperCase() ? m[1].toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase()) : m[1];
  return `${family}, ${m[2].split('').join('. ')}.`;
}

/** "737-8" 是 737 到 738：MEDLINE 省掉了尾页与首页共用的前导数字 */
function fullRange(pages) {
  const m = /^(\d+)-(\d+)$/.exec(pages);
  if (!m || m[2].length >= m[1].length) return pages.replace('-', '--');
  return `${m[1]}--${m[1].slice(0, m[1].length - m[2].length)}${m[2]}`;
}

function entry(type, key, fields) {
  // 值是纯文本；只有机构作者保留花括号，让它仍是一个名字
  const lines = Object.entries(fields)
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k} = {${k === 'author' ? v : v.replace(/[{}]/g, '')}},`);
  return `@${type}{${key},\n${lines.join('\n')}\n}`;
}

/** 注册机构的标题带标记（<i>、<sub>、MathML）和实体；列表里只显示文字 */
function plain(s) {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function field(o, name) {
  return o && typeof o === 'object' ? o[name] : undefined;
}

function asArray(o) {
  return Array.isArray(o) ? o : [];
}

function text(o) {
  return typeof o === 'string' ? o.trim() : typeof o === 'number' ? String(o) : '';
}
