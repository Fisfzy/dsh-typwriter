// Local History, as VS Code keeps it (workbench.localHistory): every save of a file puts a copy of
// it under the app's own data. Layout matches VS Code's User/History and upstream electron/src/localHistory.ts:
// a folder per file, named by a hash of its path, holding the copies and an entries.json that lists them.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, parse, resolve, sep } from 'node:path';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const LOCAL_HISTORY_LIMITS = {
	mergeWindowMs: 5 * MINUTE,
	maxFileSize: 1024 * 1024,
	keepAllMs: 7 * DAY,
	keepDailyMs: 30 * DAY,
	maxEntries: 1000,
	maxTotalBytes: 300 * 1024 * 1024
};

const RECORDED = new Set([
	undefined,
	'restored',
	'renamed',
	'moved',
	'before-discard',
	'before-restore',
	'before-reload',
	'shared'
]);

function named(entry) {
	return !RECORDED.has(entry.source);
}

const ENTRIES_FILE = 'entries.json';
const ID_RE = /^[A-Za-z0-9]{4}(\.[^\\/]{1,32})?$/;

function randomId(resource, taken) {
	const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
	const ext = extname(resource);
	const used = new Set(taken.map((e) => e.id.toLowerCase()));
	for (;;) {
		const stem = [...randomBytes(4)].map((b) => alphabet[b % alphabet.length]).join('');
		const id = ID_RE.test(stem + ext) ? stem + ext : stem;
		if (!used.has(id.toLowerCase())) return id;
	}
}

function dayOf(timestamp) {
	return new Date(timestamp).toDateString();
}

export class LocalHistory {
	constructor(home, limits = {}, base) {
		this.home = home;
		this.base = base;
		this.chain = Promise.resolve();
		this.limits = { ...LOCAL_HISTORY_LIMITS, ...limits };
	}

	queue(op) {
		const next = this.chain.then(op, op);
		this.chain = next.catch(() => undefined);
		return next;
	}

	stored(path) {
		const abs = resolve(path);
		if (!this.base) return abs;
		const root = parse(abs).root;
		return root.toLowerCase() === parse(resolve(this.base)).root.toLowerCase() ? abs.slice(root.length) || '.' : abs;
	}

	absolute(stored) {
		return isAbsolute(stored) || !this.base ? stored : resolve(parse(resolve(this.base)).root, stored);
	}

	key(path) {
		const s = normalize(this.stored(path));
		return process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s;
	}

	folder(resource) {
		return join(this.home, createHash('sha1').update(this.key(resource)).digest('hex').slice(0, 16));
	}

	async listedPath(name) {
		try {
			const resource = JSON.parse(await readFile(join(this.home, name, ENTRIES_FILE), 'utf8')).resource;
			return typeof resource === 'string' ? this.absolute(resource) : null;
		} catch {
			return null;
		}
	}

	async load(resource) {
		const dir = this.folder(resource);
		let names;
		try {
			names = (await readdir(dir)).filter((n) => n !== ENTRIES_FILE && ID_RE.test(n));
		} catch {
			return { version: 1, resource: resolve(resource), entries: [] };
		}
		let listed = [];
		let path = resolve(resource);
		try {
			const parsed = JSON.parse(await readFile(join(dir, ENTRIES_FILE), 'utf8'));
			if (parsed && Array.isArray(parsed.entries)) listed = parsed.entries.filter((e) => ID_RE.test(e.id));
			if (typeof parsed?.resource === 'string') path = this.absolute(parsed.resource);
		} catch {
			// no listing, or one that cannot be read: the copies alone, timed by when they were written
		}
		const present = new Set(names);
		const entries = listed.filter((e) => present.has(e.id));
		const known = new Set(entries.map((e) => e.id));
		for (const id of names) {
			if (known.has(id)) continue;
			const written = await stat(join(dir, id)).catch(() => null);
			if (written) entries.push({ id, timestamp: written.mtimeMs });
		}
		entries.sort((a, b) => a.timestamp - b.timestamp);
		return { version: 1, resource: path, entries };
	}

	async store(resource, model) {
		const dir = this.folder(resource);
		if (!model.entries.length) {
			await rm(dir, { recursive: true, force: true });
			return;
		}
		await mkdir(dir, { recursive: true });
		const aside = join(dir, `.${ENTRIES_FILE}.${randomBytes(4).toString('hex')}`);
		await writeFile(aside, JSON.stringify({ ...model, resource: this.stored(model.resource) }));
		await rename(aside, join(dir, ENTRIES_FILE));
	}

	thin(model, now) {
		const newest = model.entries.at(-1);
		const lastOfDay = new Map();
		for (const e of model.entries) lastOfDay.set(dayOf(e.timestamp), e);
		const kept = model.entries.filter((e) => {
			if (e === newest || named(e)) return true;
			const age = now - e.timestamp;
			if (age <= this.limits.keepAllMs) return true;
			return age <= this.limits.keepDailyMs && lastOfDay.get(dayOf(e.timestamp)) === e;
		});
		let excess = kept.length - this.limits.maxEntries;
		const final = kept.filter((e) => !(excess > 0 && e !== newest && !named(e) && excess-- > 0));
		const dropped = model.entries.filter((e) => !final.includes(e)).map((e) => e.id);
		model.entries = final;
		return dropped;
	}

	async trim(resource, model, now) {
		for (const id of this.thin(model, now)) await rm(join(this.folder(resource), id), { force: true });
	}

	add(resource, content, source, sourceDescription, timestamp = Date.now()) {
		return this.queue(async () => {
			if (Buffer.byteLength(content, 'utf8') > this.limits.maxFileSize) return null;
			const model = await this.load(resource);
			const dir = this.folder(resource);
			const last = model.entries.at(-1);
			if (last && (last.source === source || !source)) {
				const previous = await readFile(join(dir, last.id), 'utf8').catch(() => null);
				if (previous === content) return last;
			}
			const gathers = !source || source === 'shared' || source === 'renamed' || source === 'moved';
			if (last && gathers && last.source === source && timestamp - (last.started ?? last.timestamp) < this.limits.mergeWindowMs) {
				await writeFile(join(dir, last.id), content);
				last.started ??= last.timestamp;
				last.timestamp = timestamp;
				last.sourceDescription = sourceDescription ?? last.sourceDescription;
				await this.store(resource, model);
				return last;
			}
			await mkdir(dir, { recursive: true });
			const entry = {
				id: randomId(resource, model.entries),
				timestamp,
				started: timestamp,
				...(source ? { source } : {}),
				...(sourceDescription ? { sourceDescription } : {})
			};
			model.entries.push(entry);
			if (model.entries.length === 1) await this.store(resource, model);
			await writeFile(join(dir, entry.id), content);
			await this.trim(resource, model, timestamp);
			await this.store(resource, model);
			return entry;
		});
	}

	list(resource) {
		return this.queue(async () => (await this.load(resource)).entries);
	}

	read(resource, id) {
		return this.queue(async () => {
			const model = await this.load(resource);
			if (!model.entries.some((e) => e.id === id)) return null;
			return readFile(join(this.folder(resource), id), 'utf8').catch(() => null);
		});
	}

	remove(resource, id) {
		return this.queue(async () => {
			const model = await this.load(resource);
			const at = model.entries.findIndex((e) => e.id === id);
			if (at < 0) return false;
			model.entries.splice(at, 1);
			await rm(join(this.folder(resource), id), { force: true });
			await this.store(resource, model);
			return true;
		});
	}

	rename(resource, id, label) {
		return this.queue(async () => {
			const name = label.trim();
			const model = await this.load(resource);
			const entry = model.entries.find((e) => e.id === id);
			if (!entry || !name) return false;
			entry.source = name;
			await this.store(resource, model);
			return true;
		});
	}

	all(under) {
		return this.queue(async () => {
			const key = this.key(under);
			const prefix = key === '.' ? '' : key.endsWith(sep) ? key : key + sep;
			let folders;
			try {
				folders = await readdir(this.home);
			} catch {
				return [];
			}
			const found = [];
			for (const name of folders) {
				const resource = await this.listedPath(name);
				if (resource === null || !this.key(resource).startsWith(prefix)) continue;
				const { entries } = await this.load(resource);
				if (entries.length) found.push({ resource, count: entries.length, newest: entries.at(-1).timestamp });
			}
			return found.sort((a, b) => b.newest - a.newest);
		});
	}

	removeAll() {
		return this.queue(() => rm(this.home, { recursive: true, force: true }));
	}

	usage() {
		return this.queue(async () => (await this.sizes()).reduce((sum, c) => sum + c.size, 0));
	}

	async sizes() {
		let folders;
		try {
			folders = await readdir(this.home);
		} catch {
			return [];
		}
		const out = [];
		for (const name of folders) {
			const resource = await this.listedPath(name);
			if (resource === null) continue;
			for (const entry of (await this.load(resource)).entries) {
				const s = await stat(join(this.home, name, entry.id)).catch(() => null);
				if (s) out.push({ resource, entry, size: s.size });
			}
		}
		return out;
	}

	prune(now = Date.now()) {
		return this.queue(async () => {
			let folders;
			try {
				folders = await readdir(this.home);
			} catch {
				return;
			}
			for (const name of folders) {
				const resource = await this.listedPath(name);
				if (resource === null) continue;
				const model = await this.load(resource);
				if (!model.entries.length) continue;
				const before = model.entries.length;
				await this.trim(resource, model, now);
				if (model.entries.length !== before) await this.store(resource, model);
			}
			const copies = await this.sizes();
			let total = copies.reduce((sum, c) => sum + c.size, 0);
			if (total <= this.limits.maxTotalBytes) return;
			const newest = new Map();
			for (const c of copies) newest.set(c.resource, Math.max(newest.get(c.resource) ?? 0, c.entry.timestamp));
			const order = copies
				.filter((c) => !named(c.entry))
				.sort(
					(a, b) =>
						Number(a.entry.timestamp === newest.get(a.resource)) - Number(b.entry.timestamp === newest.get(b.resource)) ||
						a.entry.timestamp - b.entry.timestamp
				);
			const drop = new Map();
			for (const c of order) {
				if (total <= this.limits.maxTotalBytes) break;
				total -= c.size;
				drop.set(c.resource, (drop.get(c.resource) ?? new Set()).add(c.entry.id));
			}
			for (const [resource, ids] of drop) {
				const model = await this.load(resource);
				model.entries = model.entries.filter((e) => !ids.has(e.id));
				for (const id of ids) await rm(join(this.folder(resource), id), { force: true });
				await this.store(resource, model);
			}
		});
	}

	move(from, to, record = true) {
		return this.queue(async () => {
			const src = this.key(from);
			const sources = [];
			if ((await this.load(from)).entries.length) sources.push(resolve(from));
			let folders = [];
			try {
				folders = await readdir(this.home);
			} catch {
				// nothing kept yet
			}
			for (const name of folders) {
				const resource = await this.listedPath(name);
				if (resource !== null && this.key(resource).startsWith(src + sep)) sources.push(resource);
			}
			const moved = [];
			for (const source of sources) {
				const target = resolve(to) + resolve(source).slice(resolve(from).length);
				if (await this.carry(source, target, record)) moved.push(target);
			}
			return moved;
		});
	}

	async carry(source, target, record) {
		const carried = (await this.load(source)).entries;
		if (!carried.length) return false;
		const fromDir = this.folder(source);
		const toDir = this.folder(target);
		const same = fromDir === toDir;
		const into = same ? { version: 1, resource: target, entries: carried } : await this.load(target);
		let complete = true;
		let newest = same ? carried.at(-1) : undefined;
		if (!same) {
			await mkdir(toDir, { recursive: true });
			for (const entry of carried) {
				let bytes;
				try {
					bytes = await readFile(join(fromDir, entry.id));
				} catch (e) {
					if (e?.code !== 'ENOENT') complete = false;
					continue;
				}
				const taken = into.entries.some((e) => e.id.toLowerCase() === entry.id.toLowerCase());
				const copy = taken ? { ...entry, id: randomId(target, into.entries) } : entry;
				await writeFile(join(toDir, copy.id), bytes);
				into.entries.push(copy);
				newest = copy;
			}
			into.entries.sort((a, b) => a.timestamp - b.timestamp);
		}
		into.resource = target;
		const now = Date.now();
		if (newest && record) {
			const entry = {
				id: randomId(target, into.entries),
				timestamp: now,
				started: now,
				source: resolve(target, '..') === resolve(source, '..') ? 'renamed' : 'moved',
				sourceDescription: source
			};
			const bytes = await readFile(join(toDir, newest.id)).catch(() => null);
			if (bytes) {
				await writeFile(join(toDir, entry.id), bytes);
				into.entries.push(entry);
			}
		}
		await this.store(target, into);
		if (!same && complete) await rm(fromDir, { recursive: true, force: true });
		return true;
	}
}

export function createLocalHistoryStore(rootDir, limits, base) {
	return new LocalHistory(rootDir, limits, base);
}
