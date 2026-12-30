import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWordExportPrompt, getWordExportPrompt } from '$lib/workspace/wordExportPrompt';

const filePath = 'C:\\论文 1\\正文.typ';
const vendorDir = 'C:\\Program Files\\L2Word\\vendor';
const ready = { platform: 'win32', platformSupported: true, blocked: false, vendorDir };

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('Word export prompt', () => {
	it('keeps exact paths and checks the LaTeX output before the zero-OMML pipeline', () => {
		const prompt = buildWordExportPrompt({ filePath, doctor: ready, skillDeployed: true });
		expect(prompt).toContain(filePath);
		expect(prompt).toContain(vendorDir);
		expect(prompt).toContain('platform=win32，platformSupported=true，blocked=false');
		expect(prompt).toContain('l2word-typst skill：已部署');
		expect(prompt).not.toContain('缺失或阻塞项');
		const [preflight, stages] = prompt.split('S1–S5');
		for (const check of ['pandoc -f typst -t latex', '@ref', '@eq', '\\hyperref', '#cite', '\\includegraphics']) {
			expect(preflight).toContain(check);
		}
		expect(stages).toContain('S4 每落地约 50 个公式');
		expect(stages).toContain('verify');
		expect(stages).toContain('OMML 残留必须为 0');
	});

	it('names the missing prerequisites and blockers on an unsupported Mac before any conversion', () => {
		const prompt = buildWordExportPrompt({
			filePath: '/papers/main.typ',
			doctor: {
				platform: 'darwin',
				platformSupported: false,
				blocked: true,
				missing: ['Word COM', 'pywin32'],
				blockers: ['Windows required', 'MathType unavailable']
			},
			skillDeployed: false
		});
		expect(prompt).toContain('platform=darwin，platformSupported=false，blocked=true');
		expect(prompt).toContain('缺失或阻塞项：Word COM、pywin32、Windows required、MathType unavailable');
		expect(prompt).toContain('未部署，请先部署');
		expect(prompt).toContain('仅支持 Windows，需 Word、MathType、pandoc 和 pywin32');
		expect(prompt).toMatch(/先报告.*停止导出.*禁止回退到 OMML[\s\S]*pandoc -f typst/);
	});

	it('reads both native probes on each request and keeps the doctor result if the skill check fails', async () => {
		const missingPandoc = { ...ready, blocked: true, missing: ['pandoc'] };
		const wordExportDoctor = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(missingPandoc);
		const wordExportSkillDeployed = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('unavailable'));
		vi.stubGlobal('window', { texpileNative: { wordExportDoctor, wordExportSkillDeployed } });

		expect(await getWordExportPrompt(filePath)).toContain('skill：已部署');
		const next = await getWordExportPrompt(filePath);
		expect(next).toContain('blocked=true');
		expect(next).toContain('缺失或阻塞项：pandoc');
		expect(next).toContain('部署状态未知');
	});

	it('retains known blockers without assuming an incomplete check passed', () => {
		const doctor = { ok: false, platform: 'win32', missing: ['Word COM'], blockers: ['Word COM', 'pywin32'] };
		const prompt = buildWordExportPrompt({ doctor });
		expect(prompt).toContain('platform=win32');
		expect(prompt).toContain('请先复查环境');
		expect(prompt).toContain('缺失或阻塞项：Word COM、pywin32');
		expect(prompt).not.toContain('blocked=false');
	});

	it('asks for an entry file and a fresh check when no bridge or active Typst file is available', async () => {
		vi.stubGlobal('window', {});
		const prompt = await getWordExportPrompt('notes.md');
		expect(prompt).not.toContain('notes.md');
		expect(prompt).toContain('确认项目的 .typ 入口文件');
		expect(prompt).toContain('请先复查环境');
		expect(prompt).not.toContain('blocked=false');
		expect(prompt).toContain('禁止回退到 OMML');
	});

	it('still prefills the prompt after a rejected doctor call', async () => {
		vi.stubGlobal('window', {
			texpileNative: {
				wordExportDoctor: vi.fn().mockRejectedValue(new Error('offline')),
				wordExportSkillDeployed: async () => false
			}
		});
		const prompt = await getWordExportPrompt(filePath);
		expect(prompt).toContain(filePath);
		expect(prompt).toContain('请先复查环境');
		expect(prompt).toContain('未部署，请先部署');
	});

	it('bounds a stalled doctor without losing the skill result', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('window', {
			texpileNative: {
				wordExportDoctor: () => new Promise(() => {}),
				wordExportSkillDeployed: async () => true
			}
		});
		const pending = getWordExportPrompt(filePath);
		await vi.advanceTimersByTimeAsync(1500);
		const prompt = await pending;
		expect(prompt).toContain('请先复查环境');
		expect(prompt).toContain('skill：已部署');
		expect(vi.getTimerCount()).toBe(0);
	});

	it('accepts the existing Agent report wrapper and deploys the skill on older hosts', async () => {
		const wordDeploySkill = vi.fn().mockResolvedValue({ ok: true });
		vi.stubGlobal('window', {
			texpileAgent: {
				wordDoctor: async () => ({ ok: true, blocked: true, report: { ...ready, missing: ['Word COM'] } }),
				wordDeploySkill
			}
		});
		const prompt = await getWordExportPrompt(filePath);
		expect(wordDeploySkill).toHaveBeenCalledOnce();
		expect(prompt).toContain('blocked=true');
		expect(prompt).toContain('缺失或阻塞项：Word COM');
		expect(prompt).toContain(vendorDir);
		expect(prompt).toContain('skill：已部署');
	});
});
