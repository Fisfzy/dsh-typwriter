// Academic backend: Zotero (Better BibTeX JSON-RPC), DOI / ISBN / PMID lookups, saved templates and
// the Typst Universe gallery, plus the RPC handlers that tie them together. Every network call goes
// to a loopback mock server and every file lands in a temp folder, so nothing here touches the
// internet or the user's disk.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { lookupDoi, lookupIsbn, lookupPmid, searchWorks } from '../src/host/doi.js';
import {
	ACADEMIC_CHANNELS,
	ACADEMIC_SHIM_METHODS,
	base64ToBytes,
	buildAcademicBridges,
	createAcademicHandlers
} from '../src/host/academic-rpc.js';
import { createDispatch } from '../src/host/rpc.js';
import {
	applyUserTemplate,
	adoptStagedDir,
	clearTemplateIndexCache,
	confineToRoots,
	createStagedDir,
	deleteUserTemplate,
	discardStagedDir,
	fetchTemplateIndex,
	fetchThumbnail,
	isInsidePath,
	isTemplateId,
	listUserTemplates,
	ownStagedDir,
	saveUserTemplate,
	setAssertInsideRootsOverride,
	surveyProject,
	templateManifest,
	templatesFromIndex,
	unpackUniverseTemplate,
	updateUserTemplate
} from '../src/host/templates.js';
import { isLoopbackUrl, zoteroExport, zoteroProbe, zoteroSearch } from '../src/host/zotero.js';

const OUTSIDE = 'path outside the open workspace';
const UA = 'Typwriter/test';

// ---- helpers -------------------------------------------------------------------------------------

async function tempDir(t, prefix) {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

const json = (res, status, value) => {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(value));
};

/** a loopback HTTP server; `respond` decides every reply, `requests` records what was asked */
async function mockServer(t, respond) {
	const requests = [];
	const server = createServer((req, res) => {
		let body = '';
		req.on('data', (c) => {
			body += c;
		});
		req.on('end', () => {
			requests.push({ method: req.method, url: req.url, headers: req.headers, body });
			req.body = body;
			respond(req, res, body);
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(
		() =>
			new Promise((resolve) => {
				// drop keep-alive and hung connections first, or close() would wait on them
				server.closeAllConnections();
				server.close(resolve);
			})
	);
	return { url: `http://127.0.0.1:${server.address().port}`, requests, server };
}

/** a loopback port nothing listens on any more */
async function refusedUrl(t) {
	const { server } = await mockServer(t, () => {});
	const url = `http://127.0.0.1:${server.address().port}`;
	await new Promise((resolve) => server.close(resolve));
	return { url };
}

async function exists(path) {
	return stat(path).then(
		() => true,
		() => false
	);
}

function tarCommand() {
	return process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

function run(cmd, args, opts = {}) {
	return new Promise((resolve, reject) =>
		execFile(cmd, args, { windowsHide: true, ...opts }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message))) : resolve(stdout)))
	);
}

/** a Typst Universe package tarball laid out the way packages.typst.org ships them */
async function universeTarball(t, { template, path = 'template', entrypoint = 'main.typ' } = {}) {
	const src = await tempDir(t, 'typwriter-universe-src-');
	const files = { 'typst.toml': 'package', 'template/main.typ': 'x', 'template/lib.typ': 'y', 'template/assets/logo.png': 'z' };
	for (const [rel, content] of Object.entries(files)) {
		await mkdir(join(src, rel, '..'), { recursive: true });
		await writeFile(join(src, rel), content);
	}
	const toml = ['[package]', 'name = "demo"', 'version = "0.1.0"', ''];
	if (template !== false) toml.push('[template]', `path = "${path}"`, `entrypoint = "${entrypoint}"`, 'thumbnail = "thumbnail.png"');
	await writeFile(join(src, 'typst.toml'), `${toml.join('\n')}\n`);
	const archive = join(await tempDir(t, 'typwriter-universe-tgz-'), 'package.tar.gz');
	// COPYFILE_DISABLE: macOS tar would otherwise add AppleDouble "._" entries for extended attributes
	await run(tarCommand(), ['-czf', archive, '-C', src, 'typst.toml', 'template'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
	return readFile(archive);
}

/** mounts every service the DOI module talks to on one mock server */
function doiRoutes(extra = {}) {
	return (req, res) => {
		const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
		const route = extra[pathname];
		if (route) return route(req, res);
		if (pathname.startsWith('/crossref/works')) return json(res, 200, { message: { items: [] } });
		if (pathname.startsWith('/datacite/dois')) return json(res, 200, { data: [] });
		if (pathname === '/10.1000/known') {
			res.writeHead(200, { 'content-type': 'application/x-bibtex' });
			return res.end('@article{known_2020,\n  title = {Known},\n}');
		}
		if (pathname === '/10.1000/landing') {
			res.writeHead(200, { 'content-type': 'text/html' });
			return res.end('<html>landing page</html>');
		}
		if (pathname === '/10.1000/gone') return json(res, 404, {});
		if (pathname === '/10.1000/nobib') return json(res, 406, {});
		if (pathname === '/10.1000/broken') return json(res, 500, {});
		return json(res, 404, {});
	};
}

// ---- zotero --------------------------------------------------------------------------------------

describe('zotero: Better BibTeX client', () => {
	it('accepts only loopback addresses', () => {
		assert.equal(isLoopbackUrl('http://127.0.0.1:23119/better-bibtex'), true);
		assert.equal(isLoopbackUrl('http://localhost:23119/better-bibtex'), true);
		assert.equal(isLoopbackUrl('http://[::1]:23119/better-bibtex'), true);
		assert.equal(isLoopbackUrl('http://example.com/better-bibtex'), false);
		assert.equal(isLoopbackUrl('http://192.168.1.2:23119/better-bibtex'), false);
		assert.equal(isLoopbackUrl('not a url'), false);
	});

	it('probe reports running + bbt when the cayw probe says ready', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			assert.equal(req.url, '/better-bibtex/cayw?probe=1');
			res.writeHead(200, { 'content-type': 'text/plain' });
			res.end('ready');
		});
		assert.deepEqual(await zoteroProbe({ baseUrl: `${srv.url}/better-bibtex` }), { ok: true, running: true, bbt: true });
	});

	it('probe: a plain Zotero answers the port but 404s the route -> running without bbt', async (t) => {
		const srv = await mockServer(t, (req, res) => json(res, 404, { error: 'not found' }));
		assert.deepEqual(await zoteroProbe({ baseUrl: `${srv.url}/better-bibtex` }), { ok: true, running: true, bbt: false });
	});

	it('probe: a 200 that does not say ready is running without bbt', async (t) => {
		const srv = await mockServer(t, (req, res) => res.end('http-ok'));
		assert.deepEqual(await zoteroProbe({ baseUrl: `${srv.url}/better-bibtex` }), { ok: true, running: true, bbt: false });
	});

	it('probe: nothing listening -> not running, never throws', async (t) => {
		const refused = await refusedUrl(t);
		assert.deepEqual(await zoteroProbe({ baseUrl: `${refused.url}/better-bibtex` }), { ok: true, running: false, bbt: false });
	});

	it('probe: a hung port times out into "not running"', async (t) => {
		const srv = await mockServer(t, () => {});
		const started = Date.now();
		const got = await zoteroProbe({ baseUrl: `${srv.url}/better-bibtex`, timeoutMs: 150 });
		assert.deepEqual(got, { ok: true, running: false, bbt: false });
		assert.ok(Date.now() - started < 5000);
	});

	it('probe: a non-loopback address is refused without any request', async (t) => {
		const srv = await mockServer(t, (req, res) => res.end('ready'));
		let calls = 0;
		const fetch = async (...a) => {
			calls++;
			return globalThis.fetch(...a);
		};
		assert.deepEqual(await zoteroProbe({ baseUrl: 'http://zotero.example/better-bibtex', fetch }), { ok: true, running: false, bbt: false });
		assert.equal(calls, 0);
		assert.equal(srv.requests.length, 0);
	});

	it('search posts item.search over JSON-RPC and keeps what the picker shows', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			assert.equal(req.method, 'POST');
			assert.equal(req.url, '/better-bibtex/json-rpc');
			assert.equal(req.headers['content-type'], 'application/json');
			assert.equal(req.headers.accept, 'application/json');
			const body = JSON.parse(req.body);
			assert.deepEqual(body, { jsonrpc: '2.0', method: 'item.search', params: ['  deep learning  '.trim()] });
			json(res, 200, {
				result: [
					{ citekey: 'smith2020', title: 'A Paper', author: [{ family: 'Smith' }, { family: 'van Doe' }], issued: { 'date-parts': [[2020, 3]] } },
					{ 'citation-key': 'org1999', title: 'A Report', author: [{ literal: 'World Bank' }], issued: { 'date-parts': [['1999']] } },
					{ title: 'No citekey' },
					{ citekey: 'noyear', title: 'Undated' },
					'garbage',
					null
				]
			});
		});
		const got = await zoteroSearch('  deep learning  ', { baseUrl: `${srv.url}/better-bibtex` });
		assert.deepEqual(got, {
			ok: true,
			items: [
				{ citekey: 'smith2020', title: 'A Paper', author: 'Smith, van Doe', year: '2020' },
				{ citekey: 'org1999', title: 'A Report', author: 'World Bank', year: '1999' },
				{ citekey: 'noyear', title: 'Undated', author: '', year: '' }
			]
		});
	});

	it('search: an empty query is a real request (the whole library) and the list is capped at 100', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			const body = JSON.parse(req.body);
			assert.deepEqual(body.params, ['']);
			json(res, 200, { result: Array.from({ length: 250 }, (_, i) => ({ citekey: `k${i}`, title: `T${i}` })) });
		});
		const got = await zoteroSearch(undefined, { baseUrl: `${srv.url}/better-bibtex` });
		assert.equal(got.ok, true);
		assert.equal(got.items.length, 100);
		assert.equal(got.items[0].citekey, 'k0');
	});

	it('search: a JSON-RPC error, a bad HTTP status and a dead port all come back as { ok: false }', async (t) => {
		const rpc = await mockServer(t, (req, res) => json(res, 200, { error: { message: 'method not found' } }));
		assert.deepEqual(await zoteroSearch('x', { baseUrl: `${rpc.url}/better-bibtex` }), { ok: false, error: 'method not found' });
		const noMessage = await mockServer(t, (req, res) => json(res, 200, { error: {} }));
		assert.deepEqual(await zoteroSearch('x', { baseUrl: `${noMessage.url}/better-bibtex` }), { ok: false, error: 'item.search failed' });
		const status = await mockServer(t, (req, res) => json(res, 500, {}));
		assert.deepEqual(await zoteroSearch('x', { baseUrl: `${status.url}/better-bibtex` }), { ok: false, error: 'Zotero answered 500' });
		const notJson = await mockServer(t, (req, res) => res.end('<html>'));
		assert.deepEqual(await zoteroSearch('x', { baseUrl: `${notJson.url}/better-bibtex` }), { ok: false, error: 'unexpected Zotero response' });
		const refused = await refusedUrl(t);
		const dead = await zoteroSearch('x', { baseUrl: `${refused.url}/better-bibtex` });
		assert.equal(dead.ok, false);
		assert.equal(typeof dead.error, 'string');
	});

	it('search: a hung port times out into { ok: false }', async (t) => {
		const srv = await mockServer(t, () => {});
		const got = await zoteroSearch('x', { baseUrl: `${srv.url}/better-bibtex`, timeoutMs: 150 });
		assert.equal(got.ok, false);
		assert.match(got.error, /timeout|aborted|terminated/i);
	});

	it('search: a non-loopback address is refused', async () => {
		let calls = 0;
		const fetch = async () => {
			calls++;
			throw new Error('must not be called');
		};
		assert.deepEqual(await zoteroSearch('x', { baseUrl: 'https://10.0.0.5/better-bibtex', fetch }), {
			ok: false,
			error: 'refusing a non-loopback Zotero address'
		});
		assert.equal(calls, 0);
	});

	it('export posts item.export with the keys and the translator', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			const body = JSON.parse(req.body);
			assert.deepEqual(body, { jsonrpc: '2.0', method: 'item.export', params: [['a', 'b'], 'Better BibLaTeX'] });
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ result: '@book{a,\n title = {A}\n}\n@book{b,\n title = {B}\n}\n' }));
		});
		assert.deepEqual(await zoteroExport(['a', '', 'b', 7], 'Better BibLaTeX', { baseUrl: `${srv.url}/better-bibtex` }), {
			ok: true,
			bib: '@book{a,\n title = {A}\n}\n@book{b,\n title = {B}\n}\n'
		});
	});

	it('export unwraps versions of BBT that wrap the text in an array', async (t) => {
		const srv = await mockServer(t, (req, res) => json(res, 200, { result: [42, '@book{a}', null] }));
		assert.deepEqual(await zoteroExport(['a'], 'Better BibTeX', { baseUrl: `${srv.url}/better-bibtex` }), { ok: true, bib: '@book{a}' });
	});

	it('export refuses an empty selection or a missing translator before going online', async (t) => {
		const srv = await mockServer(t, (req, res) => json(res, 200, { result: '' }));
		assert.deepEqual(await zoteroExport([], 'Better BibTeX', { baseUrl: `${srv.url}/better-bibtex` }), { ok: false, error: 'nothing to export' });
		assert.deepEqual(await zoteroExport(['a'], '', { baseUrl: `${srv.url}/better-bibtex` }), { ok: false, error: 'nothing to export' });
		assert.deepEqual(await zoteroExport('a', 'Better BibTeX', { baseUrl: `${srv.url}/better-bibtex` }), { ok: false, error: 'nothing to export' });
		assert.equal(srv.requests.length, 0);
	});

	it('export reports a JSON-RPC error and an unusable result', async (t) => {
		const srv = await mockServer(t, (req, res) => json(res, 200, { error: { message: 'unknown translator' } }));
		assert.deepEqual(await zoteroExport(['a'], 'Nope', { baseUrl: `${srv.url}/better-bibtex` }), { ok: false, error: 'unknown translator' });
		const weird = await mockServer(t, (req, res) => json(res, 200, { result: { bytes: 1 } }));
		assert.deepEqual(await zoteroExport(['a'], 'Better BibTeX', { baseUrl: `${weird.url}/better-bibtex` }), { ok: false, error: 'unexpected export response' });
	});
});

// ---- doi / isbn / pmid ---------------------------------------------------------------------------

describe('doi: online citation lookup', () => {
	it('lookup negotiates BibTeX through doi.org with the right Accept and User-Agent', async (t) => {
		const srv = await mockServer(t, doiRoutes());
		const got = await lookupDoi(' 10.1000/known ', { endpoints: { doiResolver: srv.url }, userAgent: UA });
		assert.deepEqual(got, { ok: true, bibtex: '@article{known_2020,\n  title = {Known},\n}' });
		const req = srv.requests[0];
		assert.equal(req.url, '/10.1000/known');
		assert.equal(req.headers.accept, 'application/x-bibtex; charset=utf-8');
		assert.equal(req.headers['user-agent'], UA);
	});

	it('lookup escapes each DOI segment on its own so the slashes stay the DOI\u2019s', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-type': 'application/x-bibtex' });
			res.end('@misc{x}');
		});
		await lookupDoi('10.1000/a+b/c=d', { endpoints: { doiResolver: srv.url }, userAgent: UA });
		assert.equal(srv.requests[0].url, '/10.1000/a%2Bb/c%3Dd');
		// a DOI with whitespace is not a DOI: refused before any request
		assert.deepEqual(await lookupDoi('10.1000/a b', { endpoints: { doiResolver: srv.url } }), { ok: false, reason: 'not-found' });
		assert.equal(srv.requests.length, 1);
	});

	it('lookup maps the registry\u2019s answers onto reasons', async (t) => {
		const srv = await mockServer(t, doiRoutes());
		const opts = { endpoints: { doiResolver: srv.url }, userAgent: UA };
		assert.deepEqual(await lookupDoi('10.1000/landing', opts), { ok: false, reason: 'no-bibtex' });
		assert.deepEqual(await lookupDoi('10.1000/gone', opts), { ok: false, reason: 'not-found' });
		assert.deepEqual(await lookupDoi('10.1000/nobib', opts), { ok: false, reason: 'no-bibtex' });
		assert.deepEqual(await lookupDoi('10.1000/broken', opts), { ok: false, reason: 'failed', error: 'HTTP 500' });
	});

	it('lookup rejects a malformed DOI without a request', async (t) => {
		const srv = await mockServer(t, doiRoutes());
		for (const bad of ['', 'not a doi', '10.12/has space', '10.1234/', undefined, 42]) {
			assert.deepEqual(await lookupDoi(bad, { endpoints: { doiResolver: srv.url } }), { ok: false, reason: 'not-found' });
		}
		assert.equal(srv.requests.length, 0);
	});

	it('lookup: a dead port is offline and a hung one times out as offline', async (t) => {
		const refused = await refusedUrl(t);
		const dead = await lookupDoi('10.1000/x', { endpoints: { doiResolver: refused.url } });
		assert.equal(dead.ok, false);
		assert.equal(dead.reason, 'offline');
		const hung = await mockServer(t, () => {});
		const slow = await lookupDoi('10.1000/x', { endpoints: { doiResolver: hung.url }, timeoutMs: 150 });
		assert.equal(slow.ok, false);
		assert.equal(slow.reason, 'offline');
	});

	it('search merges Crossref and DataCite, drops what nobody cites, and de-duplicates by DOI', async (t) => {
		const srv = await mockServer(
			t,
			doiRoutes({
				'/crossref/works': (req, res) =>
					json(res, 200, {
						message: {
							items: [
								{
									DOI: '10.1000/aaa',
									title: ['A <i>Fancy</i> Title'],
									author: [{ family: 'Smith', given: 'J' }, { family: 'Doe' }, { given: 'NoFamily' }],
									'container-title': ['Journal <b>of</b> Things'],
									issued: { 'date-parts': [[2020, 3]] },
									type: 'journal-article',
									'is-referenced-by-count': 42
								},
								{ DOI: '10.1000/journal', title: ['Journal'], type: 'journal' },
								{ DOI: '10.1000/zzz', title: ['A Book'], type: 'book', publisher: 'Pub Co', issued: { 'date-parts': [[null]] } },
								{ title: ['No DOI'], type: 'book' },
								{ DOI: '10.1000/notitle', type: 'book' }
							]
						}
					}),
				'/datacite/dois': (req, res) =>
					json(res, 200, {
						data: [
							{
								attributes: {
									doi: '10.48550/arxiv.2401.00001',
									titles: [{ title: 'Preprint Title' }],
									creators: [{ familyName: 'Doe', givenName: 'A' }, { name: 'Inst' }],
									publicationYear: 2024
								}
							},
							{ attributes: { doi: '10.1000/AAA', titles: [{ title: 'Dup' }], creators: [], publicationYear: 2020 } },
							{ attributes: { doi: '10.9999/notitle', titles: [] } }
						]
					})
			})
		);
		const got = await searchWorks('  A <fancy>  title!  ', {
			endpoints: { crossref: `${srv.url}/crossref`, datacite: `${srv.url}/datacite` },
			userAgent: UA
		});
		assert.equal(got.ok, true);
		// Crossref's hits come first in its own order, then DataCite's; "10.1000/AAA" was already seen
		assert.deepEqual(
			got.hits.map((h) => h.doi),
			['10.1000/aaa', '10.1000/zzz', '10.48550/arXiv.2401.00001']
		);
		assert.deepEqual(got.hits[0], {
			doi: '10.1000/aaa',
			title: 'A Fancy Title',
			authors: ['Smith', 'Doe'],
			venue: 'Journal of Things',
			year: '2020',
			cites: 42
		});
		assert.deepEqual(got.hits[1], { doi: '10.1000/zzz', title: 'A Book', authors: [], venue: 'Pub Co', year: '', cites: 0 });
		assert.deepEqual(got.hits[2], { doi: '10.48550/arXiv.2401.00001', title: 'Preprint Title', authors: ['Doe', 'Inst'], venue: 'arXiv', year: '2024', cites: 0 });

		const crossref = srv.requests.find((r) => r.url.startsWith('/crossref/works'));
		const q = new URL(crossref.url, 'http://x');
		assert.equal(q.searchParams.get('query.bibliographic'), 'A <fancy>  title!');
		assert.equal(q.searchParams.get('rows'), '20');
		assert.match(q.searchParams.get('select'), /^DOI,title,author,/);
		const datacite = srv.requests.filter((r) => r.url.startsWith('/datacite/dois'));
		assert.equal(datacite.length, 2);
		const queries = datacite.map((r) => new URL(r.url, 'http://x').searchParams.get('query'));
		assert.deepEqual(queries, ['titles.title:"fancy title"', '(titles.title:fancy OR creators.familyName:fancy) AND (titles.title:title OR creators.familyName:title)']);
		assert.equal(new URL(datacite[0].url, 'http://x').searchParams.get('client-id'), 'arxiv.content');
		for (const r of srv.requests) {
			assert.equal(r.headers['user-agent'], UA);
			assert.equal(r.headers.accept, 'application/json');
		}
	});

	it('search with nothing to search for is an empty success without any request', async (t) => {
		const srv = await mockServer(t, doiRoutes());
		for (const q of ['', '   ', 'a', '!!', undefined]) {
			assert.deepEqual(await searchWorks(q, { endpoints: { crossref: `${srv.url}/crossref`, datacite: `${srv.url}/datacite` } }), { ok: true, hits: [] });
		}
		assert.equal(srv.requests.length, 0);
	});

	it('search: one source answering is enough', async (t) => {
		const refused = await refusedUrl(t);
		const srv = await mockServer(t, doiRoutes());
		const got = await searchWorks('something', { endpoints: { crossref: `${srv.url}/crossref`, datacite: refused.url }, userAgent: UA });
		assert.deepEqual(got, { ok: true, hits: [] });
	});

	it('search: all sources failing is failed, or offline when any of them could not connect', async (t) => {
		const srv = await mockServer(t, (req, res) => json(res, 503, {}));
		const failed = await searchWorks('something', { endpoints: { crossref: `${srv.url}/crossref`, datacite: `${srv.url}/datacite` } });
		assert.deepEqual(failed, { ok: false, reason: 'failed', error: 'HTTP 503' });
		const refused = await refusedUrl(t);
		const offline = await searchWorks('something', { endpoints: { crossref: refused.url, datacite: `${srv.url}/datacite` } });
		assert.equal(offline.ok, false);
		assert.equal(offline.reason, 'offline');
		const notJson = await mockServer(t, (req, res) => res.end('nope'));
		const bad = await searchWorks('something', { endpoints: { crossref: `${notJson.url}/crossref`, datacite: `${notJson.url}/datacite` } });
		assert.deepEqual(bad, { ok: false, reason: 'failed', error: 'not JSON' });
	});

	it('isbn builds a @book entry from the edition record and the search endpoint', async (t) => {
		const srv = await mockServer(
			t,
			doiRoutes({
				'/isbn/9780123456789.json': (req, res) =>
					json(res, 200, { title: 'Book', subtitle: 'A Sub', publishers: ['Pub Co', 'Other'], publish_date: 'March 2019' }),
				'/search.json': (req, res) => {
					const q = new URL(req.url, 'http://x');
					assert.equal(q.searchParams.get('isbn'), '9780123456789');
					assert.equal(q.searchParams.get('limit'), '1');
					json(res, 200, { docs: [{ author_name: ['Donald E. Knuth', 'Jane Doe'] }] });
				}
			})
		);
		const got = await lookupIsbn('978-0-12-345678-9'.replaceAll('-', ''), { endpoints: { openLibrary: srv.url }, userAgent: UA });
		assert.equal(got.ok, true);
		// every field line ends in a comma, the last one too: that is the reference's exact output
		assert.equal(
			got.bibtex,
			[
				'@book{isbn,',
				'  title = {Book: A Sub},',
				'  author = {Donald E. Knuth and Jane Doe},',
				'  publisher = {Pub Co},',
				'  year = {2019},',
				'  isbn = {9780123456789},',
				'}'
			].join('\n')
		);
	});

	it('isbn: a 10-digit ISBN works, the search endpoint is optional', async (t) => {
		const srv = await mockServer(
			t,
			doiRoutes({
				'/isbn/0387953942.json': (req, res) => json(res, 200, { title: 'Concrete Math', publishers: [], publish_date: '1989' }),
				'/search.json': (req, res) => json(res, 404, {})
			})
		);
		const got = await lookupIsbn('0387953942', { endpoints: { openLibrary: srv.url } });
		assert.equal(got.ok, true);
		assert.equal(got.bibtex, '@book{isbn,\n  title = {Concrete Math},\n  year = {1989},\n  isbn = {0387953942},\n}');
	});

	it('isbn: malformed input is not-found without a request; a 404 or a title-less record is not-found', async (t) => {
		const srv = await mockServer(t, doiRoutes({ '/isbn/9780123456788.json': (req, res) => json(res, 200, { publishers: ['X'] }) }));
		const opts = { endpoints: { openLibrary: srv.url } };
		for (const bad of ['', 'abc', '978012345678', '97801234567890', '978012345678x', 42]) {
			assert.deepEqual(await lookupIsbn(bad, opts), { ok: false, reason: 'not-found' });
		}
		assert.equal(srv.requests.length, 0);
		assert.deepEqual(await lookupIsbn('9780123456787', opts), { ok: false, reason: 'not-found' });
		assert.deepEqual(await lookupIsbn('9780123456788', opts), { ok: false, reason: 'not-found' });
		const refused = await refusedUrl(t);
		const dead = await lookupIsbn('9780123456789', { endpoints: { openLibrary: refused.url } });
		assert.equal(dead.ok, false);
		assert.equal(dead.reason, 'offline');
	});

	it('pmid prefers the record\u2019s DOI', async (t) => {
		const srv = await mockServer(t, pmmed({ '12345': { title: 'A study.', articleids: [{ idtype: 'pubmed', value: '12345' }, { idtype: 'doi', value: '10.1000/xyz' }] } }));
		const got = await lookupPmid(' 12345 ', { endpoints: { pubmed: `${srv.url}/eutils` }, userAgent: UA });
		assert.deepEqual(got, { ok: true, doi: '10.1000/xyz' });
		const q = new URL(srv.requests[0].url, 'http://x');
		assert.equal(q.pathname, '/eutils/esummary.fcgi');
		assert.equal(q.searchParams.get('db'), 'pubmed');
		assert.equal(q.searchParams.get('id'), '12345');
		assert.equal(q.searchParams.get('retmode'), 'json');
	});

	it('pmid without a DOI becomes a @article with MEDLINE names, page ranges and journal fixed up', async (t) => {
		const srv = await mockServer(
			t,
			pmmed({
				'12345': {
					title: '[A translated title].',
					authors: [
						{ name: 'SMITH JA', authtype: 'Author' },
						{ name: 'van der Berg X', authtype: 'Author' },
						{ name: 'Group X', authtype: 'CollectiveName' },
						{ name: '', authtype: 'Author' }
					],
					fulljournalname: 'Journal of Things (Online)',
					source: 'J Things',
					volume: '12',
					issue: '3',
					pages: '737-8',
					pubdate: '2021 Jan 15',
					articleids: [{ idtype: 'doi', value: 'not-a-doi' }]
				}
			})
		);
		const got = await lookupPmid('12345', { endpoints: { pubmed: `${srv.url}/eutils` }, userAgent: UA });
		assert.equal(got.ok, true);
		assert.equal(
			got.bibtex,
			[
				'@article{pmid12345,',
				'  title = {A translated title},',
				'  author = {Smith, J. A. and van der Berg, X. and {Group X}},',
				'  journal = {Journal of Things},',
				'  volume = {12},',
				'  number = {3},',
				'  pages = {737--738},',
				'  year = {2021},',
				'  eprint = {12345},',
				'  eprinttype = {pubmed},',
				'}'
			].join('\n')
		);
	});

	it('pmid: a short page range, a source-only journal and an invalid id', async (t) => {
		const srv = await mockServer(t, pmmed({ '7': { title: 'T', source: 'Source J', pages: '12-15', pubdate: '1999' } }));
		const got = await lookupPmid('7', { endpoints: { pubmed: `${srv.url}/eutils` } });
		assert.equal(got.bibtex, '@article{pmid7,\n  title = {T},\n  journal = {Source J},\n  pages = {12--15},\n  year = {1999},\n  eprint = {7},\n  eprinttype = {pubmed},\n}');
		const srv2 = await mockServer(t, pmmed({ '8': { title: 'T', pages: '10', pubdate: '2000' } }));
		assert.match((await lookupPmid('8', { endpoints: { pubmed: srv2.url } })).bibtex, /pages = \{10\},/);
	});

	it('pmid: an unknown id, a record with an error, or a malformed id are not-found', async (t) => {
		const srv = await mockServer(t, pmmed({ '9': { error: 'cannot get document summary' } }));
		const opts = { endpoints: { pubmed: `${srv.url}/eutils` } };
		assert.deepEqual(await lookupPmid('12345', opts), { ok: false, reason: 'not-found' });
		assert.deepEqual(await lookupPmid('9', opts), { ok: false, reason: 'not-found' });
		for (const bad of ['', 'abc', '1234567890', '-1', '1.5', 42]) {
			assert.deepEqual(await lookupPmid(bad, opts), { ok: false, reason: 'not-found' });
		}
		const refused = await refusedUrl(t);
		const dead = await lookupPmid('12345', { endpoints: { pubmed: refused.url } });
		assert.equal(dead.ok, false);
		assert.equal(dead.reason, 'offline');
	});
});

function pmmed(result) {
	return (req, res) => json(res, 200, { result });
}

// ---- templates: pure helpers --------------------------------------------------------------------

describe('templates: path and id checks', () => {
	it('isInsidePath accepts root-relative paths and refuses everything that climbs out', () => {
		assert.equal(isInsidePath('main.typ'), true);
		assert.equal(isInsidePath('chapters/intro.typ'), true);
		assert.equal(isInsidePath('chapters\\intro.typ'), true);
		assert.equal(isInsidePath('a/../b'), true);
		assert.equal(isInsidePath(''), false);
		assert.equal(isInsidePath('../x'), false);
		assert.equal(isInsidePath('a/../../x'), false);
		assert.equal(isInsidePath('..\\x'), false);
		assert.equal(isInsidePath('/etc/passwd'), false);
		assert.equal(isInsidePath('C:\\win'), false);
		assert.equal(isInsidePath('a\0b'), false);
		assert.equal(isInsidePath(42), false);
	});

	it('isTemplateId accepts one plain folder name', () => {
		assert.equal(isTemplateId('paper'), true);
		assert.equal(isTemplateId('my-paper-2'), true);
		assert.equal(isTemplateId('a'.repeat(60)), true);
		assert.equal(isTemplateId('Paper'), false);
		assert.equal(isTemplateId('-x'), false);
		assert.equal(isTemplateId('a/b'), false);
		assert.equal(isTemplateId('.hidden'), false);
		assert.equal(isTemplateId('a'.repeat(61)), false);
		assert.equal(isTemplateId(undefined), false);
	});

	it('templateManifest reads the [template] table with either quote style', () => {
		assert.deepEqual(templateManifest('[package]\nname = "x"\n[template]\npath = "tpl"\nentrypoint = \'main.typ\'\n'), { path: 'tpl', entrypoint: 'main.typ' });
		assert.deepEqual(templateManifest('[template]\npath=""\nentrypoint="main.typ"'), { path: '', entrypoint: 'main.typ' });
		assert.equal(templateManifest('[package]\nname = "x"'), null);
		assert.equal(templateManifest('[template]\npath = "tpl"'), null);
		assert.equal(templateManifest('[template]\npath = "tpl"\nentrypoint = "has \\"quote"'), null);
		assert.equal(templateManifest(''), null);
		assert.equal(templateManifest(undefined), null);
	});

	it('ownStagedDir only accepts a direct child of .staging', () => {
		const dir = '/data/templates';
		assert.equal(ownStagedDir(dir, '/data/templates/.staging/abc'), join(dir, '.staging', 'abc'));
		for (const bad of ['/data/templates/.staging', '/data/templates/.staging/', '/data/templates/.staging/../x', '/data/templates/.staging/a/b', '/data/templates/x', '/elsewhere/.staging/abc', 'relative', '', undefined, 42]) {
			assert.throws(() => ownStagedDir(dir, bad), /Unknown staging folder/);
		}
	});

	it('templatesFromIndex keeps one newest template per package, filters by compiler, and sorts by name', () => {
		const index = [
			{ name: 'zeta', version: '1.0.0', template: { entrypoint: 'lib.typ' }, compiler: '0.12.0', description: 'd', authors: ['Ann <a@x.io>', 'Bob', ''], keywords: ['k', 3], categories: ['c'], extra: true },
			{ name: 'alpha', version: '0.2.0', template: { entrypoint: 'x.typ' }, compiler: '0.14.0' },
			{ name: 'zeta', version: '1.1.0', template: { entrypoint: 'lib.typ', thumbnail: 't.png' }, compiler: '0.13.0' },
			{ name: 'zeta', version: '1.2.0', template: { entrypoint: 'lib.typ' }, compiler: '0.99.0' },
			{ name: 'plain', version: '1.0.0' },
			{ name: 'BAD', version: '1.0.0', template: { entrypoint: 'x.typ' } },
			{ name: 'bad', version: '1.0', template: { entrypoint: 'x.typ' } },
			{ name: 'noplug', version: '1.0.0', template: {} },
			'garbage',
			null
		];
		const all = templatesFromIndex(index);
		assert.deepEqual(
			all.map((t) => `${t.name}@${t.version}`),
			['alpha@0.2.0', 'zeta@1.2.0']
		);
		assert.deepEqual(all[1], {
			name: 'zeta',
			version: '1.2.0',
			description: '',
			authors: [],
			keywords: [],
			categories: [],
			thumbnail: false
		});
		const old = templatesFromIndex(index, '0.13.0');
		assert.deepEqual(
			old.map((t) => `${t.name}@${t.version}`),
			['zeta@1.1.0']
		);
		assert.equal(old[0].thumbnail, true);
		const described = templatesFromIndex([index[0]], '0.13.0');
		assert.deepEqual(described[0], { name: 'zeta', version: '1.0.0', description: 'd', authors: ['Ann', 'Bob'], keywords: ['k'], categories: ['c'], thumbnail: false });
		assert.deepEqual(templatesFromIndex({ nope: true }), []);
		assert.deepEqual(templatesFromIndex(null), []);
	});
});

// ---- templates: confinement ---------------------------------------------------------------------

describe('templates: path confinement', () => {
	it('allows a path inside a root and refuses one outside, with no roots, or with garbage', async (t) => {
		const root = await tempDir(t, 'typwriter-confine-');
		const other = await tempDir(t, 'typwriter-confine-');
		await mkdir(join(root, 'sub'));
		assert.equal(await confineToRoots(join(root, 'sub'), [root]), join(root, 'sub'));
		assert.equal(await confineToRoots(root, [root]), root);
		assert.equal(await confineToRoots(join(root, 'sub', '..'), [root]), root);
		await assert.rejects(confineToRoots(other, [root]), { message: OUTSIDE });
		await assert.rejects(confineToRoots(join(root, '..', 'elsewhere'), [root]), { message: OUTSIDE });
		await assert.rejects(confineToRoots(root, []), { message: OUTSIDE });
		await assert.rejects(confineToRoots(root, undefined), { message: OUTSIDE });
		await assert.rejects(confineToRoots(root, 'not-a-list'), { message: OUTSIDE });
		await assert.rejects(confineToRoots(root, ['', 42, null]), { message: OUTSIDE });
	});

	it('resolves both sides, so a root reached through a symlink still matches its real path', async (t) => {
		const real = await tempDir(t, 'typwriter-confine-real-');
		const link = join(await tempDir(t, 'typwriter-confine-link-'), 'link');
		await symlink(real, link, 'dir');
		assert.equal(await confineToRoots(real, [link]), real);
		assert.equal(await confineToRoots(link, [real]), link);
		assert.equal(await confineToRoots(join(link, 'x'), [real]), join(link, 'x'));
	});

	it('refuses a path that escapes through a symlink inside the root', async (t) => {
		const root = await tempDir(t, 'typwriter-confine-');
		const outside = await tempDir(t, 'typwriter-confine-');
		await symlink(outside, join(root, 'escape'), 'dir');
		await assert.rejects(confineToRoots(join(root, 'escape'), [root]), { message: OUTSIDE });
		await assert.rejects(confineToRoots(join(root, 'escape', 'deep'), [root]), { message: OUTSIDE });
	});

	it('handles a path that does not exist yet (a project folder created a moment ago)', async (t) => {
		const root = await tempDir(t, 'typwriter-confine-');
		const fresh = join(root, 'new', 'project');
		assert.equal(await exists(fresh), false);
		assert.equal(await confineToRoots(fresh, [root]), fresh);
	});

	it('prefers an assertInsideRoots from fsops when one exists, in every shape it might answer', async (t) => {
		t.after(() => setAssertInsideRootsOverride(null));
		const seen = [];
		setAssertInsideRootsOverride(async (path, roots) => {
			seen.push([path, roots]);
			return path;
		});
		assert.equal(await confineToRoots('/x/y', ['/x']), '/x/y');
		assert.deepEqual(seen, [
			['/x/y', ['/x']]
		]);
		// a boolean-style answer
		setAssertInsideRootsOverride(async () => false);
		await assert.rejects(confineToRoots('/x/y', ['/x']), { message: OUTSIDE });
		setAssertInsideRootsOverride(async () => true);
		assert.equal(await confineToRoots('/x/y', ['/x']), '/x/y');
		// its own error, or its own resolved path, wins
		setAssertInsideRootsOverride(async () => {
			throw new Error('theirs');
		});
		await assert.rejects(confineToRoots('/x/y', ['/x']), { message: 'theirs' });
		setAssertInsideRootsOverride(async (path) => path.toUpperCase());
		assert.equal(await confineToRoots('/x/y', ['/x']), '/X/Y');
		// a non-function is ignored
		setAssertInsideRootsOverride('nope');
		assert.equal(await confineToRoots('/x/y', ['/x']), '/x/y');
	});
});

// ---- templates: saved templates on disk --------------------------------------------------------

describe('templates: user templates', () => {
	async function project(t) {
		const root = await tempDir(t, 'typwriter-project-');
		await mkdir(join(root, 'chapters'));
		await writeFile(join(root, 'main.typ'), '#set page(paper: "a4")\n');
		await writeFile(join(root, 'refs.bib'), '@book{a}');
		await writeFile(join(root, 'chapters', 'intro.typ'), '= Intro\n');
		await mkdir(join(root, '.git'));
		await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
		await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
		await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), '');
		await mkdir(join(root, 'build'));
		await writeFile(join(root, 'build', 'out.pdf'), 'pdf');
		return root;
	}

	const request = (root, extra = {}) => ({ root, files: ['main.typ', 'refs.bib', 'chapters/intro.typ'], name: 'My Paper', description: 'desc', lang: 'typst', mainFile: 'main.typ', ...extra });

	it('survey lists the project\u2019s files with sizes, minus the folders nobody wants in a template', async (t) => {
		const root = await project(t);
		await symlink(join(root, 'main.typ'), join(root, 'link.typ')).catch(() => {});
		const got = await surveyProject(root);
		assert.equal(got.truncated, false);
		assert.equal(got.limit, 2000);
		assert.deepEqual(
			got.files.map((f) => f.path).sort(),
			['chapters/intro.typ', 'main.typ', 'refs.bib']
		);
		assert.equal(got.files.find((f) => f.path === 'main.typ').size, Buffer.byteLength('#set page(paper: "a4")\n'));
		assert.equal(got.files.find((f) => f.path === 'build/out.pdf'), undefined);
	});

	it('survey stops at the file limit and says so', async (t) => {
		const root = await project(t);
		const got = await surveyProject(root, 2);
		assert.equal(got.files.length, 2);
		assert.equal(got.truncated, true);
		assert.equal(got.limit, 2);
		assert.deepEqual(await surveyProject(join(root, 'missing')), { files: [], truncated: false, limit: 2000 });
	});

	it('save copies the chosen files into <templates>/<id>/files and writes a manifest without the id', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const before = Date.now();
		const template = await saveUserTemplate(dir, request(root));
		assert.equal(template.id, 'my-paper');
		assert.equal(template.name, 'My Paper');
		assert.equal(template.description, 'desc');
		assert.equal(template.lang, 'typst');
		assert.equal(template.mainFile, 'main.typ');
		assert.ok(template.createdAt >= before && template.createdAt <= Date.now());
		assert.equal('remote' in template, false);
		assert.equal(await readFile(join(dir, 'my-paper', 'files', 'main.typ'), 'utf8'), '#set page(paper: "a4")\n');
		assert.equal(await readFile(join(dir, 'my-paper', 'files', 'chapters', 'intro.typ'), 'utf8'), '= Intro\n');
		assert.equal(await exists(join(dir, 'my-paper', 'files', '.git')), false);
		const stored = JSON.parse(await readFile(join(dir, 'my-paper', 'template.json'), 'utf8'));
		assert.deepEqual(Object.keys(stored).sort(), ['createdAt', 'description', 'lang', 'mainFile', 'name']);
		assert.equal(stored.name, 'My Paper');
		assert.deepEqual((await readdir(dir)).sort(), ['my-paper']);
	});

	it('list returns every readable template by name and skips folders that are not templates', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		await saveUserTemplate(dir, request(root, { name: 'Zeta' }));
		await saveUserTemplate(dir, request(root, { name: 'Alpha', lang: 'latex', mainFile: 'refs.bib' }));
		await mkdir(join(dir, 'not-a-template'));
		await mkdir(join(dir, 'broken'));
		await writeFile(join(dir, 'broken', 'template.json'), '{not json');
		await writeFile(join(dir, 'UPPER'), '');
		assert.deepEqual(
			(await listUserTemplates(dir)).map((x) => x.name),
			['Alpha', 'Zeta']
		);
		assert.deepEqual(await listUserTemplates(join(dir, 'missing')), []);
	});

	it('a clashing name gets the next free number, whatever the case', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		assert.equal((await saveUserTemplate(dir, request(root, { name: 'paper' }))).id, 'paper');
		assert.equal((await saveUserTemplate(dir, request(root, { name: 'Paper!' }))).id, 'paper-2');
		assert.equal((await saveUserTemplate(dir, request(root, { name: 'paper?' }))).id, 'paper-3');
	});

	it('names become safe folder names: ASCII slug, fallback, Windows-reserved prefix, length cap', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const id = (name) => saveUserTemplate(dir, request(root, { name })).then((x) => x.id);
		assert.equal(await id('Café Society — Vol. 2'), 'cafe-society-vol-2');
		assert.equal(await id('论文'), 'template');
		assert.equal(await id('论文二'), 'template-2');
		assert.equal(await id('con'), 'template-con');
		assert.equal(await id('aux'), 'template-aux');
		assert.equal(await id('-lead-ing-'), 'lead-ing');
		assert.equal((await id('x'.repeat(200))).length, 48);
	});

	it('save refuses a request that does not make sense, and leaves nothing behind', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const cases = [
			[request(root, { name: '   ' }), /A template needs a name/],
			[request(root, { lang: 'markdown' }), /Unknown template format/],
			[request(root, { files: ['main.typ', '../escape'], mainFile: 'main.typ' }), /A template file lies outside the folder/],
			[request(root, { files: ['/etc/passwd'] }), /A template file lies outside the folder/],
			[request(root, { files: 'main.typ' }), /A template file lies outside the folder/],
			[request(root, { mainFile: 'other.typ' }), /The main file is not among the files to save/],
			[request(root, { mainFile: '../x' }), /The main file is not among the files to save/],
			[request(root, { replaceId: '../x' }), /Unknown template/],
			[request(root, { replaceId: 'Does Not Exist' }), /Unknown template/],
			[request(root, { remote: '-rf' }), /That Git address cannot be used/],
			[request(root, { remote: 'ext::sh -c x' }), /That Git address cannot be used/],
			[request(root, { remote: 'https://github.com/a/b', mainFile: '../x' }), /The main file lies outside the folder/],
			[undefined, /A template needs a name/]
		];
		for (const [req, re] of cases) await assert.rejects(saveUserTemplate(dir, req), re);
		assert.equal(await exists(dir), false);
	});

	it('save with a remote stores the address (without its sign-in) and copies no files', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const template = await saveUserTemplate(dir, request(root, { remote: ' https://user:token@github.com/a/b.git ', files: [], mainFile: 'paper/main.typ' }));
		assert.equal(template.remote, 'https://github.com/a/b.git');
		assert.equal(await exists(join(dir, template.id, 'files')), false);
		assert.equal(JSON.parse(await readFile(join(dir, template.id, 'template.json'), 'utf8')).remote, 'https://github.com/a/b.git');
		await assert.rejects(saveUserTemplate(dir, request(root, { remote: 'ssh://git@github.com/a/b', mainFile: '../x' })), /The main file lies outside the folder/);
	});

	it('save with replaceId swaps the folder: the new files are in, the old ones are gone', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const first = await saveUserTemplate(dir, request(root));
		const second = await saveUserTemplate(dir, request(root, { name: 'Renamed', description: 'new', replaceId: first.id, files: ['refs.bib'], mainFile: 'refs.bib' }));
		assert.equal(second.id, first.id);
		assert.equal(second.name, 'Renamed');
		assert.equal(await exists(join(dir, first.id, 'files', 'main.typ')), false);
		assert.equal(await exists(join(dir, first.id, 'files', 'refs.bib')), true);
		assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith('.')), []);
		// a replaceId naming a missing template simply creates that template
		const fresh = await saveUserTemplate(dir, request(root, { replaceId: 'brand-new' }));
		assert.equal(fresh.id, 'brand-new');
	});

	it('update renames and re-describes, keeping the name when the new one is blank', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const { id } = await saveUserTemplate(dir, request(root));
		const next = await updateUserTemplate(dir, id, '  New Name  ', '  fresh  ');
		assert.equal(next.name, 'New Name');
		assert.equal(next.description, 'fresh');
		assert.equal(next.mainFile, 'main.typ');
		const kept = await updateUserTemplate(dir, id, '', '');
		assert.equal(kept.name, 'New Name');
		assert.equal(kept.description, '');
		await assert.rejects(updateUserTemplate(dir, '../x', 'a', 'b'), /Unknown template/);
		await assert.rejects(updateUserTemplate(dir, 'missing', 'a', 'b'), /That template no longer exists/);
		assert.equal((await listUserTemplates(dir))[0].name, 'New Name');
	});

	it('delete removes the folder and refuses anything that is not a template id', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const { id } = await saveUserTemplate(dir, request(root));
		await deleteUserTemplate(dir, id);
		assert.equal(await exists(join(dir, id)), false);
		await deleteUserTemplate(dir, id);
		await assert.rejects(deleteUserTemplate(dir, '..'), /Unknown template/);
		assert.equal(await exists(dir), true);
	});

	it('apply copies into the project, keeps the user\u2019s own files, and resolves the main file', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		await saveUserTemplate(dir, request(root));
		const target = await tempDir(t, 'typwriter-target-');
		await writeFile(join(target, 'refs.bib'), '@book{mine}');
		const main = await applyUserTemplate(dir, 'my-paper', target);
		assert.equal(main, join(target, 'main.typ'));
		assert.equal(await readFile(join(target, 'main.typ'), 'utf8'), '#set page(paper: "a4")\n');
		assert.equal(await readFile(join(target, 'refs.bib'), 'utf8'), '@book{mine}');
		assert.equal(await readFile(join(target, 'chapters', 'intro.typ'), 'utf8'), '= Intro\n');
	});

	it('apply refuses unknown ids, missing templates and templates cloned from a remote', async (t) => {
		const root = await project(t);
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		const target = await tempDir(t, 'typwriter-target-');
		await assert.rejects(applyUserTemplate(dir, '../x', target), /Unknown template/);
		await assert.rejects(applyUserTemplate(dir, 'missing', target), /That template no longer exists/);
		const { id } = await saveUserTemplate(dir, request(root, { remote: 'https://github.com/a/b' }));
		await assert.rejects(applyUserTemplate(dir, id, target), /That template is cloned from its Git address/);
	});

	it('staging: stage makes an empty folder, adopt copies it into the project and drops it, discard drops it', async (t) => {
		const base = await tempDir(t, 'typwriter-templates-');
		const dir = join(base, 'templates');
		const staged = await createStagedDir(dir);
		assert.equal(staged, join(dir, '.staging', staged.slice(join(dir, '.staging').length + 1)));
		assert.deepEqual(await readdir(staged), []);
		await mkdir(join(staged, 'lib'));
		await writeFile(join(staged, 'main.typ'), 'main');
		await writeFile(join(staged, 'lib', 'a.typ'), 'a');
		const root = await tempDir(t, 'typwriter-target-');
		await writeFile(join(root, 'main.typ'), 'keep');
		await adoptStagedDir(dir, staged, root);
		assert.equal(await readFile(join(root, 'main.typ'), 'utf8'), 'keep');
		assert.equal(await readFile(join(root, 'lib', 'a.typ'), 'utf8'), 'a');
		assert.equal(await exists(staged), false);
		const other = await createStagedDir(dir);
		await discardStagedDir(dir, other);
		assert.equal(await exists(other), false);
		await assert.rejects(adoptStagedDir(dir, join(base, 'elsewhere'), root), /Unknown staging folder/);
		await assert.rejects(discardStagedDir(dir, dir), /Unknown staging folder/);
		assert.equal(await exists(dir), true);
	});

	it('list sweeps work folders a crash left behind, but only once they are old', async (t) => {
		const dir = join(await tempDir(t, 'typwriter-templates-'), 'templates');
		await mkdir(join(dir, '.staging', 'old'), { recursive: true });
		await mkdir(join(dir, '.staging', 'fresh'));
		await mkdir(join(dir, '.saving-old'));
		await mkdir(join(dir, '.saving-fresh'));
		await mkdir(join(dir, 'keep-me'));
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		for (const p of ['.staging/old', '.saving-old']) await utimes(join(dir, p), old, old);
		assert.deepEqual(await listUserTemplates(dir), []);
		assert.equal(await exists(join(dir, '.staging', 'old')), false);
		assert.equal(await exists(join(dir, '.saving-old')), false);
		assert.equal(await exists(join(dir, '.staging', 'fresh')), true);
		assert.equal(await exists(join(dir, '.saving-fresh')), true);
		assert.equal(await exists(join(dir, 'keep-me')), true);
	});
});

// ---- templates: Typst Universe -----------------------------------------------------------------

describe('templates: Typst Universe', () => {
	after(() => clearTemplateIndexCache());

	const index = [
		{ name: 'alpha', version: '1.0.0', description: 'first', template: { entrypoint: 'a.typ', thumbnail: 'a.png' }, authors: ['Ann <a@x>'], keywords: ['k'], categories: ['c'], compiler: '0.12.0' },
		{ name: 'beta', version: '2.0.0', description: 'second', template: { entrypoint: 'b.typ' }, authors: ['Bob'], keywords: [], categories: [], compiler: '0.13.0' }
	];

	it('fetchTemplateIndex downloads once, then serves the cached list', async (t) => {
		clearTemplateIndexCache();
		const srv = await mockServer(t, (req, res) => {
			assert.equal(req.headers['user-agent'], UA);
			json(res, 200, index);
		});
		const opts = { endpoints: { index: `${srv.url}/preview/index.json` }, userAgent: UA };
		const first = await fetchTemplateIndex(opts);
		assert.equal(first.ok, true);
		assert.deepEqual(
			first.templates.map((x) => x.name),
			['alpha', 'beta']
		);
		assert.equal(first.templates[0].authors[0], 'Ann');
		assert.equal(first.templates[0].thumbnail, true);
		const second = await fetchTemplateIndex({ ...opts, typst: '0.12.0' });
		assert.deepEqual(
			second.templates.map((x) => x.name),
			['alpha']
		);
		assert.equal(srv.requests.length, 1);
		const expired = await fetchTemplateIndex({ ...opts, maxAgeMs: 0 });
		assert.equal(expired.ok, true);
		assert.equal(srv.requests.length, 2);
		clearTemplateIndexCache();
		await fetchTemplateIndex(opts);
		assert.equal(srv.requests.length, 3);
	});

	it('fetchTemplateIndex reports offline, HTTP failures, bad JSON and an index with no templates', async (t) => {
		clearTemplateIndexCache();
		const refused = await refusedUrl(t);
		const offline = await fetchTemplateIndex({ endpoints: { index: `${refused.url}/index.json` } });
		assert.equal(offline.ok, false);
		assert.equal(offline.reason, 'offline');
		const srv = await mockServer(t, doiRoutes({ '/index.json': (req, res) => json(res, 500, {}) }));
		assert.deepEqual(await fetchTemplateIndex({ endpoints: { index: `${srv.url}/index.json` } }), { ok: false, reason: 'failed', error: 'HTTP 500' });
		const notJson = await mockServer(t, (req, res) => res.end('nope'));
		const bad = await fetchTemplateIndex({ endpoints: { index: `${notJson.url}/index.json` } });
		assert.equal(bad.ok, false);
		assert.equal(bad.reason, 'failed');
		for (const empty of [[], { nope: true }, [{ name: 'x' }]]) {
			const srvEmpty = await mockServer(t, (req, res) => json(res, 200, empty));
			assert.deepEqual(await fetchTemplateIndex({ endpoints: { index: `${srvEmpty.url}/index.json` } }), { ok: false, reason: 'failed', error: 'The index lists no templates.' });
		}
	});

	it('fetchThumbnail returns the image bytes as base64 with its content type', async (t) => {
		const bytes = Uint8Array.from([137, 80, 78, 71, 0, 255, 10]);
		const srv = await mockServer(t, (req, res) => {
			assert.equal(req.url, '/thumbs/alpha-1.0.0-small.webp');
			res.writeHead(200, { 'content-type': 'image/webp' });
			res.end(Buffer.from(bytes));
		});
		const got = await fetchThumbnail('alpha', '1.0.0', { endpoints: { thumbnails: `${srv.url}/thumbs` }, userAgent: UA });
		assert.deepEqual(got, { ok: true, bytes: { base64: Buffer.from(bytes).toString('base64') }, type: 'image/webp' });
		assert.deepEqual(Buffer.from(got.bytes.base64, 'base64'), Buffer.from(bytes));
	});

	it('fetchThumbnail: anything that is not an image, or a bad name, is { ok: false }', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-type': 'text/html' });
			res.end('<html>');
		});
		const opts = { endpoints: { thumbnails: `${srv.url}/thumbs` } };
		assert.deepEqual(await fetchThumbnail('alpha', '1.0.0', opts), { ok: false });
		const missing = await mockServer(t, (req, res) => json(res, 404, {}));
		assert.deepEqual(await fetchThumbnail('alpha', '9.9.9', { endpoints: { thumbnails: `${missing.url}/thumbs` } }), { ok: false });
		const refused = await refusedUrl(t);
		assert.deepEqual(await fetchThumbnail('alpha', '1.0.0', { endpoints: { thumbnails: refused.url } }), { ok: false });
		assert.equal(srv.requests.length, 1);
		for (const [name, version] of [['ALPHA', '1.0.0'], ['../etc', '1.0.0'], ['alpha', '1.0'], ['alpha', '1.0.0/../../x'], [42, '1.0.0'], ['alpha', undefined]]) {
			assert.deepEqual(await fetchThumbnail(name, version, opts), { ok: false });
		}
		assert.equal(srv.requests.length, 1);
	});

	it('unpack downloads the package, copies its template folder into the staged dir, and names the entry', async (t) => {
		const tarball = await universeTarball(t);
		const srv = await mockServer(t, (req, res) => {
			assert.equal(req.url, '/preview/demo-0.1.0.tar.gz');
			assert.equal(req.headers['user-agent'], UA);
			res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(tarball.length) });
			res.end(tarball);
		});
		const dest = await tempDir(t, 'typwriter-staged-');
		const got = await unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: `${srv.url}/preview` }, userAgent: UA });
		assert.deepEqual(got, { entryPath: 'main.typ' });
		assert.equal(await readFile(join(dest, 'main.typ'), 'utf8'), 'x');
		assert.equal(await readFile(join(dest, 'lib.typ'), 'utf8'), 'y');
		assert.equal(await readFile(join(dest, 'assets', 'logo.png'), 'utf8'), 'z');
		assert.equal(await exists(join(dest, 'typst.toml')), false);
		assert.equal(srv.requests.length, 1);
	});

	it('unpack normalises the entry path and handles a template that lives in the package root', async (t) => {
		const tarball = await universeTarball(t, { path: '.', entrypoint: './template/main.typ' });
		const srv = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-type': 'application/gzip' });
			res.end(tarball);
		});
		const dest = await tempDir(t, 'typwriter-staged-');
		const got = await unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: `${srv.url}/preview` } });
		assert.deepEqual(got, { entryPath: 'template/main.typ' });
		assert.equal(await readFile(join(dest, 'template', 'main.typ'), 'utf8'), 'x');
		// the template is the package root, so typst.toml comes along with it
		assert.match(await readFile(join(dest, 'typst.toml'), 'utf8'), /^\[package\]/);
	});

	it('unpack refuses a bad name without downloading', async (t) => {
		const srv = await mockServer(t, (req, res) => res.end());
		await assert.rejects(unpackUniverseTemplate('../x', '0.1.0', '/tmp/x', { endpoints: { packages: srv.url } }), /Unknown template/);
		await assert.rejects(unpackUniverseTemplate('demo', '1.0', '/tmp/x', { endpoints: { packages: srv.url } }), /Unknown template/);
		await assert.rejects(unpackUniverseTemplate(42, '0.1.0', '/tmp/x', { endpoints: { packages: srv.url } }), /Unknown template/);
		assert.equal(srv.requests.length, 0);
	});

	it('unpack reports download failures in so many words', async (t) => {
		const dest = await tempDir(t, 'typwriter-staged-');
		const missing = await mockServer(t, (req, res) => json(res, 404, {}));
		await assert.rejects(unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: missing.url } }), /failed to download package \(HTTP 404\)/);
		const refused = await refusedUrl(t);
		await assert.rejects(unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: refused.url } }), /failed to download package \(/);
		const huge = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-length': String(65 * 1024 * 1024) });
			res.end();
		});
		await assert.rejects(unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: huge.url } }), /too large/);
		assert.deepEqual(await readdir(dest), []);
	});

	it('unpack refuses packages that are not usable templates and leaves the staged dir empty', async (t) => {
		const cases = [
			[{ template: false }, /demo is not a template/],
			[{ entrypoint: 'missing.typ' }, /names a template entry file it does not ship/],
			[{ path: '../../' }, /names a template entry file it does not ship/],
			[{ path: '..', entrypoint: 'typst.toml' }, /names a template entry file it does not ship/],
			[{ entrypoint: '../typst.toml' }, /names a template entry file it does not ship/]
		];
		for (const [variant, re] of cases) {
			const tarball = await universeTarball(t, variant);
			const srv = await mockServer(t, (req, res) => {
				res.writeHead(200, { 'content-type': 'application/gzip' });
				res.end(tarball);
			});
			const dest = await tempDir(t, 'typwriter-staged-');
			await assert.rejects(unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: srv.url } }), re);
			assert.deepEqual(await readdir(dest), []);
		}
	});

	it('unpack refuses a corrupt archive', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-type': 'application/gzip' });
			res.end('this is not a tarball');
		});
		const dest = await tempDir(t, 'typwriter-staged-');
		await assert.rejects(unpackUniverseTemplate('demo', '0.1.0', dest, { endpoints: { packages: srv.url } }));
		assert.deepEqual(await readdir(dest), []);
	});
});

// ---- RPC handlers + shim -------------------------------------------------------------------------

describe('academic RPC handlers', () => {
	it('createAcademicHandlers returns exactly the academic channels', () => {
		const handlers = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [] });
		assert.deepEqual(Object.keys(handlers).sort(), [...ACADEMIC_CHANNELS].sort());
		for (const [name, h] of Object.entries(handlers)) assert.equal(typeof h, 'function', name);
	});

	it('ACADEMIC_SHIM_METHODS covers every channel once with the editor\u2019s bridge methods', () => {
		assert.deepEqual(
			ACADEMIC_SHIM_METHODS.map((m) => m.channel).sort(),
			[...ACADEMIC_CHANNELS].sort()
		);
		const bridges = {};
		for (const m of ACADEMIC_SHIM_METHODS) (bridges[m.bridge] ??= []).push(m.method);
		assert.deepEqual(Object.keys(bridges).sort(), ['texpileDoi', 'texpileTemplates', 'texpileZotero']);
		assert.deepEqual(bridges.texpileZotero, ['probe', 'search', 'exportBib']);
		assert.deepEqual(bridges.texpileDoi, ['lookup', 'search', 'isbn', 'pmid']);
		assert.deepEqual(bridges.texpileTemplates, ['list', 'survey', 'save', 'update', 'remove', 'apply', 'stage', 'adopt', 'discard', 'universeIndex', 'universeThumbnail', 'universeUnpack']);
	});

	it('buildAcademicBridges forwards each bridge method to its channel with the positional args', async () => {
		const calls = [];
		const invoke = async (channel, ...args) => {
			calls.push([channel, ...args]);
			return `r:${channel}`;
		};
		const b = buildAcademicBridges(invoke);
		assert.equal(await b.texpileZotero.probe(), 'r:zotero:probe');
		await b.texpileZotero.search('q');
		await b.texpileZotero.exportBib(['k'], 'Better BibTeX');
		await b.texpileDoi.lookup('10.1/x');
		await b.texpileDoi.search('title');
		await b.texpileDoi.isbn('9780123456789');
		await b.texpileDoi.pmid('123');
		await b.texpileTemplates.list();
		await b.texpileTemplates.survey('/root');
		await b.texpileTemplates.save({ root: '/root', name: 'n' });
		await b.texpileTemplates.update('id', 'name', 'desc');
		await b.texpileTemplates.remove('id');
		await b.texpileTemplates.apply('id', '/root');
		await b.texpileTemplates.stage();
		await b.texpileTemplates.adopt('/staging/x', '/root');
		await b.texpileTemplates.discard('/staging/x');
		await b.texpileTemplates.universeIndex();
		await b.texpileTemplates.universeUnpack('demo', '0.1.0', '/staging/x');
		assert.deepEqual(calls, [
			['zotero:probe'],
			['zotero:search', 'q'],
			['zotero:export', ['k'], 'Better BibTeX'],
			['doi:lookup', '10.1/x'],
			['doi:search', 'title'],
			['doi:isbn', '9780123456789'],
			['doi:pmid', '123'],
			['templates:list'],
			['templates:survey', '/root'],
			['templates:save', { root: '/root', name: 'n' }],
			['templates:update', 'id', 'name', 'desc'],
			['templates:delete', 'id'],
			['templates:apply', 'id', '/root'],
			['templates:stage'],
			['templates:adopt', '/staging/x', '/root'],
			['templates:discard', '/staging/x'],
			['templates:universeIndex'],
			['templates:universeUnpack', 'demo', '0.1.0', '/staging/x']
		]);
	});

	it('the thumbnail bridge method turns the host\u2019s base64 back into a Uint8Array', async () => {
		const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
		const b64 = Buffer.from(bytes).toString('base64');
		const good = buildAcademicBridges(async () => ({ ok: true, bytes: { base64: b64 }, type: 'image/webp' }));
		const got = await good.texpileTemplates.universeThumbnail('demo', '0.1.0');
		assert.equal(got.ok, true);
		assert.equal(got.type, 'image/webp');
		assert.ok(got.bytes instanceof Uint8Array);
		assert.deepEqual([...got.bytes], [...bytes]);
		const bad = buildAcademicBridges(async () => ({ ok: false }));
		assert.deepEqual(await bad.texpileTemplates.universeThumbnail('demo', '0.1.0'), { ok: false });
		const weird = buildAcademicBridges(async () => ({ ok: true, bytes: {} }));
		assert.deepEqual(await weird.texpileTemplates.universeThumbnail('demo', '0.1.0'), { ok: false });
		assert.deepEqual([...base64ToBytes('AAECAwQ=')], [0, 1, 2, 3, 4]);
		assert.deepEqual([...base64ToBytes('AAECAw==')], [0, 1, 2, 3]);
		assert.deepEqual([...base64ToBytes('')], []);
	});

	it('a thrown host error propagates through the bridge as the same Error', async () => {
		const b = buildAcademicBridges(async () => {
			throw new Error('A template needs a name.');
		});
		await assert.rejects(b.texpileTemplates.save({}), /A template needs a name\./);
	});

	it('zotero handlers accept positional or object args and go to the configured loopback base', async (t) => {
		const srv = await mockServer(t, (req, res) => {
			if (req.url.endsWith('/cayw?probe=1')) return res.end('ready');
			const { method, params } = JSON.parse(req.body);
			if (method === 'item.search') return json(res, 200, { result: [{ citekey: 'k', title: 'T', author: [{ family: 'F' }], issued: { 'date-parts': [[2001]] } }] });
			if (method === 'item.export') return json(res, 200, { result: '@book{k}' });
			json(res, 200, { error: { message: 'nope' } });
		});
		const h = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints: { zotero: `${srv.url}/better-bibtex/` } });
		assert.deepEqual(await h['zotero:probe'](), { ok: true, running: true, bbt: true });
		assert.deepEqual(await h['zotero:search']('  q  '), { ok: true, items: [{ citekey: 'k', title: 'T', author: 'F', year: '2001' }] });
		assert.deepEqual(JSON.parse(srv.requests.at(-1).body).params, ['q']);
		assert.deepEqual(await h['zotero:search']({ query: 'q' }), { ok: true, items: [{ citekey: 'k', title: 'T', author: 'F', year: '2001' }] });
		assert.deepEqual(await h['zotero:export'](['k'], 'Better BibTeX'), { ok: true, bib: '@book{k}' });
		assert.deepEqual(await h['zotero:export']({ keys: ['k'], translator: 'Better BibTeX' }), { ok: true, bib: '@book{k}' });
		assert.deepEqual(await h['zotero:export'](42, 42), { ok: false, error: 'nothing to export' });
		const refused = await refusedUrl(t);
		const dead = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints: { zotero: `${refused.url}/better-bibtex` } });
		assert.deepEqual(await dead['zotero:probe'](), { ok: true, running: false, bbt: false });
		assert.equal((await dead['zotero:search']('q')).ok, false);
		const remote = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints: { zotero: 'https://zotero.example/better-bibtex' } });
		assert.deepEqual(await remote['zotero:search']('q'), { ok: false, error: 'refusing a non-loopback Zotero address' });
	});

	it('doi handlers accept positional or object args, trim, and send the plugin\u2019s User-Agent', async (t) => {
		const srv = await mockServer(t, doiRoutes({ '/isbn/9780123456789.json': (req, res) => json(res, 200, { title: 'B', publish_date: '2001' }) }));
		const endpoints = { doiResolver: srv.url, crossref: `${srv.url}/crossref`, datacite: `${srv.url}/datacite`, openLibrary: srv.url, pubmed: `${srv.url}/eutils` };
		const h = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints, version: '9.9.9' });
		assert.deepEqual(await h['doi:lookup'](' 10.1000/known '), { ok: true, bibtex: '@article{known_2020,\n  title = {Known},\n}' });
		assert.deepEqual(await h['doi:lookup']({ doi: '10.1000/known' }), { ok: true, bibtex: '@article{known_2020,\n  title = {Known},\n}' });
		assert.deepEqual(await h['doi:search']({ query: 'nothing much' }), { ok: true, hits: [] });
		assert.equal((await h['doi:isbn']({ isbn: '9780123456789' })).bibtex, '@book{isbn,\n  title = {B},\n  year = {2001},\n  isbn = {9780123456789},\n}');
		assert.deepEqual(await h['doi:pmid']({ pmid: 'nope' }), { ok: false, reason: 'not-found' });
		assert.ok(srv.requests.every((r) => r.headers['user-agent'] === 'Typwriter/9.9.9'));
	});

	it('template handlers store under <dataDir>/templates and confine root to allowedRoots (array or function)', async (t) => {
		const dataDir = await tempDir(t, 'typwriter-data-');
		const root = await tempDir(t, 'typwriter-project-');
		const outside = await tempDir(t, 'typwriter-outside-');
		await writeFile(join(root, 'main.typ'), 'main');
		await writeFile(join(outside, 'secret.typ'), 'secret');
		const lines = [];
		const h = createAcademicHandlers({ dataDir, allowedRoots: [root], logger: { write: (l) => lines.push(l) } });

		assert.equal((await h['templates:list']()).length, 0);
		const survey = await h['templates:survey'](root);
		assert.deepEqual(survey.files.map((f) => f.path), ['main.typ']);
		const saved = await h['templates:save']({ root, files: ['main.typ'], name: 'Mine', description: '', lang: 'typst', mainFile: 'main.typ' });
		assert.equal(saved.id, 'mine');
		assert.equal(await exists(join(dataDir, 'templates', 'mine', 'template.json')), true);
		assert.deepEqual((await h['templates:list']()).map((x) => x.name), ['Mine']);
		const renamed = await h['templates:update'](saved.id, 'Yours', '');
		assert.equal(renamed.name, 'Yours');
		assert.equal((await h['templates:update']({ id: saved.id, name: 'Theirs', description: 'd' })).name, 'Theirs');
		// the template lands in a folder of the open workspace
		const target = join(root, 'project');
		await mkdir(target);
		assert.equal(await h['templates:apply'](saved.id, target), join(target, 'main.typ'));
		assert.equal(await readFile(join(target, 'main.typ'), 'utf8'), 'main');
		await rm(target, { recursive: true, force: true });
		assert.equal(await h['templates:apply']({ id: saved.id, root: target }), join(target, 'main.typ'));
		assert.equal(await exists(join(target, 'main.typ')), true);
		await rm(target, { recursive: true, force: true });

		// the fence
		for (const fn of [
			() => h['templates:survey'](outside),
			() => h['templates:survey']({ root: outside }),
			() => h['templates:save']({ root: outside, files: ['secret.typ'], name: 'S', lang: 'typst', mainFile: 'secret.typ' }),
			() => h['templates:apply'](saved.id, outside),
			() => h['templates:adopt'](join(dataDir, 'templates', '.staging', 'x'), outside)
		]) {
			await assert.rejects(fn(), { message: OUTSIDE });
		}
		assert.equal(await exists(join(dataDir, 'templates', 's')), false);
		assert.deepEqual((await listUserTemplates(join(dataDir, 'templates'))).map((x) => x.name), ['Theirs']);
		assert.equal(await exists(join(outside, 'main.typ')), false);
		assert.ok(lines.some((l) => l.includes('[templates] refused root') && l.includes(OUTSIDE)), lines.join('\n'));

		for (const empty of ['', undefined, '   ', 42]) {
			await assert.rejects(h['templates:survey'](empty), /Missing folder/);
			await assert.rejects(h['templates:apply'](saved.id, empty), /Missing folder/);
		}
		await assert.rejects(h['templates:save']({ files: [], name: 'n' }), /Missing folder/);

		const fn = createAcademicHandlers({ dataDir, allowedRoots: () => [root] });
		assert.deepEqual((await fn['templates:survey'](root)).files.map((f) => f.path), ['main.typ']);
		await assert.rejects(fn['templates:survey'](outside), { message: OUTSIDE });
		const nothing = createAcademicHandlers({ dataDir, allowedRoots: () => [] });
		await assert.rejects(nothing['templates:survey'](root), { message: OUTSIDE });
		const noArg = createAcademicHandlers({ dataDir });
		await assert.rejects(noArg['templates:survey'](root), { message: OUTSIDE });
	});

	it('the fence follows symlinks: an escape inside the root is refused, a symlinked root still works', async (t) => {
		const dataDir = await tempDir(t, 'typwriter-data-');
		const root = await tempDir(t, 'typwriter-project-');
		const outside = await tempDir(t, 'typwriter-outside-');
		await writeFile(join(root, 'main.typ'), 'main');
		await symlink(outside, join(root, 'escape'), 'dir');
		const viaLink = join(await tempDir(t, 'typwriter-link-'), 'link');
		await symlink(root, viaLink, 'dir');
		const h = createAcademicHandlers({ dataDir, allowedRoots: [root] });
		await assert.rejects(h['templates:survey'](join(root, 'escape')), { message: OUTSIDE });
		assert.deepEqual((await h['templates:survey'](viaLink)).files.map((f) => f.path), ['main.typ']);
		assert.deepEqual((await h['templates:survey'](join(viaLink, 'not', 'yet'))).files, []);
	});

	it('allowedRoots may resolve asynchronously, which is how rpc.js hands over the Git fence', async (t) => {
		const dataDir = await tempDir(t, 'typwriter-data-');
		const root = await tempDir(t, 'typwriter-project-');
		const outside = await tempDir(t, 'typwriter-outside-');
		await writeFile(join(root, 'main.typ'), 'main');
		let allowed = [root];
		const h = createAcademicHandlers({ dataDir, allowedRoots: async () => allowed });
		assert.deepEqual((await h['templates:survey'](root)).files.map((f) => f.path), ['main.typ']);
		// 每次调用现取：围栏跟着换，不用重建处理器
		allowed = [];
		await assert.rejects(h['templates:survey'](root), { message: OUTSIDE });
		allowed = [outside];
		await assert.rejects(h['templates:survey'](root), { message: OUTSIDE });
		assert.deepEqual((await h['templates:survey'](outside)).files, []);
	});

	it('staging handlers only accept our own staging folders', async (t) => {
		const dataDir = await tempDir(t, 'typwriter-data-');
		const elsewhere = await tempDir(t, 'typwriter-elsewhere-');
		const h = createAcademicHandlers({ dataDir, allowedRoots: [] });
		const staged = await h['templates:stage']();
		assert.equal(staged, join(dataDir, 'templates', '.staging', staged.slice(join(dataDir, 'templates', '.staging').length + 1)));
		assert.equal(await exists(staged), true);
		assert.equal(await h['templates:discard'](staged), null);
		assert.equal(await exists(staged), false);
		await assert.rejects(h['templates:discard'](elsewhere), /Unknown staging folder/);
		await assert.rejects(h['templates:discard']({ dir: elsewhere }), /Unknown staging folder/);
		await assert.rejects(h['templates:adopt'](elsewhere, elsewhere), /Unknown staging folder/);
		await assert.rejects(h['templates:universeUnpack']('demo', '0.1.0', elsewhere), /Unknown staging folder/);
		assert.equal(await exists(elsewhere), true);
	});

	it('universe handlers go through the configured endpoints; the index filters by the tinymist Typst version', async (t) => {
		clearTemplateIndexCache();
		after(() => clearTemplateIndexCache());
		const srv = await mockServer(t, (req, res) => {
			if (req.url.startsWith('/index.json')) return json(res, 200, [{ name: 'a', version: '1.0.0', template: { entrypoint: 'a.typ' }, compiler: '0.13.0' }]);
			if (req.url.startsWith('/thumbs/a-1.0.0-small.webp')) {
				res.writeHead(200, { 'content-type': 'image/webp' });
				return res.end(Buffer.from([1, 2, 3]));
			}
			json(res, 404, {});
		});
		const endpoints = { index: `${srv.url}/index.json`, thumbnails: `${srv.url}/thumbs` };
		const plain = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints, version: '1' });
		assert.equal((await plain['templates:universeIndex']()).templates.length, 1);
		const old = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints, getTypstVersion: async () => '0.12.0' });
		assert.deepEqual(await old['templates:universeIndex'](), { ok: true, templates: [] });
		const broken = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints, getTypstVersion: async () => { throw new Error('no tinymist'); } });
		assert.equal((await broken['templates:universeIndex']()).templates.length, 1);
		const none = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], endpoints, getTypstVersion: async () => undefined });
		assert.equal((await none['templates:universeIndex']()).templates.length, 1);
		assert.ok(srv.requests.every((r) => r.headers['user-agent'] === 'Typwriter/1'));
		assert.deepEqual(await plain['templates:universeThumbnail']('a', '1.0.0'), { ok: true, bytes: { base64: Buffer.from([1, 2, 3]).toString('base64') }, type: 'image/webp' });
		assert.deepEqual(await plain['templates:universeThumbnail']({ name: 'a', version: '1.0.0' }), { ok: true, bytes: { base64: Buffer.from([1, 2, 3]).toString('base64') }, type: 'image/webp' });
		assert.deepEqual(await plain['templates:universeThumbnail']('BAD', '1.0.0'), { ok: false });
	});

	it('universeUnpack through the handler lands in the staged folder and adopt moves it into a confined project', async (t) => {
		const tarball = await universeTarball(t);
		const srv = await mockServer(t, (req, res) => {
			res.writeHead(200, { 'content-type': 'application/gzip' });
			res.end(tarball);
		});
		const dataDir = await tempDir(t, 'typwriter-data-');
		const root = await tempDir(t, 'typwriter-project-');
		const outside = await tempDir(t, 'typwriter-outside-');
		const h = createAcademicHandlers({ dataDir, allowedRoots: () => [root], endpoints: { packages: `${srv.url}/preview` } });
		const staged = await h['templates:stage']();
		assert.deepEqual(await h['templates:universeUnpack']('demo', '0.1.0', staged), { entryPath: 'main.typ' });
		assert.deepEqual(await h['templates:universeUnpack']({ name: 'demo', version: '0.1.0', dir: staged }), { entryPath: 'main.typ' });
		assert.equal(await readFile(join(staged, 'main.typ'), 'utf8'), 'x');
		await assert.rejects(h['templates:adopt'](staged, outside), { message: OUTSIDE });
		assert.equal(await exists(join(staged, 'main.typ')), true);
		assert.equal(await exists(join(outside, 'main.typ')), false);
		assert.equal(await h['templates:adopt'](staged, root), null);
		assert.equal(await readFile(join(root, 'main.typ'), 'utf8'), 'x');
		assert.equal(await exists(staged), false);
		await assert.rejects(h['templates:universeUnpack']('demo', '0.1.0', outside), /Unknown staging folder/);
		await assert.rejects(h['templates:universeUnpack']('../demo', '0.1.0', staged), /Unknown template/);
	});

	it('handlers never throw for the online channels and log nothing on plain failures', async (t) => {
		const lines = [];
		const refused = await refusedUrl(t);
		const endpoints = { zotero: `${refused.url}/bb`, doiResolver: refused.url, crossref: refused.url, datacite: refused.url, openLibrary: refused.url, pubmed: refused.url, index: `${refused.url}/i`, thumbnails: refused.url, packages: refused.url };
		const h = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], logger: { write: (l) => lines.push(l) }, endpoints });
		assert.deepEqual(await h['zotero:probe'](), { ok: true, running: false, bbt: false });
		assert.equal((await h['zotero:search']('q')).ok, false);
		assert.equal((await h['zotero:export'](['k'], 't')).ok, false);
		// well-shaped ids, so the failure is the network's and not the input's
		for (const [fn, arg, reason] of [
			['doi:lookup', '10.1000/x', 'offline'],
			['doi:search', 'something', 'offline'],
			['doi:isbn', '9780123456789', 'offline'],
			['doi:pmid', '12345', 'offline']
		]) {
			const got = await h[fn](arg);
			assert.equal(got.ok, false, fn);
			assert.equal(got.reason, reason, fn);
			assert.equal(typeof got.error, 'string', fn);
		}
		const idx = await h['templates:universeIndex']();
		assert.equal(idx.ok, false);
		assert.equal(idx.reason, 'offline');
		assert.deepEqual(await h['templates:universeThumbnail']('a', '1.0.0'), { ok: false });
		await assert.rejects(h['templates:universeUnpack']('demo', '0.1.0', join('/tmp/x', 'templates', '.staging', 'abc')), /failed to download package \(/);
		assert.deepEqual(lines, []);
	});

	it('a logger that throws does not break a handler', async () => {
		const h = createAcademicHandlers({ dataDir: '/tmp/x', allowedRoots: [], logger: { write() { throw new Error('disk full'); } } });
		await assert.rejects(h['templates:survey']('/tmp'), { message: OUTSIDE });
	});
});

// ---- the real wiring: rpc.js's createDispatch + src/browser/shim.js ------------------------------

describe('academic channels through createDispatch', () => {
	it('exposes every academic channel ahead of SILENT, keeps templates under the store root, and fences root like Git', async (t) => {
		const dataDir = await tempDir(t, 'typwriter-data-');
		const root = await tempDir(t, 'typwriter-project-');
		const outside = await tempDir(t, 'typwriter-outside-');
		await writeFile(join(root, 'main.typ'), 'main');
		const store = {
			root: dataDir,
			state: null,
			async getActiveRoot() {
				return root;
			},
			async getSettings() {
				return {};
			}
		};
		const dispatch = createDispatch({ store });
		t.after(() => dispatch.dispose());
		const call = (fn, ...args) => dispatch.call(fn, args);

		for (const channel of ACADEMIC_CHANNELS) {
			assert.equal(typeof dispatch.handlers[channel], 'function', channel);
			assert.equal(dispatch.SILENT.has(channel), false, channel);
		}
		// stage() 落在 <store.root>/templates/.staging 下：模板的数据目录就是 store 的
		const staged = await call('templates:stage');
		assert.equal(staged.startsWith(join(dataDir, 'templates', '.staging') + '/'), true, staged);

		// 真处理器在答话，不是 SILENT 的 null
		assert.deepEqual(await call('templates:list'), []);
		const saved = await call('templates:save', { root, files: ['main.typ'], name: 'Mine', description: '', lang: 'typst', mainFile: 'main.typ' });
		assert.equal(saved.id, 'mine');
		assert.equal(await exists(join(dataDir, 'templates', 'mine', 'template.json')), true);
		assert.deepEqual((await call('templates:list')).map((x) => x.name), ['Mine']);
		// 围栏就是 Git 那份允许根（异步取）：当前打开的目录在内，其它都在外
		assert.deepEqual((await call('templates:survey', root)).files.map((f) => f.path), ['main.typ']);
		await assert.rejects(call('templates:survey', outside), { message: OUTSIDE });
		await assert.rejects(call('templates:save', { root: outside, files: ['secret.typ'], name: 'S', lang: 'typst', mainFile: 'secret.typ' }), { message: OUTSIDE });
		assert.equal(await exists(join(dataDir, 'templates', 's')), false);
	});

	it('without a store the templates live under $DSH_HOME/typwriter and nothing is in the fence', async (t) => {
		const home = await tempDir(t, 'typwriter-home-');
		const prev = process.env.DSH_HOME;
		process.env.DSH_HOME = home;
		t.after(() => {
			if (prev === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prev;
		});
		const dispatch = createDispatch({});
		t.after(() => dispatch.dispose());
		const staged = await dispatch.call('templates:stage', []);
		assert.equal(staged.startsWith(join(home, 'typwriter', 'templates', '.staging') + '/'), true, staged);
		await assert.rejects(dispatch.call('templates:survey', [home]), { message: OUTSIDE });
	});
});

describe('browser shim bridges (src/browser/shim.js)', () => {
	/** something made in another realm as a plain object: strict deepEqual compares prototypes */
	const plain = (value) => JSON.parse(JSON.stringify(value));

	/** shim.js loaded the way the host serves it: a classic script in a bare browser. fetch is recorded;
	 *  `reply` decides every /typwriter/api/rpc answer ({ ok, value } / { ok, error }). */
	async function loadShim() {
		const calls = [];
		let reply = () => ({ ok: true, value: null });
		const window = { addEventListener() {} };
		const sandbox = {
			window,
			document: {
				body: null,
				documentElement: { lang: 'en' },
				getElementById: () => null,
				addEventListener() {},
				createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {} }),
				createTextNode: (text) => String(text)
			},
			console: { log() {}, error() {}, warn() {} },
			location: { origin: 'http://127.0.0.1:1' },
			fetch: (url, init) => {
				calls.push({ url, init });
				return Promise.resolve({ json: () => reply(url, init) });
			},
			AbortController,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			atob,
			URL,
			Uint8Array,
			Error
		};
		runInNewContext(await readFile(new URL('../src/browser/shim.js', import.meta.url), 'utf8'), sandbox, { filename: 'shim.js' });
		return {
			window,
			calls,
			replyWith: (fn) => (reply = fn),
			/** the one RPC the last bridge call made */
			lastRpc: () => {
				assert.equal(calls.length, 1, 'exactly one request');
				assert.equal(calls[0].url, '/typwriter/api/rpc');
				return JSON.parse(calls[0].init.body);
			}
		};
	}

	const bridgesOf = (window) => ({ texpileZotero: window.texpileZotero, texpileDoi: window.texpileDoi, texpileTemplates: window.texpileTemplates });

	it('window.texpileZotero / texpileDoi / texpileTemplates carry exactly the editor\u2019s bridge methods', async () => {
		const shim = await loadShim();
		const bridges = bridgesOf(shim.window);
		for (const [name, bridge] of Object.entries(bridges)) {
			assert.equal(typeof bridge, 'object', `${name} is still a placeholder`);
			const expected = ACADEMIC_SHIM_METHODS.filter((m) => m.bridge === name).map((m) => m.method).sort();
			assert.deepEqual(Object.keys(bridge).sort(), expected, name);
			for (const method of expected) assert.equal(typeof bridge[method], 'function', `${name}.${method}`);
		}
	});

	it('every bridge method reaches its channel through /typwriter/api/rpc with the positional args', async () => {
		const shim = await loadShim();
		const bridges = bridgesOf(shim.window);
		const values = { query: 'q', keys: ['k'], translator: 'Better BibTeX', doi: '10.1/x', isbn: '9780123456789', pmid: '123', req: { root: '/r', name: 'n' }, id: 'id', name: 'demo', description: 'd', root: '/r', dir: '/staging/x', version: '0.1.0' };
		for (const m of ACADEMIC_SHIM_METHODS) {
			shim.calls.length = 0;
			await bridges[m.bridge][m.method](...m.args.map((a) => values[a]));
			const body = shim.lastRpc();
			assert.equal(body.fn, m.channel, m.method);
			assert.deepEqual(body.args, m.args.map((a) => values[a]), m.method);
		}
		// the value comes back unwrapped; the host\u2019s bare error text becomes the rejection
		shim.calls.length = 0;
		shim.replyWith(() => ({ ok: true, value: [{ id: 'mine' }] }));
		assert.deepEqual(plain(await shim.window.texpileTemplates.list()), [{ id: 'mine' }]);
		shim.calls.length = 0;
		shim.replyWith(() => ({ ok: false, error: 'A template needs a name.' }));
		await assert.rejects(shim.window.texpileTemplates.save({}), /A template needs a name\.$/);
	});

	it('the thumbnail bridge turns the host\u2019s base64 back into a Uint8Array the editor can Blob', async () => {
		const shim = await loadShim();
		const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
		shim.replyWith(() => ({ ok: true, value: { ok: true, bytes: { base64: Buffer.from(bytes).toString('base64') }, type: 'image/webp' } }));
		const got = await shim.window.texpileTemplates.universeThumbnail('demo', '0.1.0');
		assert.ok(got.bytes instanceof Uint8Array);
		assert.deepEqual(plain({ ...got, bytes: [...got.bytes] }), { ok: true, bytes: [...bytes], type: 'image/webp' });
		shim.calls.length = 0;
		shim.replyWith(() => ({ ok: true, value: { ok: false } }));
		assert.deepEqual(plain(await shim.window.texpileTemplates.universeThumbnail('demo', '0.1.0')), { ok: false });
		shim.calls.length = 0;
		shim.replyWith(() => ({ ok: true, value: { ok: true, bytes: {} } }));
		assert.deepEqual(plain(await shim.window.texpileTemplates.universeThumbnail('demo', '0.1.0')), { ok: false });
	});

	it('downloads, exports and online lookups are PATIENT (no 15s abort); the file channels keep their timeout', async () => {
		const shim = await loadShim();
		const bridges = bridgesOf(shim.window);
		const patient = /^(zotero:export$|doi:|templates:universeUnpack$)/;
		const signals = {};
		for (const m of ACADEMIC_SHIM_METHODS) {
			shim.calls.length = 0;
			await bridges[m.bridge][m.method]();
			assert.equal(shim.lastRpc().fn, m.channel);
			signals[m.channel] = shim.calls[0].init.signal;
		}
		for (const channel of ACADEMIC_CHANNELS) {
			const waits = patient.test(channel);
			assert.equal(signals[channel] === undefined, waits, `${channel} ${waits ? 'must not' : 'should'} carry an abort signal`);
			if (!waits) assert.ok(signals[channel] instanceof AbortSignal, channel);
		}
	});
});
