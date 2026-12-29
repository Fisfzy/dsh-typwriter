import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse as parseSvelte } from 'svelte/compiler';
import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { localizeMainError, localizeMainResultError } from '$lib/i18n/mainErrorText';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, '../../../..');
const srcDir = join(pkg, 'src');

const LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'de', 'pt-BR'] as const;
const CJK_RE = /[\u3400-\u9fff]/;
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function listSources(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		const rel = relative(srcDir, full).split('\\').join('/');
		if (rel === 'lib/paraglide' || rel.startsWith('lib/paraglide/')) continue;
		if (statSync(full).isDirectory()) out.push(...listSources(full));
		else if (/\.(ts|svelte)$/.test(name)) out.push(full);
	}
	return out;
}

type Occurrence = { line: number; text: string };

function lineAt(source: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index; i++) if (source[i] === '\n') line++;
	return line;
}

function scanTsAst(source: string, filename: string): Occurrence[] {
	const sf = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const out: Occurrence[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			if (CJK_RE.test(node.text)) out.push({ line: lineAt(source, node.getStart(sf)), text: node.text });
			return;
		}
		if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
			const raw = node.getText(sf);
			if (CJK_RE.test(raw)) out.push({ line: lineAt(source, node.getStart(sf)), text: raw });
			return;
		}
		if (ts.isTemplateExpression(node)) {
			const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ');
			if (CJK_RE.test(text)) out.push({ line: lineAt(source, node.getStart(sf)), text });
			for (const span of node.templateSpans) visit(span.expression);
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return out;
}

function walkSvelteAst(node: unknown, source: string, out: Occurrence[]): void {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) {
		for (const item of node) walkSvelteAst(item, source, out);
		return;
	}
	const rec = node as Record<string, unknown>;
	if (rec.type === 'Comment' || rec.type === 'StyleSheet' || rec.type === 'CSSRule' || rec.type === 'RawText') return;
	const pos = typeof rec.start === 'number' ? lineAt(source, rec.start) : 1;
	if (rec.type === 'Text' && typeof rec.data === 'string') {
		if (CJK_RE.test(rec.data)) out.push({ line: pos, text: rec.data });
		return;
	}
	if (rec.type === 'Literal' && typeof rec.value === 'string') {
		if (CJK_RE.test(rec.value)) out.push({ line: pos, text: rec.value });
		return;
	}
	if (rec.type === 'TemplateLiteral' && Array.isArray(rec.quasis)) {
		const text = rec.quasis.map((q) => String((q as { value?: { cooked?: string; raw?: string } }).value?.cooked ?? '')).join(' ');
		if (CJK_RE.test(text)) out.push({ line: pos, text });
	}
	for (const [key, value] of Object.entries(rec)) {
		if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'position' || key === 'metadata') continue;
		if (value && typeof value === 'object') walkSvelteAst(value, source, out);
	}
}

function findCjkOccurrences(filePath: string, source: string): Occurrence[] {
	if (filePath.endsWith('.ts')) return scanTsAst(source, filePath);
	const ast = parseSvelte(source, { modern: true });
	const out: Occurrence[] = [];
	walkSvelteAst(ast, source, out);
	return out.sort((a, b) => a.line - b.line);
}

type AllowRule = { file: string; needle: string; reason: string };

const ALLOWED_CJK: AllowRule[] = [
	{
		file: 'src/lib/ai/agentPanel/nativeBridge.ts',
		needle: '[选中内容]',
		reason: 'prompt protocol tag sent to the agent with selected source, parsed back by sessionHistory'
	},
	{
		file: 'src/lib/ai/agentPanel/sessionHistory.ts',
		needle: '意图',
		reason: 'regex parser for the prompt protocol intent tag emitted with selection edits'
	},
	// buildRegionPrompt: the brief Typwriter-Orca hands its throwaway selection-edit agent (agentCanvasTurn.ts),
	// in the same [tag] protocol sessionHistory parses the title back from; sent to the agent, never rendered
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '视觉划选',
		reason: '[方式] tag value of the throwaway selection-edit agent prompt: a visual-editor selection'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '预览框选',
		reason: '[方式] tag value of the throwaway selection-edit agent prompt: a preview box selection'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '[方式]',
		reason: 'prompt protocol tag telling the selection-edit agent how the region was selected'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '[意图]',
		reason: 'prompt protocol tag carrying the edit intent, parsed back by sessionHistory for the chat title'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '[字符范围]',
		reason: 'prompt protocol tag giving the exact character span of a visual-editor selection'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '[选中原文]',
		reason: 'prompt protocol tag opening the quoted source the selection-edit agent may replace'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '只允许替换 <<< >>>',
		reason: 'selection-edit agent prompt body: the limit on a character-span edit'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '只允许修改上述行范围内',
		reason: 'selection-edit agent prompt body: the limit on a line-range edit'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '选中原文和上下文已经给出',
		reason: 'selection-edit agent prompt body: edit in one call without re-reading the file'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '不得编辑该文件范围外的内容',
		reason: 'selection-edit agent prompt body: stay inside the selection, explain anything beyond it'
	},
	{
		file: 'src/lib/languages/typst/preview/agentCanvas/agentCanvasTurn.ts',
		needle: '意图不明确时按最小',
		reason: 'selection-edit agent prompt body: the most conservative edit when the intent is unclear'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '体检失败：',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt, never rendered in UI'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '未知原因',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt, never rendered in UI'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '(未打开)',
		reason: 'L2Word skill prompt fallback label sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '请把当前论文导出为 Word（.docx）',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '主文件：',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: 'doctor 体检：',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: '流程按 skill：先 pandoc',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/chrome/WorkspaceMenuBar.svelte',
		needle: 'S4 每落地约 50 个公式',
		reason: 'L2Word skill prompt body sent via injectAgentPrompt'
	},
	{
		file: 'src/lib/i18n/mainErrorText.ts',
		needle: 'AI 未启用',
		reason: 'legacy Chinese bridge error code input mapped to localized main_err_ai_disabled output'
	},
	{
		file: 'src/lib/i18n/mainErrorText.ts',
		needle: 'AI 已关闭',
		reason: 'legacy Chinese bridge error code input mapped to localized main_err_ai_disabled output'
	},
	{
		file: 'src/lib/languages/typst/compile/compileOnSave.ts',
		needle: '未实现的通道',
		reason: 'protocol match for legacy DSH host RPC error text (typwriter: 未实现的通道), never rendered'
	},
	{
		file: 'src/lib/languages/typst/visual/extensions/typstBibliographyTitle.ts',
		needle: '参考文献',
		reason: 'bibliography heading for a zh/ja document language, document content not UI chrome'
	},
	{
		file: 'src/lib/languages/typst/visual/extensions/typstBibliographyTitle.ts',
		needle: '書目',
		reason: 'bibliography heading for a zh-TW document language, document content not UI chrome'
	},
	{
		file: 'src/lib/languages/typst/visual/toolbar/TextSettings.svelte',
		needle: '宋体 / SimSun',
		reason: 'font family display name'
	},
	{
		file: 'src/lib/languages/typst/visual/toolbar/TextSettings.svelte',
		needle: '微软雅黑 / Microsoft YaHei',
		reason: 'font family display name'
	},
	{
		file: 'src/lib/languages/typst/visual/toolbar/TextSettings.svelte',
		needle: '黑体 / SimHei',
		reason: 'font family display name'
	},
	{
		file: 'src/lib/languages/typst/visual/toolbar/TextSettings.svelte',
		needle: '楷体 / KaiTi',
		reason: 'font family display name'
	},
	{
		file: 'src/lib/languages/typst/visual/toolbar/TextSettings.svelte',
		needle: '仿宋 / FangSong',
		reason: 'font family display name'
	},
	{
		file: 'src/lib/localeMeta.ts',
		needle: '简体中文',
		reason: 'language endonym shown in the language picker in every locale'
	},
	{
		file: 'src/lib/localeMeta.ts',
		needle: '繁體中文',
		reason: 'language endonym shown in the language picker in every locale'
	}
];

function placeholders(s: string): string[] {
	return [...s.matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();
}

function readCatalog(locale: string): Record<string, string> {
	return JSON.parse(readFileSync(join(pkg, 'messages', `${locale}.json`), 'utf8'));
}

afterEach(() => {
	setLocale('en', { reload: false });
});

describe('production UI hardcoded Chinese gate', () => {
	it('allows CJK outside comments only in explicit protocol / prompt / font / endonym rules', () => {
		const offenders: string[] = [];
		const used = new Set<number>();
		for (const file of listSources(srcDir)) {
			const rel = relative(pkg, file).split('\\').join('/');
			for (const { line, text } of findCjkOccurrences(rel, readFileSync(file, 'utf8'))) {
				const rules = ALLOWED_CJK.map((rule, i) => ({ rule, i })).filter(({ rule }) => rule.file === rel);
				const hit = rules.find(({ rule }) => text.includes(rule.needle));
				if (hit) used.add(hit.i);
				else offenders.push(`${rel}:${line}: ${text.trim().slice(0, 120)}`);
			}
		}
		expect(offenders, 'untranslated CJK text in production source').toEqual([]);
		const unused = ALLOWED_CJK.filter((_, i) => !used.has(i)).map((r) => `${r.file} -> ${r.needle}`);
		expect(unused, 'stale allowlist entries (remove them)').toEqual([]);
	});
});

describe('five-locale message catalogs', () => {
	const catalogs = Object.fromEntries(LOCALES.map((l) => [l, readCatalog(l)])) as Record<string, Record<string, string>>;
	const en = catalogs.en;
	const keys = Object.keys(en);

	it('has identical key sets across en, zh-Hans, zh-Hant, de and pt-BR', () => {
		expect(keys.length).toBeGreaterThan(3500);
		for (const locale of LOCALES) {
			const other = new Set(Object.keys(catalogs[locale]));
			expect([...Object.keys(en).filter((k) => !other.has(k))], `${locale} missing keys`).toEqual([]);
			const enSet = new Set(keys);
			expect(
				Object.keys(catalogs[locale]).filter((k) => !enSet.has(k)),
				`${locale} extra keys`
			).toEqual([]);
		}
	});

	it('keeps interpolation placeholders identical and values non-empty in all five locales', () => {
		const problems: string[] = [];
		for (const key of keys) {
			const expected = placeholders(en[key]).join(',');
			for (const locale of LOCALES) {
				const val = catalogs[locale][key];
				if (typeof val !== 'string' || !val.trim()) {
					problems.push(`${locale}.${key}: empty value`);
					continue;
				}
				if (placeholders(val).join(',') !== expected) {
					problems.push(`${locale}.${key}: placeholders ${placeholders(val).join(',')} != ${expected}`);
				}
			}
		}
		expect(problems).toEqual([]);
	});

	it('keeps English catalog values free of Chinese characters', () => {
		const cjkKeys = keys.filter((k) => CJK_RE.test(en[k]));
		expect(cjkKeys).toEqual([]);
	});
});

describe('runtime messages and main error localization', () => {
	it('interpolates core decision messages in en, zh-Hans and zh-Hant', () => {
		setLocale('en', { reload: false });
		expect(m.mcp_session_counts({ configured: 3, active: 1 })).toBe('External MCP: 3 configured, 1 mounted.');
		expect(m.agent_model_switch_failed({ name: 'DeepSeek V4', error: 'refused' })).toBe('Could not switch DeepSeek V4: refused');
		expect(localizeMainError('AI is disabled')).toBe('AI is disabled.');
		expect(localizeMainResultError({ code: 'conflict' })).toContain('another window');

		setLocale('zh-Hans', { reload: false });
		expect(m.mcp_session_counts({ configured: 3, active: 1 })).toBe('外部 MCP 配置 3 个，实际挂载 1 个。');
		expect(m.agent_model_switch_failed({ name: 'DeepSeek V4', error: localizeMainError('AI is disabled') })).toBe(
			'切换 DeepSeek V4 失败：AI 未启用。'
		);

		setLocale('zh-Hant', { reload: false });
		expect(m.mcp_session_counts({ configured: 3, active: 1 })).toBe('外部 MCP 設定 3 個，實際掛載 1 個。');
		expect(m.agent_model_switch_failed({ name: 'DeepSeek V4', error: 'refused' })).toBe('切換 DeepSeek V4 失敗：refused');
	});

	it('maps stable main-process errors and passes through unknown transport details', () => {
		setLocale('zh-Hans', { reload: false });
		expect(localizeMainError('MCP settings changed. Reload before saving.')).toBe('MCP 配置已被其他窗口修改，请重新加载后再保存。');
		expect(localizeMainResultError({ code: 'unreadable' })).toContain('安全存储');
		expect(localizeMainError('custom agent workspace is missing or not a directory')).toBe('自定义代理工作区不存在或不是文件夹。');
		expect(localizeMainError('当前构建未配置更新源')).toBe('当前构建未配置更新源');
		expect(localizeMainError('net::ERR_INTERNET_DISCONNECTED')).toBe('net::ERR_INTERNET_DISCONNECTED');
	});
});
