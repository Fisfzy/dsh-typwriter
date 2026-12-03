import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

const dialog = '../../../../../plugin/dsh-typwriter/src/host/dialog.js';
const { saveFileDialog } = (await import(/* @vite-ignore */ new URL(dialog, import.meta.url).href)) as {
	saveFileDialog: () => Promise<string | null>;
};
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
	Object.defineProperty(process, 'platform', originalPlatform);
	spawn.mockReset();
});

function mockDialog(result: string) {
	Object.defineProperty(process, 'platform', { value: 'win32' });
	const child = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough()
	});
	spawn.mockReturnValue(child);
	const picked = saveFileDialog();
	const bytes = Buffer.from(result);
	const split = bytes.indexOf(Buffer.from('论')) + 1;
	child.stdout.write(bytes.subarray(0, split));
	child.stdout.end(bytes.subarray(split));
	child.stderr.end('PowerShell diagnostic\n');
	child.emit('close', 0);
	return picked;
}

it('requests UTF-8 from the Windows picker and decodes a filename split across stdout chunks', async () => {
	const path = 'C:\\Documents\\论文导出.pdf';
	expect(await mockDialog(path + '\r\n')).toBe(path);
	expect(spawn.mock.calls[0][1].at(-1)).toContain('[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)');
});

it('does not mistake Windows picker diagnostics for a selected filename on cancellation', async () => {
	expect(await mockDialog('')).toBeNull();
});
