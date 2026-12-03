import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = '../../../../../../plugin/dsh-typwriter/src';
const { fsWriteBinary } = require(`${plugin}/host/fsops.js`);

it('preserves binary bytes across the browser shim JSON boundary and host write', async () => {
	const shim = await readFile(require.resolve(`${plugin}/browser/shim.js`), 'utf8');
	const root = await mkdtemp(join(tmpdir(), 'typwriter-binary-'));
	const target = join(root, 'images', 'plot.png');
	const window = {} as { texpileNative: { fsWriteBinary(path: string, bytes: ArrayBuffer): Promise<unknown> } };
	const fetch = async (url: string, options: RequestInit) => {
		expect(url).toBe('/typwriter/api/rpc');
		const { fn, args } = JSON.parse(String(options.body));
		expect(fn).toBe('fs:writeBinary');
		const value = await fsWriteBinary(...args);
		return { json: async () => ({ ok: true, value }) };
	};
	try {
		runInNewContext(shim, { window, fetch, btoa, console: { log() {}, warn() {}, error() {} } });
		const bytes = Uint8Array.from({ length: 32771 }, (_, i) => i % 256);
		await window.texpileNative.fsWriteBinary(target, bytes.buffer);
		expect(await readFile(target)).toEqual(Buffer.from(bytes));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
