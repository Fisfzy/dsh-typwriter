import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createLocalHistoryStore } from './localHistory.js';

function pathArg(p) {
	if (typeof p !== 'string' || !isAbsolute(p)) throw new Error('Not an absolute path');
	return p;
}

function textArg(s, max = Infinity) {
	if (typeof s !== 'string' || s.length > max) throw new Error('Not a string');
	return s;
}

function errorMessage(err) {
	return err instanceof Error ? err.message : String(err);
}

export function createLocalHistoryChannels({ dir, base, limits, getSettings } = {}) {
	const store = createLocalHistoryStore(dir, limits || {}, base);

	async function recording() {
		if (typeof getSettings !== 'function') return true;
		try {
			const settings = await getSettings();
			return settings?.localHistory !== false;
		} catch {
			return true;
		}
	}

	return {
		'history:add': async (p, content, source) => {
			try {
				if (!(await recording())) return null;
				return await store.add(pathArg(p), textArg(content), source === undefined ? undefined : textArg(source, 200));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:list': async (p) => {
			try {
				return await store.list(pathArg(p));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:read': async (p, id) => {
			try {
				return await store.read(pathArg(p), textArg(id, 64));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:remove': async (p, id) => {
			try {
				return await store.remove(pathArg(p), textArg(id, 64));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:rename': async (p, id, label) => {
			try {
				return await store.rename(pathArg(p), textArg(id, 64), textArg(label, 200));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:removeAll': async () => {
			try {
				await store.removeAll();
				return undefined;
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:move': async (from, to) => {
			try {
				return await store.move(pathArg(from), pathArg(to), await recording());
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:usage': async () => {
			try {
				return await store.usage();
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		},
		'history:all': async (root) => {
			try {
				const items = await store.all(pathArg(root));
				return items.map((f) => ({ ...f, exists: existsSync(f.resource) }));
			} catch (err) {
				return { ok: false, error: errorMessage(err) };
			}
		}
	};
}
