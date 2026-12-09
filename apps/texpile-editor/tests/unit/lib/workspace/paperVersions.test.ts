import { describe, expect, it } from 'vitest';
import { parsePaperBindingCommand } from '$lib/workspace/paperVersions';

describe('the local AGENT repository command', () => {
	it('routes only the explicit slash command to the shared dialog', () => {
		expect(parsePaperBindingCommand('帮我连接仓库')).toBeNull();
		expect(parsePaperBindingCommand('/连接仓库')).toEqual({ url: '' });
		expect(parsePaperBindingCommand('/paper-git git@example.test:lab/paper.git')).toEqual({ url: 'git@example.test:lab/paper.git' });
		expect(parsePaperBindingCommand('/连接仓库 https://example.test/lab/paper.git')).toEqual({
			url: 'https://example.test/lab/paper.git'
		});
	});

	it.each([
		'https://sensitive@example.test/lab/paper.git',
		'https://example.test/lab/paper.git?token=secret',
		'ssh://git:password@example.test/lab/paper.git',
		'https://example.test/lab/paper%0a.git',
		'file:///local/paper'
	])('does not copy rejected addresses into the dialog (%s)', (url) => {
		expect(parsePaperBindingCommand(`/连接仓库 ${url}`)).toEqual({ url: '', rejectedAddress: true });
	});
});
