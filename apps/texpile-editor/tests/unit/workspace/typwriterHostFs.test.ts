import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { fsRead, fsSearch } = createRequire(import.meta.url)('../../../../../plugin/dsh-typwriter/src/host/fsops.js');

describe('Typwriter host filesystem', () => {
	let root: string;
	let path: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'typwriter-fs-'));
		path = join(root, 'paper.tex');
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('marks invalid UTF-8 as read-only without locking valid replacement characters', async () => {
		await writeFile(path, Buffer.from('Café', 'latin1'));
		expect(await fsRead(path)).toEqual({ content: 'Caf\uFFFD', encoding: 'other' });
		await writeFile(path, 'Caf\uFFFD');
		expect(await fsRead(path)).toEqual({ content: 'Caf\uFFFD', encoding: 'utf8' });
	});

	it('keeps a UTF-8 BOM in the text so saving can preserve it', async () => {
		await writeFile(path, '\uFEFF= 第一章');
		expect(await fsRead(path)).toEqual({ content: '\uFEFF= 第一章', encoding: 'utf8bom' });
	});

	it('decodes UTF-16 in both byte orders without displaying the BOM', async () => {
		const text = '= 第一章';
		await writeFile(path, Buffer.from('\uFEFF' + text, 'utf16le'));
		expect(await fsRead(path)).toEqual({ content: text, encoding: 'utf16le' });
		await writeFile(path, Buffer.from('\uFEFF' + text, 'utf16le').swap16());
		expect(await fsRead(path)).toEqual({ content: text, encoding: 'utf16be' });
	});

	it('returns all matching lines in a file below the global result limit', async () => {
		await writeFile(path, 'match\n'.repeat(201));
		const result = await fsSearch(root, 'match', false, true);
		expect(result).toMatchObject({ total: 201, truncated: false });
		expect(result.results[0].matches).toHaveLength(201);
		expect(result.results[0].matches[200]).toEqual({ line: 201, text: 'match' });
	});

	it('enforces the global result limit across files', async () => {
		await writeFile(path, 'match\n'.repeat(1_000));
		await writeFile(join(root, 'supplement.tex'), 'match\n'.repeat(1_100));
		const result = await fsSearch(root, 'match', false, true);
		expect(result).toMatchObject({ total: 2_000, truncated: true });
		expect(result.results[0].matches).toHaveLength(1_000);
		expect(result.results[1].matches).toHaveLength(1_000);
	});
});
