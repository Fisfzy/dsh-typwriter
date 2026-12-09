#!/usr/bin/env node
// 可审计的上游补丁清单。
//
// 为什么需要它：之前每次改动都是临时字符串替换脚本，锚点没匹配也"静默成功"，
// 一旦上游代码变了就悄悄没打上（或打歪），最后表现为"稍微一改就全盘爆炸"。
//
// 这份清单的原则：
//   1. 每条补丁必须说明 file + 用 search 精确定位（不用行号，上游一挪就失效）
//   2. search 必须恰好命中 1 次；0 次或多次都视为失败并报出来
//   3. `npm run patch:check` 只校验不写，`patch:apply` 才写；幂等（已打过就跳过）
//
// 用法：
//   node scripts/patches.mjs --check    只校验
//   node scripts/patches.mjs --apply    应用（幂等）
//   node scripts/patches.mjs --list     列出全部补丁
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const APP = "apps/texpile-editor/src";

/** @type {{id:string, why:string, file:string, search:string, replace:string}[]} */
export const PATCHES = [
  {
    "id": "agent.acp-sign-in-de",
    "why": "Name the host as the place to sign in when the provider command is unknown.",
    "file": "apps/texpile-editor/messages/de.json",
    "search": "\t\"agent_panel_signed_out_note\": \"Führe dies im Terminal aus, um dich anzumelden.\",\n\t\"agent_panel_missing\": \"{agent} wurde nicht gefunden\",",
    "replace": "\t\"agent_panel_signed_out_note\": \"Führe dies im Terminal aus, um dich anzumelden.\",\n\t\"agent_panel_sign_in_on_host\": \"Melde dich auf dem Host beim Agenten an und versuche es erneut.\",\n\t\"agent_panel_missing\": \"{agent} wurde nicht gefunden\","
  },
  {
    "id": "agent.acp-sign-in-en",
    "why": "Name the host as the place to sign in when the provider command is unknown.",
    "file": "apps/texpile-editor/messages/en.json",
    "search": "\t\"agent_panel_signed_out_note\": \"Run this in the terminal to sign in.\",\n\t\"agent_panel_missing\": \"{agent} was not found\",",
    "replace": "\t\"agent_panel_signed_out_note\": \"Run this in the terminal to sign in.\",\n\t\"agent_panel_sign_in_on_host\": \"Sign in to your agent on the host machine, then try again.\",\n\t\"agent_panel_missing\": \"{agent} was not found\","
  },
  {
    "id": "agent.acp-sign-in-pt-BR",
    "why": "Name the host as the place to sign in when the provider command is unknown.",
    "file": "apps/texpile-editor/messages/pt-BR.json",
    "search": "\t\"agent_panel_signed_out_note\": \"Execute isto no terminal para entrar.\",\n\t\"agent_panel_missing\": \"O {agent} não foi encontrado\",",
    "replace": "\t\"agent_panel_signed_out_note\": \"Execute isto no terminal para entrar.\",\n\t\"agent_panel_sign_in_on_host\": \"Entre no seu agente na máquina host e tente novamente.\",\n\t\"agent_panel_missing\": \"O {agent} não foi encontrado\","
  },
  {
    "id": "agent.acp-sign-in-zh-Hans",
    "why": "Name the host as the place to sign in when the provider command is unknown.",
    "file": "apps/texpile-editor/messages/zh-Hans.json",
    "search": "\t\"agent_panel_signed_out_note\": \"在终端中运行此命令登录。\",\n\t\"agent_panel_missing\": \"未找到 {agent}\",",
    "replace": "\t\"agent_panel_signed_out_note\": \"在终端中运行此命令登录。\",\n\t\"agent_panel_sign_in_on_host\": \"请在宿主机上按代理的说明登录，然后重试。\",\n\t\"agent_panel_missing\": \"未找到 {agent}\","
  },
  {
    "id": "agent.acp-sign-in-zh-Hant",
    "why": "Name the host as the place to sign in when the provider command is unknown.",
    "file": "apps/texpile-editor/messages/zh-Hant.json",
    "search": "\t\"agent_panel_signed_out_note\": \"在終端機中執行此命令登入。\",\n\t\"agent_panel_missing\": \"找不到 {agent}\",",
    "replace": "\t\"agent_panel_signed_out_note\": \"在終端機中執行此命令登入。\",\n\t\"agent_panel_sign_in_on_host\": \"請在宿主機上依代理的說明登入，然後重試。\",\n\t\"agent_panel_missing\": \"找不到 {agent}\","
  },
  {
    "id": "agent.acp-sign-in-notice",
    "why": "Only tell readers to run a specific sign-in command when the panel can show it.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/notice/noticeText.ts",
    "search": "export function noticeNote(n: NoticeFacts): string {\n\tif (n.state === 'signed-out') return m.agent_panel_signed_out_note();",
    "replace": "export function noticeNote(n: NoticeFacts & Pick<AgentNoticeProps, 'signIn'>): string {\n\tif (n.state === 'signed-out') return n.signIn ? m.agent_panel_signed_out_note() : m.agent_panel_sign_in_on_host();"
  },
  {
    "id": "typst.word-toolbar-1",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/messages/de.json",
    "search": "\t\"toolbar_redo_aria\": \"Wiederholen\",\n\t\"toolbar_bold_aria\": \"Fett\",\n\t\"toolbar_more_actions_aria\": \"Weitere Aktionen\",\n\t\"toolbar_underline_aria\": \"Unterstrichen\",\n\t\"toolbar_italic_aria\": \"Kursiv\",\n\t\"toolbar_insert_code_block_aria\": \"Codeblock einfügen\",",
    "replace": "\t\"toolbar_redo_aria\": \"Wiederholen\",\n\t\"toolbar_bold_aria\": \"Fett\",\n\t\"toolbar_more_actions_aria\": \"Weitere Aktionen\",\n\t\"typ_toolbar_font\": \"Schriftart\",\n\t\"typ_toolbar_size\": \"Größe (pt)\",\n\t\"typ_toolbar_strike\": \"Durchgestrichen\",\n\t\"typ_toolbar_clear\": \"Textformatierung löschen\",\n\t\"typ_toolbar_left\": \"Linksbündig\",\n\t\"typ_toolbar_center\": \"Zentriert\",\n\t\"typ_toolbar_right\": \"Rechtsbündig\",\n\t\"toolbar_underline_aria\": \"Unterstrichen\",\n\t\"toolbar_italic_aria\": \"Kursiv\",\n\t\"toolbar_insert_code_block_aria\": \"Codeblock einfügen\","
  },
  {
    "id": "typst.word-toolbar-2",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/messages/en.json",
    "search": "\t\"toolbar_redo_aria\": \"Redo\",\n\t\"toolbar_bold_aria\": \"Bold\",\n\t\"toolbar_more_actions_aria\": \"More actions\",\n\t\"toolbar_underline_aria\": \"Underline\",\n\t\"toolbar_italic_aria\": \"Italic\",\n\t\"toolbar_insert_code_block_aria\": \"Insert code block\",",
    "replace": "\t\"toolbar_redo_aria\": \"Redo\",\n\t\"toolbar_bold_aria\": \"Bold\",\n\t\"toolbar_more_actions_aria\": \"More actions\",\n\t\"typ_toolbar_font\": \"Font\",\n\t\"typ_toolbar_size\": \"Size (pt)\",\n\t\"typ_toolbar_strike\": \"Strikethrough\",\n\t\"typ_toolbar_clear\": \"Clear text formatting\",\n\t\"typ_toolbar_left\": \"Align left\",\n\t\"typ_toolbar_center\": \"Align center\",\n\t\"typ_toolbar_right\": \"Align right\",\n\t\"toolbar_underline_aria\": \"Underline\",\n\t\"toolbar_italic_aria\": \"Italic\",\n\t\"toolbar_insert_code_block_aria\": \"Insert code block\","
  },
  {
    "id": "typst.word-toolbar-3",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/messages/pt-BR.json",
    "search": "\t\"toolbar_redo_aria\": \"Refazer\",\n\t\"toolbar_bold_aria\": \"Negrito\",\n\t\"toolbar_more_actions_aria\": \"Mais ações\",\n\t\"toolbar_underline_aria\": \"Sublinhado\",\n\t\"toolbar_italic_aria\": \"Itálico\",\n\t\"toolbar_insert_code_block_aria\": \"Inserir bloco de código\",",
    "replace": "\t\"toolbar_redo_aria\": \"Refazer\",\n\t\"toolbar_bold_aria\": \"Negrito\",\n\t\"toolbar_more_actions_aria\": \"Mais ações\",\n\t\"typ_toolbar_font\": \"Fonte\",\n\t\"typ_toolbar_size\": \"Tamanho (pt)\",\n\t\"typ_toolbar_strike\": \"Tachado\",\n\t\"typ_toolbar_clear\": \"Limpar formatação do texto\",\n\t\"typ_toolbar_left\": \"Alinhar à esquerda\",\n\t\"typ_toolbar_center\": \"Centralizar\",\n\t\"typ_toolbar_right\": \"Alinhar à direita\",\n\t\"toolbar_underline_aria\": \"Sublinhado\",\n\t\"toolbar_italic_aria\": \"Itálico\",\n\t\"toolbar_insert_code_block_aria\": \"Inserir bloco de código\","
  },
  {
    "id": "typst.word-toolbar-4",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/messages/zh-Hans.json",
    "search": "\t\"toolbar_redo_aria\": \"重做\",\n\t\"toolbar_bold_aria\": \"粗体\",\n\t\"toolbar_more_actions_aria\": \"更多操作\",\n\t\"toolbar_underline_aria\": \"下划线\",\n\t\"toolbar_italic_aria\": \"斜体\",\n\t\"toolbar_insert_code_block_aria\": \"插入代码块\",",
    "replace": "\t\"toolbar_redo_aria\": \"重做\",\n\t\"toolbar_bold_aria\": \"粗体\",\n\t\"toolbar_more_actions_aria\": \"更多操作\",\n\t\"typ_toolbar_font\": \"字体\",\n\t\"typ_toolbar_size\": \"字号 (pt)\",\n\t\"typ_toolbar_strike\": \"删除线\",\n\t\"typ_toolbar_clear\": \"清除文字格式\",\n\t\"typ_toolbar_left\": \"左对齐\",\n\t\"typ_toolbar_center\": \"居中对齐\",\n\t\"typ_toolbar_right\": \"右对齐\",\n\t\"toolbar_underline_aria\": \"下划线\",\n\t\"toolbar_italic_aria\": \"斜体\",\n\t\"toolbar_insert_code_block_aria\": \"插入代码块\","
  },
  {
    "id": "typst.word-toolbar-5",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/messages/zh-Hant.json",
    "search": "\t\"toolbar_redo_aria\": \"重做\",\n\t\"toolbar_bold_aria\": \"粗體\",\n\t\"toolbar_more_actions_aria\": \"更多操作\",\n\t\"toolbar_underline_aria\": \"底線\",\n\t\"toolbar_italic_aria\": \"斜體\",\n\t\"toolbar_insert_code_block_aria\": \"插入程式碼區塊\",",
    "replace": "\t\"toolbar_redo_aria\": \"重做\",\n\t\"toolbar_bold_aria\": \"粗體\",\n\t\"toolbar_more_actions_aria\": \"更多操作\",\n\t\"typ_toolbar_font\": \"字型\",\n\t\"typ_toolbar_size\": \"字號 (pt)\",\n\t\"typ_toolbar_strike\": \"刪除線\",\n\t\"typ_toolbar_clear\": \"清除文字格式\",\n\t\"typ_toolbar_left\": \"靠左對齊\",\n\t\"typ_toolbar_center\": \"置中對齊\",\n\t\"typ_toolbar_right\": \"靠右對齊\",\n\t\"toolbar_underline_aria\": \"底線\",\n\t\"toolbar_italic_aria\": \"斜體\",\n\t\"toolbar_insert_code_block_aria\": \"插入程式碼區塊\","
  },
  {
    "id": "typst.word-toolbar-6",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/extensions/css/typstTextStyle.ts",
    "search": "\tconst call = readTypstCall(`#text(${args})`);\n\tif (!call) return '';\n\tconst declarations: string[] = [];\n\tconst [first] = positionalArgs(call);\n\tconst size = namedArg(call, 'size') ?? first ?? null;\n\tconst sizeCss = size ? typstLengthCss(size.node, call.source) : null;",
    "replace": "\tconst call = readTypstCall(`#text(${args})`);\n\tif (!call) return '';\n\tconst declarations: string[] = [];\n\tconst font = namedArg(call, 'font');\n\tif (font?.kind === 'Str') {\n\t\ttry {\n\t\t\tconst family: unknown = JSON.parse(font.value);\n\t\t\tif (typeof family === 'string') declarations.push(`font-family: ${JSON.stringify(family)}`);\n\t\t} catch {\n\t\t\t// Non-JSON Typst escapes stay source-only.\n\t\t}\n\t}\n\tconst [first] = positionalArgs(call);\n\tconst size = namedArg(call, 'size') ?? first ?? null;\n\tconst sizeCss = size ? typstLengthCss(size.node, call.source) : null;"
  },
  {
    "id": "typst.word-toolbar-7",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/toolbar/TypstToolbar.svelte",
    "search": "\t// hold, nothing more. Math goes through MathLive (the math nodes hold LaTeX, the serializer\n\t// round-trips it to typst); a focused mathfield swaps in the shared MathToolbar.\n\timport { tip } from '$lib/components/tooltip.svelte';\n\timport { Bold, Italic, Underline, Code, List, ListOrdered, Link as LinkIcon, Quote, Minus, BoxSelect } from '@lucide/svelte';\n\timport { selectParentNode, toggleMark } from 'prosemirror-commands';\n\timport { createWrapInListCommand } from 'prosemirror-flat-list';\n\timport type { EditorState, Transaction } from 'prosemirror-state';",
    "replace": "\t// hold, nothing more. Math goes through MathLive (the math nodes hold LaTeX, the serializer\n\t// round-trips it to typst); a focused mathfield swaps in the shared MathToolbar.\n\timport { tip } from '$lib/components/tooltip.svelte';\n\timport {\n\t\tBold,\n\t\tItalic,\n\t\tUnderline,\n\t\tCode,\n\t\tList,\n\t\tListOrdered,\n\t\tLink as LinkIcon,\n\t\tQuote,\n\t\tMinus,\n\t\tBoxSelect,\n\t\tStrikethrough,\n\t\tAlignLeft,\n\t\tAlignCenter,\n\t\tAlignRight,\n\t\tRemoveFormatting\n\t} from '@lucide/svelte';\n\timport TextSettings from './TextSettings.svelte';\n\timport { activeAlignment, clearTextFormatting, setAlignment, strikeIsActive, toggleStrike } from './formatting';\n\timport { selectParentNode, toggleMark } from 'prosemirror-commands';\n\timport { createWrapInListCommand } from 'prosemirror-flat-list';\n\timport type { EditorState, Transaction } from 'prosemirror-state';"
  },
  {
    "id": "typst.word-toolbar-8",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/toolbar/TypstToolbar.svelte",
    "search": "\t}\n\t// keep the caret in the editor when the toolbar chrome itself is clicked\n\tfunction preventEditorFocusLoss(e: MouseEvent) {\n\t\te.preventDefault();\n\t}\n\n\tlet active = $state<{ strong?: boolean; em?: boolean; code?: boolean; link?: boolean; u?: boolean; sup?: boolean; sub?: boolean }>({});\n\tlet activeTextColor = $state<string | null>(null);\n\tlet activeHighlightColor = $state<string | null>(null);\n\t$effect(() => {",
    "replace": "\t}\n\t// keep the caret in the editor when the toolbar chrome itself is clicked\n\tfunction preventEditorFocusLoss(e: MouseEvent) {\n\t\t// Native font/size fields need focus; ProseMirror keeps its selection while they are edited.\n\t\tif ((e.target as HTMLElement).closest('input, select')) return;\n\t\te.preventDefault();\n\t}\n\n\tlet active = $state<{ strong?: boolean; em?: boolean; code?: boolean; link?: boolean; u?: boolean; sup?: boolean; sub?: boolean }>({});\n\tconst strike = $derived(editorViewStore.current ? strikeIsActive(editorViewStore.current.state) : false);\n\tconst alignment = $derived(editorViewStore.current ? activeAlignment(editorViewStore.current.state) : '');\n\tlet activeTextColor = $state<string | null>(null);\n\tlet activeHighlightColor = $state<string | null>(null);\n\t$effect(() => {"
  },
  {
    "id": "typst.word-toolbar-9",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/toolbar/TypstToolbar.svelte",
    "search": "\n{#snippet iconButton(label: string, isActive: boolean, cmd: Cmd, IconComp: typeof Bold, iconClass = 'h-5 w-5')}\n\t<div class={`toolbarButton ${isActive ? 'preset-tonal-primary' : 'hover:preset-tonal'}`}>\n\t\t<button onclick={keepEditorFocus(cmd)} class=\"flex items-center p-1\" aria-label={label} use:tip={label}>\n\t\t\t<IconComp class={iconClass} />\n\t\t</button>\n\t</div>",
    "replace": "\n{#snippet iconButton(label: string, isActive: boolean, cmd: Cmd, IconComp: typeof Bold, iconClass = 'h-5 w-5')}\n\t<div class={`toolbarButton ${isActive ? 'preset-tonal-primary' : 'hover:preset-tonal'}`}>\n\t\t<button onclick={keepEditorFocus(cmd)} class=\"flex items-center p-1\" aria-label={label} aria-pressed={isActive} use:tip={label}>\n\t\t\t<IconComp class={iconClass} />\n\t\t</button>\n\t</div>"
  },
  {
    "id": "typst.word-toolbar-10",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/toolbar/TypstToolbar.svelte",
    "search": "\t\t\t\t\t\t'h-5 w-5 translate-y-[1.5px]'\n\t\t\t\t\t)}\n\t\t\t\t{/snippet}\n\t\t\t\t{#snippet tb_supsub()}\n\t\t\t\t\t<div class=\"flex\">\n\t\t\t\t\t\t<SupSubDropdown",
    "replace": "\t\t\t\t\t\t'h-5 w-5 translate-y-[1.5px]'\n\t\t\t\t\t)}\n\t\t\t\t{/snippet}\n\t\t\t\t{#snippet tb_textsettings()}<TextSettings />{/snippet}\n\t\t\t\t{#snippet tb_strike()}\n\t\t\t\t\t{@render iconButton(m.typ_toolbar_strike(), strike, toggleStrike, Strikethrough)}\n\t\t\t\t{/snippet}\n\t\t\t\t{#snippet tb_clear()}\n\t\t\t\t\t{@render iconButton(m.typ_toolbar_clear(), false, clearTextFormatting, RemoveFormatting)}\n\t\t\t\t{/snippet}\n\t\t\t\t{#snippet tb_alignment()}\n\t\t\t\t\t<div class=\"flex shrink-0 items-center gap-1\">\n\t\t\t\t\t\t{@render iconButton(m.typ_toolbar_left(), alignment === 'left', setAlignment('left'), AlignLeft)}\n\t\t\t\t\t\t{@render iconButton(m.typ_toolbar_center(), alignment === 'center', setAlignment('center'), AlignCenter)}\n\t\t\t\t\t\t{@render iconButton(m.typ_toolbar_right(), alignment === 'right', setAlignment('right'), AlignRight)}\n\t\t\t\t\t</div>\n\t\t\t\t{/snippet}\n\t\t\t\t{#snippet tb_supsub()}\n\t\t\t\t\t<div class=\"flex\">\n\t\t\t\t\t\t<SupSubDropdown"
  },
  {
    "id": "typst.word-toolbar-11",
    "why": "Word-like text formatting controls while preserving Typst styles and the editor selection.",
    "file": "apps/texpile-editor/src/lib/languages/typst/visual/toolbar/TypstToolbar.svelte",
    "search": "\t\t\t\t\tmenuLabel={m.toolbar_more_actions_aria()}\n\t\t\t\t\titems={[\n\t\t\t\t\t\t{ id: 'heading', render: tb_heading },\n\t\t\t\t\t\t{ id: 'bold', render: tb_bold },\n\t\t\t\t\t\t{ id: 'italic', render: tb_italic },\n\t\t\t\t\t\t{ id: 'underline', render: tb_underline },\n\t\t\t\t\t\t{ id: 'supsub', render: tb_supsub },\n\t\t\t\t\t\t{ id: 'textcolor', render: tb_textcolor },\n\t\t\t\t\t\t{ id: 'highlight', render: tb_highlight },",
    "replace": "\t\t\t\t\tmenuLabel={m.toolbar_more_actions_aria()}\n\t\t\t\t\titems={[\n\t\t\t\t\t\t{ id: 'heading', render: tb_heading },\n\t\t\t\t\t\t{ id: 'textsettings', render: tb_textsettings },\n\t\t\t\t\t\t{ id: 'bold', render: tb_bold },\n\t\t\t\t\t\t{ id: 'italic', render: tb_italic },\n\t\t\t\t\t\t{ id: 'underline', render: tb_underline },\n\t\t\t\t\t\t{ id: 'strike', render: tb_strike },\n\t\t\t\t\t\t{ id: 'clear', render: tb_clear },\n\t\t\t\t\t\t{ id: 'alignment', render: tb_alignment },\n\t\t\t\t\t\t{ id: 'supsub', render: tb_supsub },\n\t\t\t\t\t\t{ id: 'textcolor', render: tb_textcolor },\n\t\t\t\t\t\t{ id: 'highlight', render: tb_highlight },"
  },
  // ---------- 品牌与语言 ----------
  {
    id: "brand.window-title",
    why: "窗口标题里的产品名：Texpile → Typwriter",
    file: `${APP}/views/workspace/WorkspaceView.svelte`,
    search: "${basename(workspaceRoot.current)} - Texpile`",
    replace: "${basename(workspaceRoot.current)} - Typwriter`"
  },
  {
    id: "i18n.default-locale",
    why: "新装默认简体中文",
    file: `${APP}/lib/settings.ts`,
    search: "uiLocale: 'en',",
    replace: "uiLocale: 'zh-Hans',"
  },

  // ---------- 宿主桥接（web 版必需） ----------
  {
    id: "bridge.file-url",
    why: "texfile:// 换成同源 HTTP 路由（web 宿主没有自定义协议）",
    file: `${APP}/lib/workspace/fileSystem.ts`,
    search: "return `texfile://local/?path=${encodeURIComponent(path)}`;",
    replace: "return `/typwriter/api/file?path=${encodeURIComponent(path)}`;"
  },

  // ---------- 可视化图片与表格 ----------
  {
    id: "image.upload-error-message",
    why: "图片上传失败后清理当前占位并向用户显示原因",
    file: `${APP}/lib/editor/visual/extensions/image/imagepluginutils.ts`,
    search: "export type ImageUploadReturn = { url: string; alt?: string };\n\nexport function startImageUploadFn(",
    replace: `export type ImageUploadReturn = { url: string; alt?: string };

function reportUploadError(view: EditorView, id: object, error: unknown) {
	if (view.isDestroyed) return;
	const removeMeta: RemoveImagePlaceholder = { type: 'remove', id };
	view.dispatch(view.state.tr.setMeta(imagePluginKey, removeMeta));
	const reason = error instanceof Error ? error.message : String(error);
	toaster.error({ title: m.image_save_failed({ reason }), duration: 6000 });
}

export function startImageUploadFn(`
  },
  {
    id: "image.upload-error-i18n",
    why: "复用图片保存失败的本地化提示",
    file: `${APP}/lib/editor/visual/extensions/image/imagepluginutils.ts`,
    search: "import type { Schema } from 'prosemirror-model';\nimport { generateLabel } from '$lib/editor/visual/label';",
    replace: "import type { Schema } from 'prosemirror-model';\nimport { m } from '$lib/paraglide/messages';\nimport { toaster } from '$lib/modals/toaster-svelte';\nimport { generateLabel } from '$lib/editor/visual/label';"
  },
  {
    id: "image.upload-error-callback",
    why: "异步图片上传失败时使用当前事务，不重复提交原来的选择区删除",
    file: `${APP}/lib/editor/visual/extensions/image/imagepluginutils.ts`,
    search: `\t\t() => {
\t\t\tconst removeMeta: RemoveImagePlaceholder = { type: 'remove', id };
\t\t\tview.dispatch(tr.setMeta(imagePluginKey, removeMeta));
\t\t}`,
    replace: "\t\t(error) => reportUploadError(view, id, error)"
  },
  {
    id: "image.upload-function-error",
    why: "函数式上传失败也清理当前占位并显示提示",
    file: `${APP}/lib/editor/visual/extensions/image/imagepluginutils.ts`,
    search: `\t\t.catch((reason) => {
\t\t\tconst removeMeta: RemoveImagePlaceholder = { type: 'remove', id };
\t\t\tview.dispatch(tr.setMeta(imagePluginKey, removeMeta));
\t\t\tthrow reason;
\t\t});`,
    replace: `\t\t.catch((reason) => {
\t\t\treportUploadError(view, id, reason);
\t\t\tthrow reason;
\t\t});`
  },
  {
    id: "table.delete-wrapper-command",
    why: "删除带标题的表格时同时移除表格和标题所在的包装节点",
    file: `${APP}/lib/editor/visual/extensions/table/wholeTableEdits.ts`,
    search: "import { Plugin, TextSelection } from 'prosemirror-state';",
    replace: `import { Plugin, TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import { deleteTable, findTable } from 'prosemirror-tables';`
  },
  {
    id: "table.delete-wrapper-range",
    why: "右键删除与块删除对同一个表格对象生效",
    file: `${APP}/lib/editor/visual/extensions/table/wholeTableEdits.ts`,
    search: "return sel instanceof TextSelection ? acrossTables(view.state.doc, sel.from, sel.to) : null;\n}\n\nexport const wholeTableEdits = new Plugin({",
    replace: `return sel instanceof TextSelection ? acrossTables(view.state.doc, sel.from, sel.to) : null;
}

export function deleteWholeTable(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
\tconst table = findTable(state.selection.$anchor);
\tif (!table) return false;
\tconst $beforeTable = state.doc.resolve(table.pos);
\tif ($beforeTable.parent.type.name !== 'table_wrapper') return deleteTable(state, dispatch);
\tdispatch?.(state.tr.delete($beforeTable.before(), $beforeTable.after()).scrollIntoView());
\treturn true;
}

export const wholeTableEdits = new Plugin({`
  },
  {
    id: "table.delete-wrapper-menu-import",
    why: "右键菜单使用包含表题的表格删除命令",
    file: `${APP}/lib/editor/visual/contextMenu/contextMenuItems.ts`,
    search: `\tdeleteTable,
\tmergeCells,
\tsplitCell
} from 'prosemirror-tables';`,
    replace: `\tmergeCells,
\tsplitCell
} from 'prosemirror-tables';
import { deleteWholeTable } from '$lib/editor/visual/extensions/table/wholeTableEdits';
import { typstColumnCommands } from '$lib/languages/typst/visual/table/tableStructure';`
  },
  {
    id: "table.delete-wrapper-menu-action",
    why: "右键删除移除网格、表题和标签",
    file: `${APP}/lib/editor/visual/contextMenu/contextMenuItems.ts`,
    search: "deleteTable(state, dispatch);",
    replace: "deleteWholeTable(state, dispatch);"
  },
  {
    id: "typst.table-menu-column-commands",
    why: "Typst 右键列操作保留原有列宽",
    file: `${APP}/lib/editor/visual/contextMenu/contextMenuItems.ts`,
    search: "const cellMerging = dialect !== 'markdown';\n\treturn [",
    replace: "const cellMerging = dialect !== 'markdown';\n\tconst columnCommands = dialect === 'typst' ? typstColumnCommands : { addColumnBefore, addColumnAfter, deleteColumn };\n\treturn ["
  },
  ...["addColumnBefore", "addColumnAfter", "deleteColumn"].map((command) => ({
    id: `typst.table-menu-${command}`,
    why: "按文档方言执行列操作",
    file: `${APP}/lib/editor/visual/contextMenu/contextMenuItems.ts`,
    search: `\t\t\t\t${command}(state, dispatch);`,
    replace: `\t\t\t\tcolumnCommands.${command}(state, dispatch);`
  })),

  // ---------- 代理（DSH） ----------
  {
    id: "agent.panel-presets",
    why: "把 dsh 加进 Agent 面板的预设清单",
    file: `${APP}/lib/ai/agentPanel/agentNames.ts`,
    search: "export const PANEL_PRESETS: PresetPanelAgent[] = ['codex', 'claude', 'opencode', 'copilot', 'gemini'];",
    replace: "export const PANEL_PRESETS: PresetPanelAgent[] = ['dsh', 'codex', 'claude', 'opencode', 'copilot', 'gemini'];"
  },
  {
    id: "agent.panel-type",
    why: "PanelAgent 联合类型加 dsh",
    file: `${APP}/lib/ai/agentPanel/agentPanel.types.ts`,
    search: "export type PanelAgent = 'codex' | 'claude' | 'opencode' | 'copilot' | 'gemini' | 'custom';",
    replace: "export type PanelAgent = 'codex' | 'claude' | 'opencode' | 'copilot' | 'gemini' | 'dsh' | 'custom';"
  },
  {
    id: "agent.refine-presets",
    why: "润色代理预设加 dsh",
    file: `${APP}/lib/ai/selectionRefiner.ts`,
    search: "export const PRESET_AGENTS: PresetAgent[] = ['claude', 'codex', 'agy'];",
    replace: "export const PRESET_AGENTS: PresetAgent[] = ['dsh', 'claude', 'codex', 'agy'];"
  },
  {
    id: "agent.refine-type",
    why: "PresetAgent 联合类型加 dsh",
    file: `${APP}/lib/ai/selectionRefiner.ts`,
    search: "export type PresetAgent = 'claude' | 'codex' | 'agy';",
    replace: "export type PresetAgent = 'claude' | 'codex' | 'agy' | 'dsh';"
  },

  // ---------- 本机 ACP ----------
  {
    "id": "agent.local-acp-browser-bridge",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/acpBridge.ts",
    "search": "\tonEvent(cb: (event: AcpEvent) => void): () => void;\n};\n\nexport function acpBridge(): AcpBridge | undefined {",
    "replace": "\tonEvent(cb: (event: AcpEvent) => void): () => void;\n};\n\nexport function localAcpBridge(): AcpBridge | undefined {\n\treturn (globalThis as { texpileLocalAcp?: AcpBridge }).texpileLocalAcp;\n}\n\nexport function acpBridge(): AcpBridge | undefined {"
  },
  {
    "id": "agent.local-acp-start-result",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentPanel.types.ts",
    "search": "export type TurnChange = { path: string; kind: ChangedFile['change']; before: string | null };\nexport type PromptResult = { ok: boolean; stopReason?: string; error?: string; changes: TurnChange[] };\nexport type StartResult = { ok: true; agent: PanelAgent } | { ok: false; reason: 'no-folder' | 'unset' | 'missing'; program?: string };",
    "replace": "export type TurnChange = { path: string; kind: ChangedFile['change']; before: string | null };\nexport type PromptResult = { ok: boolean; stopReason?: string; error?: string; changes: TurnChange[] };\nexport type StartResult =\n\t| { ok: true; agent: PanelAgent }\n\t| { ok: false; reason: 'no-folder' | 'unset' | 'missing' | 'failed' | 'signed-out'; program?: string; detail?: string };"
  },
  {
    "id": "agent.local-acp-import",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "// it is not showing, and the conversation has to outlive that\nimport { untrack } from 'svelte';\nimport { acpBridge, type AcpBridge } from './acpBridge';\nimport { nativeSessionBridge } from './nativeBridge';\nimport { applyUpdate, availableCommands, configOptions, contextUsage, itemId, joinTextChunk, toolTitle } from './agentItems';",
    "replace": "// it is not showing, and the conversation has to outlive that\nimport { untrack } from 'svelte';\nimport { acpBridge, localAcpBridge, type AcpBridge } from './acpBridge';\nimport { nativeSessionBridge } from './nativeBridge';\nimport { applyUpdate, availableCommands, configOptions, contextUsage, itemId, joinTextChunk, toolTitle } from './agentItems';"
  },
  {
    "id": "agent.local-acp-provider-state",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\tchat = $state<string | null>(null);\n\tusage = $state<ContextUsage | null>(null);\n\tprivate unsubscribe: (() => void) | null = null;\n\t/** bumped by each start and close, so what a turn of an earlier conversation brings back goes nowhere */",
    "replace": "\tchat = $state<string | null>(null);\n\tusage = $state<ContextUsage | null>(null);\n\tprovider = $state<'dsh' | 'custom'>('dsh');\n\tprivate activeBridge: AcpBridge | undefined;\n\tprivate unsubscribe: (() => void) | null = null;\n\t/** bumped by each start and close, so what a turn of an earlier conversation brings back goes nowhere */"
  },
  {
    "id": "agent.local-acp-provider-switch",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\tconstructor(private bridge: () => AcpBridge | undefined = () => nativeSessionBridge() ?? acpBridge()) {}\n\n\tasync start(root: string, opts?: { fresh?: boolean }): Promise<void> {\n\t\tconst bridge = this.bridge();\n\t\tif (!bridge) return;\n\t\tthis.unsubscribe ??= bridge.onEvent((e) => this.receive(e));\n\t\tconst conversation = ++this.conversation;\n\t\tthis.discardText();\n\t\tthis.root = root;",
    "replace": "\tconstructor(private bridge: () => AcpBridge | undefined = () => nativeSessionBridge() ?? acpBridge()) {}\n\n\tasync selectProvider(provider: 'dsh' | 'custom'): Promise<void> {\n\t\tif (provider === this.provider || (provider === 'custom' && !localAcpBridge())) return;\n\t\tthis.provider = provider;\n\t\tif (this.root) await this.start(this.root);\n\t}\n\n\tasync start(root: string, opts?: { fresh?: boolean }): Promise<void> {\n\t\tconst bridge = this.provider === 'custom' ? localAcpBridge() : this.bridge();\n\t\tif (!bridge) return;\n\t\tconst conversation = ++this.conversation;\n\t\tif (bridge !== this.activeBridge) {\n\t\t\tthis.unsubscribe?.();\n\t\t\tthis.activeBridge?.close();\n\t\t\tthis.activeBridge = bridge;\n\t\t\tthis.unsubscribe = bridge.onEvent((e) => this.receive(e));\n\t\t}\n\t\tthis.discardText();\n\t\tthis.root = root;"
  },
  {
    "id": "agent.local-acp-provider-start",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\t\t// 先解析代理工作区：默认论文文件夹，设置里 custom 且目录有效时用自定义目录。\n\t\t// 会话用这个目录对应的 DSH Workspace 创建，DSH 侧栏才能看到。\n\t\tconst workspace = await resolveAgentWorkspace(root);\n\t\tthis.agentWorkspace = workspace.path;\n\t\tthis.agentWorkspaceNote = workspace.fallback ? (workspace.reason ?? '') : '';\n\t\tconst r = await bridge.start({ ...opts, cwd: workspace.path });\n\t\tif (conversation !== this.conversation) return;\n\t\tif (r.ok) this.agent = r.agent;\n\t\telse {\n\t\t\tthis.state = r.reason;\n\t\t\tthis.program = r.program ?? '';\n\t\t}\n\t}",
    "replace": "\t\t// 先解析代理工作区：默认论文文件夹，设置里 custom 且目录有效时用自定义目录。\n\t\t// 会话用这个目录对应的 DSH Workspace 创建，DSH 侧栏才能看到。\n\t\tconst workspace = this.provider === 'custom' ? { path: root, fallback: false, reason: '' } : await resolveAgentWorkspace(root);\n\t\tif (conversation !== this.conversation) return;\n\t\tthis.agentWorkspace = workspace.path;\n\t\tthis.agentWorkspaceNote = workspace.fallback ? (workspace.reason ?? '') : '';\n\t\ttry {\n\t\t\tconst r = await bridge.start({ ...opts, cwd: workspace.path });\n\t\t\tif (conversation !== this.conversation) return;\n\t\t\tif (r.ok) this.agent = r.agent;\n\t\t\telse {\n\t\t\t\tthis.state = r.reason;\n\t\t\t\tthis.program = r.program ?? '';\n\t\t\t\tif (r.detail) this.detail = r.detail;\n\t\t\t}\n\t\t} catch (error) {\n\t\t\tif (conversation !== this.conversation) return;\n\t\t\tthis.state = 'failed';\n\t\t\tthis.detail = String(error);\n\t\t}\n\t}"
  },
  {
    "id": "agent.local-acp-turn-route",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\n\tasync send(text: string, attached: Attached[], images: PastedImage[] = []): Promise<void> {\n\t\tconst bridge = this.bridge();\n\t\tif (!bridge || this.state !== 'ready' || (!text.trim() && !images.length && !attached.length)) return;\n\t\tconst conversation = this.conversation;",
    "replace": "\n\tasync send(text: string, attached: Attached[], images: PastedImage[] = []): Promise<void> {\n\t\tconst bridge = this.activeBridge;\n\t\tif (!bridge || this.state !== 'ready' || (!text.trim() && !images.length && !attached.length)) return;\n\t\tconst conversation = this.conversation;"
  },
  {
    "id": "agent.local-acp-controls-route",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\t\tthis.flushText();\n\t\tthis.stopAsked = true;\n\t\tthis.bridge()?.cancel();\n\t}\n\n\tanswer(id: string, optionId: string | null): void {\n\t\tthis.bridge()?.answer(id, optionId);\n\t}\n\n\tsetConfig(id: string, value: string): void {\n\t\tthis.config = this.config.map((o) => (o.id === id ? { ...o, currentValue: value } : o));\n\t\tvoid this.bridge()?.setConfig(id, value);\n\t}\n\n\tasync listChats(): Promise<void> {\n\t\tconst bridge = this.bridge();\n\t\tif (!bridge) return;\n\t\tconst conversation = this.conversation;",
    "replace": "\t\tthis.flushText();\n\t\tthis.stopAsked = true;\n\t\tthis.activeBridge?.cancel();\n\t}\n\n\tanswer(id: string, optionId: string | null): void {\n\t\tthis.activeBridge?.answer(id, optionId);\n\t}\n\n\tsetConfig(id: string, value: string): void {\n\t\tthis.config = this.config.map((o) => (o.id === id ? { ...o, currentValue: value } : o));\n\t\tvoid this.activeBridge?.setConfig(id, value);\n\t}\n\n\tasync listChats(): Promise<void> {\n\t\tconst bridge = this.activeBridge;\n\t\tif (!bridge) return;\n\t\tconst conversation = this.conversation;"
  },
  {
    "id": "agent.local-acp-history-route",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\t/** an earlier chat, which the agent replays into the panel */\n\tasync openChat(id: string): Promise<void> {\n\t\tconst bridge = this.bridge();\n\t\tif (!bridge || this.state !== 'ready' || id === this.chat) return;\n\t\tconst conversation = ++this.conversation;",
    "replace": "\t/** an earlier chat, which the agent replays into the panel */\n\tasync openChat(id: string): Promise<void> {\n\t\tconst bridge = this.activeBridge;\n\t\tif (!bridge || this.state !== 'ready' || id === this.chat) return;\n\t\tconst conversation = ++this.conversation;"
  },
  {
    "id": "agent.local-acp-provider-close",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\tclose(): void {\n\t\tthis.discardText();\n\t\tthis.bridge()?.close();\n\t\tthis.conversation += 1;\n\t\tthis.root = null;",
    "replace": "\tclose(): void {\n\t\tthis.discardText();\n\t\tthis.unsubscribe?.();\n\t\tthis.unsubscribe = null;\n\t\tthis.activeBridge?.close();\n\t\tthis.activeBridge = undefined;\n\t\tthis.conversation += 1;\n\t\tthis.root = null;"
  },
  {
    "id": "agent.local-acp-stale-agent",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "\tconst root = agentSession.root;\n\tconst ticked = settings.current.agentPanelAgents;\n\tconst unticked = !!ticked && !!agentSession.agent && !ticked.includes(agentSession.agent);\n\treturn !!root && (panelTabOff() || unticked || agentUnavailable() !== null || root !== workspaceRoot.current);\n}",
    "replace": "\tconst root = agentSession.root;\n\tconst ticked = settings.current.agentPanelAgents;\n\tconst unticked = agentSession.provider !== 'custom' && !!ticked && !!agentSession.agent && !ticked.includes(agentSession.agent);\n\treturn !!root && (panelTabOff() || unticked || agentUnavailable() !== null || root !== workspaceRoot.current);\n}"
  },
  {
    "id": "agent.local-acp-agent-label",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/agentSession.svelte.ts",
    "search": "/** the agent the tab names: the one running, else the one chosen */\nexport function shownAgent(): PanelAgent | '' {\n\treturn agentSession.agent ?? settings.current.agentPanel ?? '';\n}\n",
    "replace": "/** the agent the tab names: the one running, else the one chosen */\nexport function shownAgent(): PanelAgent | '' {\n\treturn agentSession.agent ?? (agentSession.provider === 'custom' ? 'custom' : (settings.current.agentPanel ?? ''));\n}\n"
  },
  {
    "id": "agent.local-acp-selector-import",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPane.svelte",
    "search": "\timport { agentUnavailable } from '../agentAvailability';\n\timport { agentLabel } from '../agentNames';\n\timport { tip } from '$lib/components/tooltip.svelte';\n",
    "replace": "\timport { agentUnavailable } from '../agentAvailability';\n\timport { agentLabel } from '../agentNames';\n\timport { localAcpBridge } from '../acpBridge';\n\timport { m } from '$lib/paraglide/messages';\n\timport { tip } from '$lib/components/tooltip.svelte';\n"
  },
  {
    "id": "agent.local-acp-provider-selector",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPane.svelte",
    "search": "\t\t\t{#if agentName}\n\t\t\t\t<p class=\"text-muted truncate text-xs leading-4\">{agentName}</p>\n\t\t\t{/if}\n\t\t</div>\n\t\t{#if agentSession.history}\n\t\t\t<!-- 开新对话就放在历史入口旁边：真建一条全新会话，当前会话保留在 DSH 侧栏 -->",
    "replace": "\t\t\t{#if !blocked && localAcpBridge()}\n\t\t\t\t<select\n\t\t\t\t\tclass=\"text-muted block max-w-full truncate bg-transparent text-xs leading-4\"\n\t\t\t\t\taria-label={m.agent_panel_choose()}\n\t\t\t\t\tvalue={agentSession.provider}\n\t\t\t\t\tdisabled={agentSession.state === 'starting' || agentSession.state === 'working'}\n\t\t\t\t\tonchange={(event) => void agentSession.selectProvider(event.currentTarget.value === 'custom' ? 'custom' : 'dsh')}\n\t\t\t\t>\n\t\t\t\t\t<option value=\"dsh\">{agentLabel('dsh')}</option>\n\t\t\t\t\t<option value=\"custom\">{agentSession.provider === 'custom' && agentSession.name ? agentSession.name : 'Local ACP'}</option>\n\t\t\t\t</select>\n\t\t\t{:else if agentName}\n\t\t\t\t<p class=\"text-muted truncate text-xs leading-4\">{agentName}</p>\n\t\t\t{/if}\n\t\t</div>\n\t\t{#if agentSession.history || agentSession.provider === 'custom'}"
  },
  {
    "id": "agent.local-acp-prompt-provider",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPanel.svelte",
    "search": "\t\t\t<AgentPromptBox\n\t\t\t\t{agent}\n\t\t\t\tworking={agentSession.state === 'working'}\n\t\t\t\tfile={activeFilePath.current}",
    "replace": "\t\t\t<AgentPromptBox\n\t\t\t\t{agent}\n\t\t\t\tlocalAcp={agentSession.provider === 'custom'}\n\t\t\t\tworking={agentSession.state === 'working'}\n\t\t\t\tfile={activeFilePath.current}"
  },
  {
    "id": "agent.local-acp-prompt-props",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\ttype Props = {\n\t\tagent: string;\n\t\tworking: boolean;\n\t\tfile: string | null;",
    "replace": "\ttype Props = {\n\t\tagent: string;\n\t\tlocalAcp: boolean;\n\t\tworking: boolean;\n\t\tfile: string | null;"
  },
  {
    "id": "agent.local-acp-native-model",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\n\t$effect(() => {\n\t\tif (nativeSession?.modelCatalog) {\n\t\t\tvoid nativeSession",
    "replace": "\n\t$effect(() => {\n\t\tif (props.localAcp) return;\n\t\tif (nativeSession?.modelCatalog) {\n\t\t\tvoid nativeSession"
  },
  {
    "id": "agent.local-acp-native-permission",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\tconst permGroups = $derived.by(() => [{ label: '权限（新对话生效）', options: permissionOptions() }]);\n\t$effect(() => {\n\t\tloadPermission();\n\t});\n\tfunction applyPermission(preset: string): void {\n\t\tselectPermission(preset);\n\t}",
    "replace": "\tconst permGroups = $derived.by(() => [{ label: '权限（新对话生效）', options: permissionOptions() }]);\n\t$effect(() => {\n\t\tif (!props.localAcp) loadPermission();\n\t});"
  },
  {
    "id": "agent.local-acp-native-permission-select",
    "why": "Call the native permission selector directly.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "<MenuDropdown groups={permGroups} placement=\"bottom-start\" onSelect={(v) => applyPermission(String(v))}>",
    "replace": "<MenuDropdown groups={permGroups} placement=\"bottom-start\" onSelect={(v) => selectPermission(String(v))}>"
  },
  {
    "id": "agent.local-acp-native-toolbar",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\t\t\t\t\tonAttachFile={() => (detached = null)}\n\t\t\t\t/>\n\t\t\t\t{#if modelData && modelGroups.length}\n\t\t\t\t\t<!-- 模型 / 思考强度：写 DSH 的默认模型选择（settings.json），新对话起生效 -->\n\t\t\t\t\t<MenuDropdown",
    "replace": "\t\t\t\t\tonAttachFile={() => (detached = null)}\n\t\t\t\t/>\n\t\t\t\t{#if !props.localAcp && modelData && modelGroups.length}\n\t\t\t\t\t<!-- 模型 / 思考强度：写 DSH 的默认模型选择（settings.json），新对话起生效 -->\n\t\t\t\t\t<MenuDropdown"
  },
  {
    "id": "agent.local-acp-native-dialog",
    "why": "Route the opt-in local ACP provider independently of native DSH.",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\t</div>\n\t{#if images.refused}<p class=\"text-muted mt-1 px-1 text-xs\">{m.agent_panel_no_images({ agent: props.agent })}</p>{/if}\n\t<PermissionConfirm />\n</div>",
    "replace": "\t</div>\n\t{#if images.refused}<p class=\"text-muted mt-1 px-1 text-xs\">{m.agent_panel_no_images({ agent: props.agent })}</p>{/if}\n\t{#if !props.localAcp}<PermissionConfirm />{/if}\n</div>"
  },

  {
    "id": "agent.local-acp-prefs-zh-Hans",
    "why": "Translate the Local ACP status and host configuration guide.",
    "file": "apps/texpile-editor/messages/zh-Hans.json",
    "search": "\t\"prefs_ai_agent_custom\": \"自定义命令\",\n",
    "replace": "\t\"prefs_ai_agent_custom\": \"自定义命令\",\n\t\"prefs_local_acp\": \"本地 ACP\",\n\t\"prefs_local_acp_note\": \"在运行 DSH 的主机上配置代理，供 AGENT 对话使用。\",\n\t\"prefs_local_acp_configured\": \"已配置\",\n\t\"prefs_local_acp_unconfigured\": \"未配置\",\n\t\"prefs_local_acp_guide\": \"查看配置说明\",\n\t\"prefs_local_acp_guide_title\": \"本地 ACP 配置说明\",\n\t\"prefs_local_acp_install\": \"在运行 DSH 的主机上安装支持 ACP v1（stdio）的代理，并按该代理的说明登录。\",\n\t\"prefs_local_acp_env\": \"在启动 DSH 前设置环境变量 {variable}。填写 JSON 数组：第一项是可执行文件的绝对路径，后续项是参数。Windows 请使用 .exe 路径。\",\n\t\"prefs_local_acp_restart\": \"完全退出并重启 DSH，打开论文目录，在 AGENT 对话顶部选择 Local ACP。要停用，请删除环境变量并重启 DSH。\",\n\t\"prefs_local_acp_security\": \"代理以宿主账号运行，论文目录不是沙箱。只使用信任的代理，不要将凭证放进启动参数。\",\n"
  },
  {
    "id": "agent.local-acp-prefs-zh-Hant",
    "why": "Translate the Local ACP status and host configuration guide.",
    "file": "apps/texpile-editor/messages/zh-Hant.json",
    "search": "\t\"prefs_ai_agent_custom\": \"自訂指令\",\n",
    "replace": "\t\"prefs_ai_agent_custom\": \"自訂指令\",\n\t\"prefs_local_acp\": \"本機 ACP\",\n\t\"prefs_local_acp_note\": \"在執行 DSH 的主機上設定代理，供 AGENT 對話使用。\",\n\t\"prefs_local_acp_configured\": \"已設定\",\n\t\"prefs_local_acp_unconfigured\": \"未設定\",\n\t\"prefs_local_acp_guide\": \"查看設定說明\",\n\t\"prefs_local_acp_guide_title\": \"本機 ACP 設定說明\",\n\t\"prefs_local_acp_install\": \"在執行 DSH 的主機上安裝支援 ACP v1（stdio）的代理，並依代理的說明登入。\",\n\t\"prefs_local_acp_env\": \"啟動 DSH 前設定環境變數 {variable}。填入 JSON 陣列：第一項是執行檔的絕對路徑，之後是引數。Windows 請使用 .exe 路徑。\",\n\t\"prefs_local_acp_restart\": \"完全結束並重新啟動 DSH，開啟論文資料夾，在 AGENT 對話頂端選取 Local ACP。若要停用，請移除環境變數並重新啟動 DSH。\",\n\t\"prefs_local_acp_security\": \"代理以主機帳號執行，論文資料夾不是沙箱。只使用信任的代理，不要將憑證放入啟動引數。\",\n"
  },
  {
    "id": "agent.local-acp-prefs-en",
    "why": "Translate the Local ACP status and host configuration guide.",
    "file": "apps/texpile-editor/messages/en.json",
    "search": "\t\"prefs_ai_agent_custom\": \"Custom command\",\n",
    "replace": "\t\"prefs_ai_agent_custom\": \"Custom command\",\n\t\"prefs_local_acp\": \"Local ACP\",\n\t\"prefs_local_acp_note\": \"Configure an agent on the DSH host for use in Agent chat.\",\n\t\"prefs_local_acp_configured\": \"Configured\",\n\t\"prefs_local_acp_unconfigured\": \"Not configured\",\n\t\"prefs_local_acp_guide\": \"View setup guide\",\n\t\"prefs_local_acp_guide_title\": \"Set up Local ACP\",\n\t\"prefs_local_acp_install\": \"Install an ACP v1 (stdio) agent on the machine running DSH and follow the agent’s sign-in instructions.\",\n\t\"prefs_local_acp_env\": \"Before starting DSH, set the {variable} environment variable to a JSON array. Put the absolute executable path first, followed by any arguments. On Windows, use an .exe path.\",\n\t\"prefs_local_acp_restart\": \"Fully quit and restart DSH, open the paper folder, then select Local ACP at the top of Agent chat. To disable it, remove the environment variable and restart DSH.\",\n\t\"prefs_local_acp_security\": \"The agent runs as the host user. The paper folder is not a sandbox. Use only agents you trust and keep credentials out of launch arguments.\",\n"
  },
  {
    "id": "agent.local-acp-prefs-de",
    "why": "Translate the Local ACP status and host configuration guide.",
    "file": "apps/texpile-editor/messages/de.json",
    "search": "\t\"prefs_ai_agent_custom\": \"Eigener Befehl\",\n",
    "replace": "\t\"prefs_ai_agent_custom\": \"Eigener Befehl\",\n\t\"prefs_local_acp\": \"Lokales ACP\",\n\t\"prefs_local_acp_note\": \"Richte auf dem DSH-Host einen Agenten für den Agenten-Chat ein.\",\n\t\"prefs_local_acp_configured\": \"Konfiguriert\",\n\t\"prefs_local_acp_unconfigured\": \"Nicht konfiguriert\",\n\t\"prefs_local_acp_guide\": \"Einrichtungsanleitung\",\n\t\"prefs_local_acp_guide_title\": \"Lokales ACP einrichten\",\n\t\"prefs_local_acp_install\": \"Installiere auf dem Rechner, auf dem DSH läuft, einen ACP-v1-Agenten (stdio) und folge dessen Anmeldeanleitung.\",\n\t\"prefs_local_acp_env\": \"Setze vor dem Start von DSH die Umgebungsvariable {variable} auf ein JSON-Array. An erster Stelle steht der absolute Programmpfad, danach folgen die Argumente. Verwende unter Windows einen .exe-Pfad.\",\n\t\"prefs_local_acp_restart\": \"Beende DSH vollständig und starte es neu. Öffne den Projektordner und wähle oben im Agenten-Chat Local ACP. Zum Deaktivieren entferne die Umgebungsvariable und starte DSH neu.\",\n\t\"prefs_local_acp_security\": \"Der Agent läuft mit deinem Benutzerkonto auf dem Host. Der Projektordner ist keine Sandbox. Verwende nur vertrauenswürdige Agenten und übergib keine Zugangsdaten als Startargumente.\",\n"
  },
  {
    "id": "agent.local-acp-prefs-pt-BR",
    "why": "Translate the Local ACP status and host configuration guide.",
    "file": "apps/texpile-editor/messages/pt-BR.json",
    "search": "\t\"prefs_ai_agent_custom\": \"Comando personalizado\",\n",
    "replace": "\t\"prefs_ai_agent_custom\": \"Comando personalizado\",\n\t\"prefs_local_acp\": \"ACP local\",\n\t\"prefs_local_acp_note\": \"Configure um agente na máquina que executa o DSH para uso no chat de agentes.\",\n\t\"prefs_local_acp_configured\": \"Configurado\",\n\t\"prefs_local_acp_unconfigured\": \"Não configurado\",\n\t\"prefs_local_acp_guide\": \"Ver guia de configuração\",\n\t\"prefs_local_acp_guide_title\": \"Configurar o ACP local\",\n\t\"prefs_local_acp_install\": \"Instale um agente ACP v1 (stdio) na máquina que executa o DSH e siga as instruções de login do agente.\",\n\t\"prefs_local_acp_env\": \"Antes de iniciar o DSH, defina a variável de ambiente {variable} como uma lista JSON. O primeiro item é o caminho absoluto do executável, seguido dos argumentos. No Windows, use o caminho de um arquivo .exe.\",\n\t\"prefs_local_acp_restart\": \"Feche completamente e reinicie o DSH, abra a pasta do artigo e selecione Local ACP no topo do chat. Para desativar, remova a variável de ambiente e reinicie o DSH.\",\n\t\"prefs_local_acp_security\": \"O agente é executado com a conta da máquina hospedeira. A pasta do artigo não é uma sandbox. Use apenas agentes confiáveis e não inclua credenciais nos argumentos de inicialização.\",\n"
  },

  {
    "id": "agent.local-acp-prefs-imports",
    "why": "Show the host-configured Local ACP status and setup guide in AI preferences.",
    "file": "apps/texpile-editor/src/lib/modals/window/PrefsAiPanel.svelte",
    "search": "\timport McpManager from './McpManager.svelte';\n\timport AgentPanelPrefs from '$lib/ai/agentPanel/ui/AgentPanelPrefs.svelte';\n\timport { setAiOff } from '$lib/ai/aiSwitch';\n\timport PrefsRow from './rows/PrefsRow.svelte';\n\timport { m } from '$lib/paraglide/messages';",
    "replace": "\timport McpManager from './McpManager.svelte';\n\timport AgentPanelPrefs from '$lib/ai/agentPanel/ui/AgentPanelPrefs.svelte';\n\timport { localAcpBridge } from '$lib/ai/agentPanel/acpBridge';\n\timport { setAiOff } from '$lib/ai/aiSwitch';\n\timport Modal from '../Modal.svelte';\n\timport PrefsRow from './rows/PrefsRow.svelte';\n\timport { m } from '$lib/paraglide/messages';"
  },
  {
    "id": "agent.local-acp-prefs-state",
    "why": "Show the host-configured Local ACP status and setup guide in AI preferences.",
    "file": "apps/texpile-editor/src/lib/modals/window/PrefsAiPanel.svelte",
    "search": "\t/** the instructions modal, stacked above Preferences */\n\tlet setupOpen = $state(false);\n\n\tfunction nativeMcp() {",
    "replace": "\t/** the instructions modal, stacked above Preferences */\n\tlet setupOpen = $state(false);\n\tlet localAcpHelpOpen = $state(false);\n\tconst localAcpConfigured = !!localAcpBridge();\n\tconst windowsAcpExample = String.raw`[\"C:\\\\path\\\\to\\\\agent.exe\"]`;\n\tconst unixAcpExample = '[\"/absolute/path/to/agent\"]';\n\n\tfunction nativeMcp() {"
  },
  {
    "id": "agent.local-acp-prefs-row",
    "why": "Show the host-configured Local ACP status and setup guide in AI preferences.",
    "file": "apps/texpile-editor/src/lib/modals/window/PrefsAiPanel.svelte",
    "search": "{/snippet}\n\n<!-- ===== 论文助手（DSH）的运行预设 ===== -->\n<div class=\"border-surface-200-800 border-b py-3\">",
    "replace": "{/snippet}\n\n<PrefsRow id=\"local-acp\" layout=\"block\">\n\t{#snippet children(row)}\n\t\t<div class=\"flex items-center justify-between gap-6\">\n\t\t\t<div class=\"min-w-0\">\n\t\t\t\t<div class=\"flex flex-wrap items-center gap-2\">\n\t\t\t\t\t<span class=\"text-sm font-medium\">{row.label()}</span>\n\t\t\t\t\t<span class=\"badge {localAcpConfigured ? 'preset-tonal-primary' : 'preset-tonal'} text-xs\">\n\t\t\t\t\t\t{localAcpConfigured ? m.prefs_local_acp_configured() : m.prefs_local_acp_unconfigured()}\n\t\t\t\t\t</span>\n\t\t\t\t</div>\n\t\t\t\t<p class=\"text-muted mt-1 text-xs\">{row.note?.()}</p>\n\t\t\t</div>\n\t\t\t<button type=\"button\" class=\"btn btn-xs preset-tonal shrink-0\" onclick={() => (localAcpHelpOpen = true)}>\n\t\t\t\t{m.prefs_local_acp_guide()}\n\t\t\t</button>\n\t\t</div>\n\t{/snippet}\n</PrefsRow>\n\n<Modal bind:open={localAcpHelpOpen} title={m.prefs_local_acp_guide_title()} z=\"z-1400\" card=\"max-h-full max-w-lg overflow-y-auto p-5\">\n\t<ol class=\"text-surface-800-200 list-decimal space-y-3 pl-5 text-sm\">\n\t\t<li>{m.prefs_local_acp_install()}</li>\n\t\t<li>\n\t\t\t{m.prefs_local_acp_env({ variable: 'TYPWRITER_LOCAL_ACP' })}\n\t\t\t<div class=\"bg-surface-200-800 mt-2 space-y-1 rounded-lg p-3 text-xs\">\n\t\t\t\t<p>Windows: <code class=\"break-all\">{windowsAcpExample}</code></p>\n\t\t\t\t<p>Linux / macOS: <code class=\"break-all\">{unixAcpExample}</code></p>\n\t\t\t</div>\n\t\t</li>\n\t\t<li>{m.prefs_local_acp_restart()}</li>\n\t</ol>\n\t<p class=\"text-muted mt-4 text-xs leading-relaxed\">{m.prefs_local_acp_security()}</p>\n</Modal>\n\n<!-- ===== 论文助手（DSH）的运行预设 ===== -->\n<div class=\"border-surface-200-800 border-b py-3\">"
  },
  {
    "id": "agent.local-acp-prefs-search",
    "why": "Show the host-configured Local ACP status and setup guide in AI preferences.",
    "file": "apps/texpile-editor/src/lib/modals/window/search/prefsRows.ts",
    "search": "\t{ id: 'check-updates', tab: 'startup', label: () => m.prefs_check_updates() },\n\n\t{ id: 'ai-off', tab: 'ai', label: () => m.prefs_ai_off(), note: () => m.prefs_ai_off_note() },\n\t{ id: 'mcp', tab: 'ai', label: () => m.prefs_mcp(), note: () => m.prefs_mcp_note() },",
    "replace": "\t{ id: 'check-updates', tab: 'startup', label: () => m.prefs_check_updates() },\n\n\t{ id: 'local-acp', tab: 'ai', label: () => m.prefs_local_acp(), note: () => m.prefs_local_acp_note() },\n\t{ id: 'ai-off', tab: 'ai', label: () => m.prefs_ai_off(), note: () => m.prefs_ai_off_note() },\n\t{ id: 'mcp', tab: 'ai', label: () => m.prefs_mcp(), note: () => m.prefs_mcp_note() },"
  },

  // ---------- 布局：横向三栏 ----------
  {
    id: "layout.columns3-type",
    why: "新增 columns3 布局（三栏）",
    file: `${APP}/lib/workspace/groups/layouts.ts`,
    search: "export type EditorLayout = 'one' | 'columns' | 'rows' | 'grid';",
    replace: "export type EditorLayout = 'one' | 'columns' | 'columns3' | 'rows' | 'grid';"
  },
  {
    id: "layout.columns3-list",
    why: "布局列表加 columns3",
    file: `${APP}/lib/workspace/groups/layouts.ts`,
    search: "export const LAYOUTS: EditorLayout[] = ['one', 'columns', 'rows', 'grid'];",
    replace: "export const LAYOUTS: EditorLayout[] = ['one', 'columns', 'columns3', 'rows', 'grid'];"
  },

  // ---------- Typst：视觉编辑器序列化 ----------
  {
    id: "typst.image-width-settings",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/types.ts`,
    search: "\tscaleImage: boolean;\n\tcreateState:",
    replace: "\tscaleImage: boolean;\n\tsourceWidth?: (node: PMNode, maxWidth: number, em: number) => number | undefined;\n\twriteResizeWidth?: (node: PMNode, fraction: number) => PMNode['attrs'];\n\tcreateState:"
  },
  {
    id: "typst.image-width-render",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/imageNodeView.ts`,
    search: "\t\t\t\t\tupdatedNode.attrs.width,\n\t\t\t\t\tupdatedNode.attrs.height,\n\t\t\t\t\tupdatedNode.attrs.maxWidth",
    replace: "\t\t\t\t\tpluginSettings.sourceWidth\n\t\t\t\t\t\t? pluginSettings.sourceWidth(updatedNode, maxWidth, parseFloat(getComputedStyle(root).fontSize))\n\t\t\t\t\t\t: updatedNode.attrs.width,\n\t\t\t\t\tpluginSettings.sourceWidth ? undefined : updatedNode.attrs.height,\n\t\t\t\t\tpluginSettings.sourceWidth ? undefined : updatedNode.attrs.maxWidth"
  },
  {
    id: "typst.image-width-render-start",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/imageNodeView.ts`,
    search: "if (!pos || (pluginSettings.enableResize && !dimensions))",
    replace: "if (pos === undefined || (pluginSettings.enableResize && !dimensions))"
  },
  {
    id: "typst.image-width-drag-start",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/resize/createResizeControls.ts`,
    search: "if (!pos) return;",
    replace: "if (pos === undefined) return;"
  },
  {
    id: "typst.image-width-drag",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/resize/createResizeControls.ts`,
    search: "const attrs = {\n\t\t\t\t\t...currentNode.attrs,",
    replace: "const attrs = pluginSettings.writeResizeWidth?.(currentNode, snappedFrac) ?? {\n\t\t\t\t\t...currentNode.attrs,"
  },
  {
    id: "typst.image-width-drag-aspect",
    why: "Typst 宽度拖拽期间保持图像纵横比",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/resize/createResizeControls.ts`,
    search: "const resizeFunction = resizeFunctions[direction];",
    replace: "const resizeFunction = pluginSettings.writeResizeWidth ? setSize : resizeFunctions[direction];"
  },
  {
    id: "typst.image-width-drag-handles",
    why: "Typst 仅提供能提交到文档宽度的拖拽手柄",
    file: `${APP}/lib/editor/visual/extensions/image/plugin/resize/createResizeControls.ts`,
    search: "\t(Object.keys(ResizeDirection) as Array<keyof typeof ResizeDirection>).map((direction) =>\n\t\tcreateResizeControl(controlsRoot, ResizeDirection[direction], getPos, node, view, image, setResizeActive, maxWidth, pluginSettings)\n\t);",
    replace: "\tfor (const direction of Object.values(ResizeDirection)) {\n\t\tif (pluginSettings.writeResizeWidth && (direction === ResizeDirection.TOP || direction === ResizeDirection.BOTTOM)) continue;\n\t\tcreateResizeControl(controlsRoot, direction, getPos, node, view, image, setResizeActive, maxWidth, pluginSettings);\n\t}"
  },
  {
    id: "typst.image-width-overlay-import",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/ImageSettingsPanel.svelte`,
    search: "\timport { sanitizeLabel } from '$lib/editor/visual/label';\n\timport { DEFAULT_FIGURE_FRACTION, FIGURE_SIZE_STEP } from './figureDefaults';",
    replace: "\timport { sanitizeLabel } from '$lib/editor/visual/label';\n\timport { typstImageWidth, writeTypstImageWidth } from '$lib/languages/typst/visual/typstDocumentPlugins';\n\timport { DEFAULT_FIGURE_FRACTION, FIGURE_SIZE_STEP } from './figureDefaults';"
  },
  {
    id: "typst.image-width-overlay",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/editor/visual/extensions/image/ImageSettingsPanel.svelte`,
    search: "\t// typst sizing: the `options` attr is the verbatim extra-args slice of image(...); this field\n\t// edits ONLY its width: entry and re-emits everything else untouched. Comma-splitting is fine\n\t// for the flat arg lists image() takes; a call complex enough to break it never became an\n\t// image node in the first place.\n\tconst typstWidth = $derived.by(() => {\n\t\tconst w = String(node.attrs.options ?? '').match(/(?:^|,)\\s*width:\\s*([^,]+)/);\n\t\treturn w ? w[1].trim() : '';\n\t});\n\tfunction setTypstWidth(raw: string) {\n\t\tconst trimmed = raw.trim();\n\t\t// a Typst length or 'auto'; anything else would be spliced into the call and break it\n\t\tif (trimmed && !/^([0-9]*\\.?[0-9]+(%|pt|mm|cm|in|em|fr)|auto)$/.test(trimmed)) return;\n\t\tconst rest = String(node.attrs.options ?? '')\n\t\t\t.split(',')\n\t\t\t.map((s) => s.trim())\n\t\t\t.filter((s) => s && !/^width:/.test(s));\n\t\tconst next = [...(trimmed ? [`width: ${trimmed}`] : []), ...rest].join(', ');\n\t\tupdateAttrs({ options: next || null });\n\t}",
    replace: "\tconst typstWidth = $derived(typstImageWidth(node));\n\tfunction setTypstWidth(raw: string) {\n\t\tconst trimmed = raw.trim();\n\t\tif (trimmed && !/^([0-9]*\\.?[0-9]+(%|pt|mm|cm|in|em|fr)|auto)$/.test(trimmed)) return;\n\t\tupdateAttrs(writeTypstImageWidth(node, trimmed));\n\t}"
  },
  {
    id: "typst.image-width-options",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/languages/typst/visual/plugins/image/imageSave.ts`,
    search: "export function imageSave(node: Node, ctx: Ctx, core: TypstSaveCore): string {\n\tconst rawOpts = typeof node.attrs.options === 'string' ? node.attrs.options.trim() : '';\n\tlet optsStr = rawOpts;\n\t// a drag-resize leaves snapped pixel width/maxWidth attrs (never set by the converter);\n\t// translate them to a percent of the text column, replacing any width: already carried.\n\t// wysiwym by design - the editor column stands in for the page width\n\tconst w = Number(node.attrs.width);\n\tconst max = Number(node.attrs.maxWidth);\n\tif (Number.isFinite(w) && Number.isFinite(max) && w > 0 && max > 0) {\n\t\tconst pct = Math.min(100, Math.max(1, Math.round((w / max) * 100)));\n\t\tconst rest = topLevelArgs(rawOpts)\n\t\t\t.map((s) => s.trim())\n\t\t\t.filter((s) => s && !/^width:/.test(s));\n\t\toptsStr = [`width: ${pct}%`, ...rest].join(', ');\n\t}",
    replace: "const WIDTH_OPTION = /^\\s*width\\s*:\\s*/;\n\nfunction imageOptions(node: Node): string {\n\treturn typeof node.attrs.options === 'string' ? node.attrs.options.trim() : '';\n}\n\nexport function typstImagePercent(fraction: number): string {\n\treturn `${Math.min(100, Math.max(1, Math.round(fraction * 100)))}%`;\n}\n\nfunction legacyWidth(node: Node): string {\n\tconst width = Number(node.attrs.width);\n\tconst max = Number(node.attrs.maxWidth);\n\treturn Number.isFinite(width) && Number.isFinite(max) && width > 0 && max > 0 ? typstImagePercent(width / max) : '';\n}\n\nexport function typstImageWidth(node: Node): string {\n\tconst legacy = legacyWidth(node);\n\tif (legacy) return legacy;\n\tconst width = topLevelArgs(imageOptions(node)).find((arg) => WIDTH_OPTION.test(arg));\n\treturn width?.replace(WIDTH_OPTION, '').trim() ?? '';\n}\n\nfunction optionsWithWidth(node: Node, width: string): string {\n\tconst rest = topLevelArgs(imageOptions(node))\n\t\t.filter((arg) => !WIDTH_OPTION.test(arg))\n\t\t.map((arg) => arg.trim())\n\t\t.filter(Boolean);\n\treturn [...(width ? [`width: ${width}`] : []), ...rest].join(', ');\n}\n\nexport function writeTypstImageWidth(node: Node, width: string): Node['attrs'] {\n\treturn { ...node.attrs, options: optionsWithWidth(node, width) || null, width: null, maxWidth: null, height: null };\n}\n\nexport function typstImageWidthPx(node: Node, maxWidth: number, em: number): number | undefined {\n\tconst width = /^(\\d*\\.?\\d+)(%|pt|mm|cm|in|em)$/.exec(typstImageWidth(node));\n\tif (!width) return undefined;\n\tconst unitScale: Record<string, number> = { '%': maxWidth / 100, pt: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em };\n\tconst pixels = Number(width[1]) * unitScale[width[2]];\n\treturn Number.isFinite(pixels) ? Math.max(1, pixels) : undefined;\n}\n\nexport function imageSave(node: Node, ctx: Ctx, core: TypstSaveCore): string {\n\tconst legacy = legacyWidth(node);\n\tconst optsStr = legacy ? optionsWithWidth(node, legacy) : imageOptions(node);"
  },
  {
    id: "typst.image-width-dialect-import",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/languages/typst/visual/imageSettings.svelte.ts`,
    search: "import { typstCropFormat } from './extensions/typstImageCrop';\n\ntype OverlayHost",
    replace: "import { typstCropFormat } from './extensions/typstImageCrop';\nimport { typstImagePercent, typstImageWidthPx, writeTypstImageWidth } from './typstDocumentPlugins';\n\ntype OverlayHost"
  },
  {
    id: "typst.image-width-entry",
    why: "通过 Typst 文档插件入口共享图像宽度模型",
    file: `${APP}/lib/languages/typst/visual/typstDocumentPlugins.ts`,
    search: "import { imageDocument } from './plugins/image/document';\nimport { lineDocument }",
    replace: "import { imageDocument } from './plugins/image/document';\nexport { typstImagePercent, typstImageWidth, typstImageWidthPx, writeTypstImageWidth } from './plugins/image/imageSave';\nimport { lineDocument }"
  },
  {
    id: "typst.image-width-dialect-doc",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/languages/typst/visual/imageSettings.svelte.ts`,
    search: "// handles are on, wysiwym-style: the drag's snapped pixel width becomes `width: N%` of the text\n// column in the serializer (the source's other options stay verbatim). The overlay mounts with",
    replace: "// handles write a snapped percentage of the text column, as the width field does. The overlay mounts with"
  },
  {
    id: "typst.image-width-dialect",
    why: "Typst 图像的显示、拖拽和设置统一使用文档宽度",
    file: `${APP}/lib/languages/typst/visual/imageSettings.svelte.ts`,
    search: "\treturn { ...base, enableResize: true, updateOverlay: typUpdateOverlay, cropFormat: typstCropFormat };",
    replace: "\treturn {\n\t\t...base,\n\t\tenableResize: true,\n\t\tupdateOverlay: typUpdateOverlay,\n\t\tcropFormat: typstCropFormat,\n\t\tsourceWidth: typstImageWidthPx,\n\t\twriteResizeWidth: (node, fraction) => writeTypstImageWidth(node, typstImagePercent(fraction))\n\t};"
  },
  {
    id: "typst.emphasis-word-check",
    why: "按完整 Unicode 字符判断强调标记两侧的字母或数字",
    file: `${APP}/lib/languages/typst/visual/serialize/typstInline.ts`,
    search: "function isAlnum(ch: string | undefined): boolean {\n\treturn ch != null && /[\\p{L}\\p{N}]/u.test(ch);\n}",
    replace: "const STARTS_ALNUM = /^[\\p{L}\\p{N}]/u;\nconst ENDS_ALNUM = /[\\p{L}\\p{N}]$/u;"
  },
  {
    id: "typst.emphasis-after-span",
    why: "保留强调结束后文本的完整 Unicode 边界",
    file: `${APP}/lib/languages/typst/visual/serialize/typstInline.ts`,
    search: "/** the character emitted right after the mark at position `k` closes behind run `end`; '' when\n *  a delimiter comes first */\nfunction charAfterSpan(runs: InlineRun[], end: number, k: number): string {\n\tconst next = runs[end + 1];\n\tif (!next) return '';\n\tconst keep = commonPrefixLen(runs[end].marks, next.marks);\n\tif (k !== keep || next.marks.length > keep) return '';\n\treturn next.content[0] ?? '';\n}",
    replace: "/** the text emitted right after the mark at position `k` closes behind run `end`; '' when\n *  a delimiter comes first */\nfunction textAfterSpan(runs: InlineRun[], end: number, k: number): string {\n\tconst next = runs[end + 1];\n\tif (!next) return '';\n\tconst keep = commonPrefixLen(runs[end].marks, next.marks);\n\tif (k !== keep || next.marks.length > keep) return '';\n\treturn next.content;\n}"
  },
  {
    id: "typst.emphasis-in-word",
    why: "强调标记紧贴字母或数字时使用已有的函数写法",
    file: `${APP}/lib/languages/typst/visual/serialize/typstInline.ts`,
    search: "(isAlnum(out[out.length - 1]) && isAlnum(content[0])) ||\n\t\t\t\t(isAlnum(runs[end].content[runs[end].content.length - 1]) && isAlnum(charAfterSpan(runs, end, k)));",
    replace: "(ENDS_ALNUM.test(out.slice(-2)) && STARTS_ALNUM.test(content)) ||\n\t\t\t\t(ENDS_ALNUM.test(runs[end].content.slice(-2)) && STARTS_ALNUM.test(textAfterSpan(runs, end, k)));"
  },

  // ---------- 视觉编辑器：行内公式 ----------
  {
    id: "visual.typst-inline-math",
    why: "Typst 视觉编辑器输入成对的 $ 时创建行内公式",
    file: `${APP}/lib/languages/typst/visual/typstEditorSetup.ts`,
    search: "const typInputRules = [\n\ttextblockTypeInputRule",
    replace: "const typInputRules = [\n\tinlineMathRule,\n\ttextblockTypeInputRule"
  },
  {
    id: "visual.typst-inline-math-import",
    why: "Typst 视觉编辑器加载共享的行内公式输入规则",
    file: `${APP}/lib/languages/typst/visual/typstEditorSetup.ts`,
    search: "import { emDashRule, enDashRule, emDashUpgradeRule } from '$lib/editor/visual/extensions/inputrules/dashRules';\nimport { visualFindPlugin }",
    replace: "import { emDashRule, enDashRule, emDashUpgradeRule } from '$lib/editor/visual/extensions/inputrules/dashRules';\nimport { inlineMathRule } from '$lib/editor/visual/extensions/inputrules/inlineMathRule';\nimport { visualFindPlugin }"
  },
  {
    id: "visual.latex-inline-math",
    why: "LaTeX 视觉编辑器输入成对的 $ 时创建行内公式",
    file: `${APP}/lib/languages/latex/visual/latexEditorSetup.ts`,
    search: "...listInputRules.map(listRuleWithoutIndent),\n\t\t\t\t...smartQuotes,",
    replace: "...listInputRules.map(listRuleWithoutIndent),\n\t\t\t\tinlineMathRule,\n\t\t\t\t...smartQuotes,"
  },
  {
    id: "visual.latex-inline-math-import",
    why: "LaTeX 视觉编辑器加载共享的行内公式输入规则",
    file: `${APP}/lib/languages/latex/visual/latexEditorSetup.ts`,
    search: "import { emDashRule, enDashRule, emDashUpgradeRule } from '$lib/editor/visual/extensions/inputrules/dashRules';\nimport { RawFigureView }",
    replace: "import { emDashRule, enDashRule, emDashUpgradeRule } from '$lib/editor/visual/extensions/inputrules/dashRules';\nimport { inlineMathRule } from '$lib/editor/visual/extensions/inputrules/inlineMathRule';\nimport { RawFigureView }"
  },
  {
    id: "visual.markdown-inline-math",
    why: "Markdown 视觉编辑器输入成对的 $ 时创建行内公式",
    file: `${APP}/lib/languages/markdown/visual/MarkdownEditorView.svelte`,
    search: "const mdInputRules = [\n\t\ttextblockTypeInputRule",
    replace: "const mdInputRules = [\n\t\tinlineMathRule,\n\t\ttextblockTypeInputRule"
  },
  {
    id: "visual.markdown-inline-math-import",
    why: "Markdown 视觉编辑器加载共享的行内公式输入规则",
    file: `${APP}/lib/languages/markdown/visual/MarkdownEditorView.svelte`,
    search: "\timport { visualFindPlugin } from '$lib/editor/visual/find/visualFindPlugin';\n\timport { mdSchema }",
    replace: "\timport { inlineMathRule } from '$lib/editor/visual/extensions/inputrules/inlineMathRule';\n\timport { visualFindPlugin } from '$lib/editor/visual/find/visualFindPlugin';\n\timport { mdSchema }"
  },

  // ---------- 本地化：Upstream 硬编码英文 ----------
  {
    id: "typst.table-grid-import",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\timport { m } from '$lib/paraglide/messages';\n\n\tconst MAX = 10;",
    replace: "\timport { MAX_TABLE_SIZE as MAX, MAX_TABLE_INPUT_SIZE, moveTableSize, validTableDimension } from '../table/tableSize';\n\timport { m } from '$lib/paraglide/messages';"
  },
  {
    id: "typst.table-grid-state",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\tlet rows = $state(2);\n\tlet cols = $state(2);",
    replace: "\tlet grid: HTMLDivElement;\n\tlet rows = $state<number | undefined>(2);\n\tlet cols = $state<number | undefined>(2);\n\tlet focusRow = $state(2);\n\tlet focusCol = $state(2);"
  },
  {
    id: "typst.table-grid-key",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\tfunction insert(r: number, c: number) {\n\t\tconst view = editorViewStore.current;\n\t\tif (!view) return;",
    replace: "\tfunction focusSize(row: number, col: number) {\n\t\tgrid?.querySelector<HTMLButtonElement>(`[data-size=\"${row}-${col}\"]`)?.focus();\n\t}\n\n\tfunction openChanged(next: boolean) {\n\t\topen = next;\n\t\tif (next)\n\t\t\trequestAnimationFrame(() => {\n\t\t\t\tif (open) focusSize(focusRow, focusCol);\n\t\t\t});\n\t}\n\n\tfunction moveFocus(event: KeyboardEvent, row: number, col: number) {\n\t\tconst next = moveTableSize(row, col, event.key);\n\t\tif (!next) return;\n\t\tevent.preventDefault();\n\t\tfocusSize(...next);\n\t}\n\n\tfunction insert(r: number | undefined, c: number | undefined) {\n\t\tconst view = editorViewStore.current;\n\t\tif (!view?.editable || !validTableDimension(r) || !validTableDimension(c)) return;"
  },
  {
    id: "typst.table-grid-open",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "onOpenChange={(e) => (open = e.open)}",
    replace: "onOpenChange={(e) => openChanged(e.open)}"
  },
  {
    id: "typst.table-grid-trigger",
    why: "让真实插表按钮接收弹出框的键盘事件",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\t<Popover.Trigger>\n\t\t<div class={`toolbarButton ${open ? 'preset-tonal-primary' : 'hover:preset-tonal'}`}>\n\t\t\t<button\n\t\t\t\tclass=\"flex items-center p-1\"\n\t\t\t\taria-label={m.tbar_insert_table_aria()}\n\t\t\t\tuse:tip={m.tbar_insert_table_aria()}\n\t\t\t\tonmousedown={preventFocusLoss}\n\t\t\t>\n\t\t\t\t<TableIcon class=\"h-5 w-5\" />\n\t\t\t</button>\n\t\t</div>\n\t</Popover.Trigger>",
    replace: "\t<Popover.Trigger>\n\t\t{#snippet element(attrs)}\n\t\t\t<button\n\t\t\t\t{...attrs}\n\t\t\t\tclass={`toolbarButton flex items-center p-1 ${open ? 'preset-tonal-primary' : 'hover:preset-tonal'}`}\n\t\t\t\taria-label={m.tbar_insert_table_aria()}\n\t\t\t\tuse:tip={m.tbar_insert_table_aria()}\n\t\t\t\tonmousedown={preventFocusLoss}\n\t\t\t>\n\t\t\t\t<TableIcon class=\"h-5 w-5\" />\n\t\t\t</button>\n\t\t{/snippet}\n\t</Popover.Trigger>"
  },
  {
    id: "typst.table-grid-pane",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\t\t\t\t<div role=\"presentation\" onmousedown={preventFocusLoss}>\n\t\t\t\t\t<p class=\"mb-2 text-center text-sm\">{rows}x{cols}</p>\n\t\t\t\t\t<div class=\"mb-3 grid grid-cols-10 gap-1\">",
    replace: "\t\t\t\t<div>\n\t\t\t\t\t<p class=\"mb-2 text-center text-sm\">{rows ?? '–'} × {cols ?? '–'}</p>\n\t\t\t\t\t<div class=\"mb-3 grid grid-cols-10 gap-1\" role=\"group\" aria-label={m.tbar_insert_table_aria()} bind:this={grid}>"
  },
  {
    id: "typst.table-grid-buttons",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\t\t\t\t\t\t\t\tclass:bg-surface-200-800={!(cell.row <= rows && cell.col <= cols)}\n\t\t\t\t\t\t\t\tclass:bg-blue={cell.row <= rows && cell.col <= cols}\n\t\t\t\t\t\t\t\ttabindex=\"-1\"\n\t\t\t\t\t\t\t\tonmouseenter={() => {\n\t\t\t\t\t\t\t\t\trows = cell.row;\n\t\t\t\t\t\t\t\t\tcols = cell.col;\n\t\t\t\t\t\t\t\t}}\n\t\t\t\t\t\t\t\tonfocus={() => {\n\t\t\t\t\t\t\t\t\trows = cell.row;\n\t\t\t\t\t\t\t\t\tcols = cell.col;\n\t\t\t\t\t\t\t\t}}",
    replace: "\t\t\t\t\t\t\t\tclass:bg-surface-200-800={!(cell.row <= (rows ?? 0) && cell.col <= (cols ?? 0))}\n\t\t\t\t\t\t\t\tclass:bg-blue={cell.row <= (rows ?? 0) && cell.col <= (cols ?? 0)}\n\t\t\t\t\t\t\t\tdata-size={`${cell.row}-${cell.col}`}\n\t\t\t\t\t\t\t\ttabindex={cell.row === focusRow && cell.col === focusCol ? 0 : -1}\n\t\t\t\t\t\t\t\tonmouseenter={() => {\n\t\t\t\t\t\t\t\t\trows = cell.row;\n\t\t\t\t\t\t\t\t\tcols = cell.col;\n\t\t\t\t\t\t\t\t}}\n\t\t\t\t\t\t\t\tonfocus={() => {\n\t\t\t\t\t\t\t\t\tfocusRow = rows = cell.row;\n\t\t\t\t\t\t\t\t\tfocusCol = cols = cell.col;\n\t\t\t\t\t\t\t\t}}\n\t\t\t\t\t\t\t\tonkeydown={(e) => moveFocus(e, cell.row, cell.col)}"
  },
  {
    id: "typst.table-grid-numeric",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbarTable.svelte`,
    search: "\t\t\t\t\t</div>\n\n\t\t\t\t\t<div class=\"space-y-1.5\">\n\t\t\t\t\t\t<Switch",
    replace: "\t\t\t\t\t</div>\n\n\t\t\t\t\t<form\n\t\t\t\t\t\tclass=\"mb-3 flex items-end gap-2\"\n\t\t\t\t\t\tonsubmit={(e) => {\n\t\t\t\t\t\t\te.preventDefault();\n\t\t\t\t\t\t\tinsert(rows, cols);\n\t\t\t\t\t\t}}\n\t\t\t\t\t>\n\t\t\t\t\t\t<label class=\"text-xs\">\n\t\t\t\t\t\t\t{m.typst_table_rows()}\n\t\t\t\t\t\t\t<input class=\"input block w-14 px-1.5 py-0.5\" type=\"number\" min=\"1\" max={MAX_TABLE_INPUT_SIZE} bind:value={rows} required />\n\t\t\t\t\t\t</label>\n\t\t\t\t\t\t<label class=\"text-xs\">\n\t\t\t\t\t\t\t{m.typst_table_columns()}\n\t\t\t\t\t\t\t<input class=\"input block w-14 px-1.5 py-0.5\" type=\"number\" min=\"1\" max={MAX_TABLE_INPUT_SIZE} bind:value={cols} required />\n\t\t\t\t\t\t</label>\n\t\t\t\t\t\t<button\n\t\t\t\t\t\t\ttype=\"submit\"\n\t\t\t\t\t\t\tclass=\"btn preset-filled-primary-500 text-xs\"\n\t\t\t\t\t\t\tdisabled={!validTableDimension(rows) || !validTableDimension(cols)}\n\t\t\t\t\t\t>\n\t\t\t\t\t\t\t{m.tbar_insert_table_aria()}\n\t\t\t\t\t\t</button>\n\t\t\t\t\t</form>\n\n\t\t\t\t\t<div class=\"space-y-1.5\">\n\t\t\t\t\t\t<Switch"
  },
  {
    id: "typst.table-capture-open",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "\t\tif (wantsDrag) {\n\t\t\t// mid-drag",
    replace: "\t\tif (wantsOpen && tracks) {\n\t\t\tapplyWidths(view, node, pos, cols, distribute(tracks, m.total), true);\n\t\t} else if (wantsDrag) {\n\t\t\t// mid-drag"
  },
  {
    id: "typst.table-capture-layout-meta",
    why: "区分表格初次布局与可保存的表格编辑",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "const key = new PluginKey('captureColumnWidths');\n\n/** the grid width of a table: its widest row, spans counted. */",
    replace: "const key = new PluginKey('captureColumnWidths');\nexport const tableWidthInitialization = 'tableWidthInitialization';\n\n/** the grid width of a table: its widest row, spans counted. */"
  },
  {
    id: "typst.table-capture-layout-arg",
    why: "表格载入的宽度计算只更改可视化布局",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "function applyWidths(view: EditorView, table: Node, pos: number, cols: number, widths: (number | null)[]): boolean {",
    replace: "function applyWidths(view: EditorView, table: Node, pos: number, cols: number, widths: (number | null)[], initializing = false): boolean {"
  },
  {
    id: "typst.table-capture-layout-dispatch",
    why: "标记只为显示而初始化的表格像素宽度",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "\tif (changed) view.dispatch(tr.setMeta('addToHistory', false));",
    replace: "\tif (changed) {\n\t\tif (initializing) tr.setMeta(tableWidthInitialization, true);\n\t\tview.dispatch(tr.setMeta('addToHistory', false));\n\t}"
  },
  {
    id: "typst.table-capture-layout-import",
    why: "读取仅用于显示的表格初始化标记",
    file: `${APP}/lib/languages/typst/visual/TypstEditorView.svelte`,
    search: "\timport { padTablesInState } from '$lib/editor/visual/padTables';\n\timport { isTypstLargeDocument } from './largeDocument';",
    replace: "\timport { padTablesInState } from '$lib/editor/visual/padTables';\n\timport { tableWidthInitialization } from '$lib/editor/visual/extensions/table/captureColumnWidths';\n\timport { isTypstLargeDocument } from './largeDocument';"
  },
  {
    id: "typst.table-capture-layout-no-save",
    why: "进入可视化时不将已有表格的像素宽度写回源码",
    file: `${APP}/lib/languages/typst/visual/TypstEditorView.svelte`,
    search: "if (onLocalChange && transaction.docChanged && !transaction.getMeta('collabRemotePatch')) onLocalChange(newState.doc);",
    replace: "if (\n\t\t\t\t\tonLocalChange &&\n\t\t\t\t\ttransaction.docChanged &&\n\t\t\t\t\t!transaction.getMeta('collabRemotePatch') &&\n\t\t\t\t\t!transaction.getMeta(tableWidthInitialization)\n\t\t\t\t)\n\t\t\t\t\tonLocalChange(newState.doc);"
  },
  {
    id: "typst.table-capture-snap",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "\t\t\tapplyWidths(view, node, pos, cols, distribute(snapped, m.total));\n\t\t} else {\n\t\t\tapplyWidths(view, node, pos, cols, distribute(tracks!, m.total));\n\t\t}",
    replace: "\t\t\tapplyWidths(view, node, pos, cols, distribute(snapped, m.total));\n\t\t}"
  },
  {
    id: "typst.table-capture-mixed",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "\t\tconst tracks = sized === 0 ? parseTracks(node.attrs.colspec, cols) : null;\n\t\tconst wantsOpen = sized === 0 && !!tracks && !tracks.every((t) => t.kind === 'auto');\n\t\tconst partlySized = sized > 0 && bare > 0;",
    replace: "\t\tconst tracks = parseTracks(node.attrs.colspec, cols);\n\t\tconst wantsOpen = sized === 0 && !!tracks && !tracks.every((t) => t.kind === 'auto');\n\t\tconst expectedAuto = tracks?.some((t) => t.kind === 'auto') && tracks.some((t) => t.kind !== 'auto');\n\t\tconst partlySized = sized > 0 && bare > 0 && !expectedAuto;"
  },
  {
    id: "typst.table-capture-mixed-layout",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/captureColumnWidths.ts`,
    search: "\t\tconst wantsDrag = partlySized || overflowBy(m.widths, m.total) > 2;",
    replace: "\t\tconst wantsDrag = partlySized || (!expectedAuto && overflowBy(m.widths, m.total) > 2);"
  },
  {
    id: "typst.table-props-TableWrapperComponent",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/TableWrapperComponent.svelte`,
    search: "\t\ttableEnv,\n\t\tsetColspec\n\t}: Props = $props();",
    replace: "\t\ttableEnv,\n\t\tsetColspec,\n\t\ttypstTable\n\t}: Props = $props();"
  },
  {
    id: "typst.table-props-TableSettingsPanel",
    why: "同步 Typst 表格的可视化控件与文档尺寸",
    file: `${APP}/lib/editor/visual/extensions/table/TableSettingsPanel.svelte`,
    search: "\t\ttableEnv,\n\t\tsetColspec\n\t}: Props = $props();",
    replace: "\t\ttableEnv,\n\t\tsetColspec,\n\t\ttypstTable\n\t}: Props = $props();"
  },
  {
    id: "typst.table-locale-en",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/../messages/en.json`,
    search: "\t\"tbar_insert_table_aria\": \"Insert table\",\n\t\"tbar_insert_table_size_aria\"",
    replace: "\t\"tbar_insert_table_aria\": \"Insert table\",\n\t\"typst_table_controls\": \"Table controls\",\n\t\"typst_table_rows\": \"Rows\",\n\t\"typst_table_columns\": \"Columns\",\n\t\"typst_table_column_alignment\": \"Column {index} alignment\",\n\t\"typst_table_auto\": \"Auto\",\n\t\"typst_table_align_start\": \"Start\",\n\t\"typst_table_align_end\": \"End\",\n\t\"typst_table_alignment_source_hint\": \"This alignment uses a Typst expression. Edit it in source mode.\",\n\t\"tbar_insert_table_size_aria\""
  },
  {
    id: "typst.table-locale-zh-Hans",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/../messages/zh-Hans.json`,
    search: "\t\"tbar_insert_table_aria\": \"插入表格\",\n\t\"tbar_insert_table_size_aria\"",
    replace: "\t\"tbar_insert_table_aria\": \"插入表格\",\n\t\"typst_table_controls\": \"表格操作\",\n\t\"typst_table_rows\": \"行数\",\n\t\"typst_table_columns\": \"列数\",\n\t\"typst_table_column_alignment\": \"第 {index} 列对齐方式\",\n\t\"typst_table_auto\": \"自动\",\n\t\"typst_table_align_start\": \"起始端\",\n\t\"typst_table_align_end\": \"末尾端\",\n\t\"typst_table_alignment_source_hint\": \"此对齐方式使用 Typst 表达式，请在源码模式中编辑。\",\n\t\"tbar_insert_table_size_aria\""
  },
  {
    id: "typst.table-locale-zh-Hant",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/../messages/zh-Hant.json`,
    search: "\t\"tbar_insert_table_aria\": \"插入表格\",\n\t\"tbar_insert_table_size_aria\"",
    replace: "\t\"tbar_insert_table_aria\": \"插入表格\",\n\t\"typst_table_controls\": \"表格操作\",\n\t\"typst_table_rows\": \"列數\",\n\t\"typst_table_columns\": \"欄數\",\n\t\"typst_table_column_alignment\": \"第 {index} 欄對齊方式\",\n\t\"typst_table_auto\": \"自動\",\n\t\"typst_table_align_start\": \"起始端\",\n\t\"typst_table_align_end\": \"末尾端\",\n\t\"typst_table_alignment_source_hint\": \"此對齊方式使用 Typst 運算式，請在原始碼模式中編輯。\",\n\t\"tbar_insert_table_size_aria\""
  },
  {
    id: "typst.table-locale-de",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/../messages/de.json`,
    search: "\t\"tbar_insert_table_aria\": \"Tabelle einfügen\",\n\t\"tbar_insert_table_size_aria\"",
    replace: "\t\"tbar_insert_table_aria\": \"Tabelle einfügen\",\n\t\"typst_table_controls\": \"Tabellenaktionen\",\n\t\"typst_table_rows\": \"Zeilen\",\n\t\"typst_table_columns\": \"Spalten\",\n\t\"typst_table_column_alignment\": \"Ausrichtung der Spalte {index}\",\n\t\"typst_table_auto\": \"Automatisch\",\n\t\"typst_table_align_start\": \"Anfang\",\n\t\"typst_table_align_end\": \"Ende\",\n\t\"typst_table_alignment_source_hint\": \"Diese Ausrichtung verwendet einen Typst-Ausdruck. Bearbeite ihn im Quelltextmodus.\",\n\t\"tbar_insert_table_size_aria\""
  },
  {
    id: "typst.table-locale-pt-BR",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/../messages/pt-BR.json`,
    search: "\t\"tbar_insert_table_aria\": \"Inserir tabela\",\n\t\"tbar_insert_table_size_aria\"",
    replace: "\t\"tbar_insert_table_aria\": \"Inserir tabela\",\n\t\"typst_table_controls\": \"Ações da tabela\",\n\t\"typst_table_rows\": \"Linhas\",\n\t\"typst_table_columns\": \"Colunas\",\n\t\"typst_table_column_alignment\": \"Alinhamento da coluna {index}\",\n\t\"typst_table_auto\": \"Automático\",\n\t\"typst_table_align_start\": \"Início\",\n\t\"typst_table_align_end\": \"Fim\",\n\t\"typst_table_alignment_source_hint\": \"Este alinhamento usa uma expressão Typst. Edite-a no modo de código-fonte.\",\n\t\"tbar_insert_table_size_aria\""
  },
  {
    id: "typst.table-plugin-import",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/languages/typst/visual/typstEditorSetup.ts`,
    search: "import { tableEditing, goToNextCell } from 'prosemirror-tables';\nimport { wholeTableEdits",
    replace: "import { tableEditing, goToNextCell } from 'prosemirror-tables';\nimport { tableControls } from './table/tableControls.svelte';\nimport { wholeTableEdits"
  },
  {
    id: "typst.table-plugin",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/languages/typst/visual/typstEditorSetup.ts`,
    search: "\t\tcaptureColumnWidths,\n\t\ttableEditing(),\n\t\t...pluginEditorPlugins",
    replace: "\t\tcaptureColumnWidths,\n\t\ttableEditing(),\n\t\ttableControls,\n\t\t...pluginEditorPlugins"
  },
  {
    id: "typst.table-toolbar-import",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbar.svelte`,
    search: "import TypstToolbarTable from './TypstToolbarTable.svelte';\n\timport SupSubDropdown",
    replace: "import TypstToolbarTable from './TypstToolbarTable.svelte';\n\timport TypstTableControls from './TypstTableControls.svelte';\n\timport SupSubDropdown"
  },
  {
    id: "typst.table-toolbar-visible",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/languages/typst/visual/toolbar/TypstToolbar.svelte`,
    search: "selectParentNode, BoxSelect)}\n\t\t\t\t{/snippet}\n\n\t\t\t\t<ToolbarOverflow",
    replace: "selectParentNode, BoxSelect)}\n\t\t\t\t{/snippet}\n\n\t\t\t\t<TypstTableControls />\n\t\t\t\t<ToolbarOverflow"
  },
  {
    id: "typst.table-serialize-import",
    why: "通过核心入口使用列数解析",
    file: `${APP}/lib/languages/typst/visual/plugins/table/save/tableSerializer.ts`,
    search: "import {\n\tdistribute,\n\thashedCode,",
    replace: "import {\n\tcolumnSpecCount,\n\tdistribute,\n\thashedCode,"
  },
  {
    id: "typst.table-core-columns",
    why: "通过核心入口共享列数解析",
    file: `${APP}/lib/languages/typst/visual/core/document.ts`,
    search: "export { distribute, parseTracks, toFrTracks } from '../serialize/tracks';\nexport { dedentAfterFirstLine,",
    replace: "export { distribute, parseTracks, toFrTracks } from '../serialize/tracks';\nexport { columnSpecCount } from '../table/tableColumns';\nexport { dedentAfterFirstLine,"
  },
  {
    id: "typst.table-serialize-raw",
    why: "保留复杂列宽表达式",
    file: `${APP}/lib/languages/typst/visual/plugins/table/save/tableSerializer.ts`,
    search: "\tif (/^\\d+$/.test(spec) && Number(spec) === cols) return spec;\n\tif (spec.startsWith('(') && spec.endsWith(')') && !/[()]/.test(spec.slice(1, -1))) {\n\t\tif (\n\t\t\tspec\n\t\t\t\t.slice(1, -1)\n\t\t\t\t.split(',')\n\t\t\t\t.filter((s) => s.trim()).length === cols\n\t\t)\n\t\t\treturn spec;\n\t}\n\treturn String(cols);",
    replace: "\treturn columnSpecCount(spec) === cols ? spec : String(cols);"
  },
  {
    id: "typst.table-current-spec",
    why: "向表格控件提供当前列宽",
    file: `${APP}/lib/languages/typst/visual/plugins/table/save/tableSerializer.ts`,
    search: "return dragged ?? colspecFor(node.attrs.colspec, cols);\n}\n\n// verbatim align:, under",
    replace: "return dragged ?? colspecFor(node.attrs.colspec, cols);\n}\n\nexport function tableColumnSpec(node: Node): string {\n\tconst rows = tableRows(node);\n\treturn columnsOf(node, rows, gridWidth(rows));\n}\n\n// verbatim align:, under"
  },
  {
    id: "typst.table-current-spec-entry",
    why: "通过 Typst 文档插件入口提供当前表格列宽",
    file: `${APP}/lib/languages/typst/visual/typstDocumentPlugins.ts`,
    search: "import { tableDocument } from './plugins/table/document';\nimport { termDocument }",
    replace: "import { tableDocument } from './plugins/table/document';\nexport { tableColumnSpec } from './plugins/table/save/tableSerializer';\nimport { termDocument }"
  },
  {
    id: "typst.table-caption-view",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/tableWrapperView.svelte.ts`,
    search: "\t\tcolspec: colspecOf(currentNode),\n\t\ttableEnv:",
    replace: "\t\tcolspec: colspecOf(currentNode),\n\t\ttypstTable: dialect === 'typst' ? { view, getPos: getTableAbsPos } : undefined,\n\t\ttableEnv:"
  },
  {
    id: "typst.table-caption-panel-props",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableWrapperComponent.svelte`,
    search: "import TableSettingsPanel from './TableSettingsPanel.svelte';\n\timport { isReadOnly",
    replace: "import TableSettingsPanel from './TableSettingsPanel.svelte';\n\timport type { EditorView } from 'prosemirror-view';\n\timport { isReadOnly"
  },
  {
    id: "typst.table-caption-props",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableWrapperComponent.svelte`,
    search: "\t\tsetColspec: (spec: string) => void;\n\t};",
    replace: "\t\tsetColspec: (spec: string) => void;\n\t\ttypstTable?: { view: EditorView; getPos: () => number | null };\n\t};"
  },
  {
    id: "typst.table-caption-forward",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableWrapperComponent.svelte`,
    search: "\t\t\t\t\t\t\t{setColspec}\n\t\t\t\t\t\t/>",
    replace: "\t\t\t\t\t\t\t{setColspec}\n\t\t\t\t\t\t\t{typstTable}\n\t\t\t\t\t\t/>"
  },
  {
    id: "typst.table-caption-column-import",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableSettingsPanel.svelte`,
    search: "\timport TableAdvancedSection from './TableAdvancedSection.svelte';\n\timport { templateFeaturesStore",
    replace: "\timport TableAdvancedSection from './TableAdvancedSection.svelte';\n\timport type { EditorView } from 'prosemirror-view';\n\timport TypstTableColumns from '$lib/languages/typst/visual/toolbar/TypstTableColumns.svelte';\n\timport { templateFeaturesStore"
  },
  {
    id: "typst.table-caption-column-props",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableSettingsPanel.svelte`,
    search: "\t\tsetColspec: (spec: string) => void;\n\t};",
    replace: "\t\tsetColspec: (spec: string) => void;\n\t\ttypstTable?: { view: EditorView; getPos: () => number | null };\n\t};"
  },
  {
    id: "typst.table-caption-inner-node",
    why: "从标题包装节点获取实际表格",
    file: `${APP}/lib/editor/visual/extensions/table/TableSettingsPanel.svelte`,
    search: "\tconst colModel = $derived(parseColspec(effectiveColspec));\n\tconst verticalLines",
    replace: "\tconst colModel = $derived(parseColspec(effectiveColspec));\n\tconst table = $derived(node.children.find((child) => child.type.spec.tableRole === 'table'));\n\tconst verticalLines"
  },
  {
    id: "typst.table-caption-column-content",
    why: "为 Typst 可视化表格提供列宽、对齐、键盘插入及行列操作",
    file: `${APP}/lib/editor/visual/extensions/table/TableSettingsPanel.svelte`,
    search: "<div class=\"settings-content\">\n\t{#if dialect === 'latex' &&",
    replace: "<div class=\"settings-content\">\n\t{#if dialect === 'typst' && table && typstTable}\n\t\t<div class=\"settings-row\">\n\t\t\t<TypstTableColumns node={table} view={typstTable.view} getPos={typstTable.getPos} />\n\t\t\t<hr class=\"border-surface-200-800 mt-3\" />\n\t\t</div>\n\t{:else if dialect === 'latex' &&"
  },
  {
    id: "i18n.more-actions",
    why: "预览工具栏『…』的提示改成中文",
    file: `${APP}/lib/preview/PreviewToolbar.svelte`,
    search: "use:tip={'More actions'}",
    replace: "use:tip={'更多选项'}"
  },
  {
    id: "i18n.more-actions-aria",
    why: "同上，aria-label",
    file: `${APP}/lib/preview/PreviewToolbar.svelte`,
    search: 'aria-label="More actions"',
    replace: 'aria-label="更多选项"'
  },
  {
    id: "i18n.invert-colors",
    why: "反转页面颜色按钮中文化",
    file: `${APP}/lib/preview/invertColors/InvertColorsItem.svelte`,
    search: "use:tip={'Invert page colors'}",
    replace: "use:tip={'反转页面颜色'}"
  },

  // ---------- Typst 项目目录 ----------
  {
    id: "typst.outline-root-paths",
    why: "目录按 Typst 规则解析相对路径和项目根路径，保留实际文件名用于跳转",
    file: `${APP}/lib/editor/visual/extensions/tableofcontents/projectOutline.ts`,
    search: `/** a Typst paper's: the main file down its #include chain, each file's headings around the spots it includes others */
export function typstProjectOutline(input: {
	main: string;
	open: string;
	openOutline: TypstOutline;
	outlines: Record<string, TypstOutline>;
}): TocItem[] | null {
	const { main, open } = input;
	const byKey = new Map(Object.entries(input.outlines).map(([file, o]) => [pathKey(normalizePath(file)), o]));
	byKey.set(pathKey(normalizePath(open)), input.openOutline);
	const seen = new Set<string>();
	let reached = false;
	function walk(file: string, depth: number): TocItem[] {
		const key = pathKey(normalizePath(file));
		const outline = byKey.get(key);
		if (!outline || seen.has(key) || depth > 20) return [];
		seen.add(key);
		const own = samePath(file, open);
		reached ||= own;
		const { items } = outline;
		const out: TocItem[] = [];
		let k = 0;
		function take(until: number): void {
			for (; k < items.length && items[k].pos < until; k++) out.push(own ? items[k] : { ...items[k], file });
		}
		for (const inc of [...outline.includes].sort((a, b) => a.pos - b.pos)) {
			take(inc.pos);
			out.push(...walk(joinPath(dirname(file), inc.target), depth + 1));
		}
		take(Infinity);
		return out;
	}
	const paper = walk(main, 0);
	return reached ? paper : null;
}

/** the same guess for Typst, down #include */
export function guessedTypstMain(open: string, outlines: Record<string, TypstOutline>): string | null {
	const byKey = new Map(Object.entries(outlines).map(([file, o]) => [pathKey(normalizePath(file)), o]));
	function reach(file: string, seen: Set<string>): Set<string> {
		const key = pathKey(normalizePath(file));
		if (seen.has(key) || seen.size > 200) return seen;
		seen.add(key);
		for (const inc of byKey.get(key)?.includes ?? []) reach(joinPath(dirname(file), inc.target), seen);
		return seen;
	}
	let best: { file: string; reach: number } | null = null;
	for (const file of Object.keys(outlines)) {
		const seen = reach(file, new Set());
		if (seen.size > 1 && seen.has(pathKey(normalizePath(open))) && seen.size > (best?.reach ?? 0)) best = { file, reach: seen.size };
	}
	return best?.file ?? null;
}`,
    replace: `function typstFileKey(file: string): string {
	return pathKey(normalizePath(file));
}

function typstIncludePath(file: string, target: string, root: string | null): string | null {
	const dir = target.startsWith('/') ? root : dirname(file);
	return dir === null ? null : joinPath(dir, target);
}

/** a Typst paper's: the main file down its #include chain, each file's headings around the spots it includes others */
export function typstProjectOutline(input: {
	main: string;
	open: string;
	openOutline: TypstOutline;
	outlines: Record<string, TypstOutline>;
	root?: string | null;
}): TocItem[] | null {
	const { main, open, root = null } = input;
	const byKey = new Map(Object.entries(input.outlines).map(([file, outline]) => [typstFileKey(file), { file, outline }]));
	const openKey = typstFileKey(open);
	byKey.set(openKey, { file: open, outline: input.openOutline });
	const seen = new Set<string>();
	let reached = false;
	function walk(path: string, depth: number): TocItem[] {
		const key = typstFileKey(path);
		const entry = byKey.get(key);
		if (!entry || seen.has(key) || depth > 20) return [];
		seen.add(key);
		const { file, outline } = entry;
		const own = key === openKey;
		reached ||= own;
		const { items } = outline;
		const out: TocItem[] = [];
		let k = 0;
		function take(until: number): void {
			for (; k < items.length && items[k].pos < until; k++) out.push(own ? items[k] : { ...items[k], file });
		}
		for (const inc of [...outline.includes].sort((a, b) => a.pos - b.pos)) {
			take(inc.pos);
			const target = typstIncludePath(file, inc.target, root);
			if (target !== null) out.push(...walk(target, depth + 1));
		}
		take(Infinity);
		return out;
	}
	const paper = walk(main, 0);
	return reached ? paper : null;
}

/** the same guess for Typst, down #include */
export function guessedTypstMain(open: string, outlines: Record<string, TypstOutline>, root: string | null = null): string | null {
	const byKey = new Map(Object.entries(outlines).map(([file, outline]) => [typstFileKey(file), { file, outline }]));
	const openKey = typstFileKey(open);
	function reach(path: string, seen: Set<string>): Set<string> {
		const key = typstFileKey(path);
		const entry = byKey.get(key);
		if (!entry || seen.has(key) || seen.size > 200) return seen;
		seen.add(key);
		const { file, outline } = entry;
		for (const inc of outline.includes) {
			const target = typstIncludePath(file, inc.target, root);
			if (target !== null) reach(target, seen);
		}
		return seen;
	}
	let best: { file: string; reach: number } | null = null;
	for (const file of Object.keys(outlines)) {
		const seen = reach(file, new Set());
		if (seen.size > 1 && seen.has(openKey) && seen.size > (best?.reach ?? 0)) best = { file, reach: seen.size };
	}
	return best?.file ?? null;
}`
  },
  {
    id: "typst.workspace-outline",
    why: "用工作区作为绝对包含路径的根，并为独立文件展示它自己的包含链",
    file: `${APP}/views/workspace/workspaceToc.svelte.ts`,
    search: `	const { typst } = editedIn(workspaceRoot.current);
	typst.set(path, own);
	const outlines = { ...Object.fromEntries(typst), ...projectIntelStore.current.typstOutlines, [path]: own };
	const main = mainFile.current ?? guessedTypstMain(path, outlines);
	return main ? typstProjectOutline({ main, open: path, openOutline: own, outlines }) : null;`,
    replace: `	const root = workspaceRoot.current;
	const { typst } = editedIn(root);
	typst.set(path, own);
	const outlines = { ...Object.fromEntries(typst), ...projectIntelStore.current.typstOutlines, [path]: own };
	const main = mainFile.current ?? guessedTypstMain(path, outlines, root);
	const input = { open: path, openOutline: own, outlines, root };
	const paper = main ? typstProjectOutline({ ...input, main }) : null;
	return paper ?? (own.includes.length ? typstProjectOutline({ ...input, main: path }) : null);`
  }
];

/** 只校验：返回每条补丁的状态 */
export async function check(root) {
  const out = [];
  for (const p of PATCHES) {
    const abs = join(root, p.file);
    if (!existsSync(abs)) {
      out.push({ id: p.id, status: "MISSING_FILE", file: p.file });
      continue;
    }
    const text = await readFile(abs, "utf8");
    const hits = text.split(p.search).length - 1;
    const applied = text.includes(p.replace) && hits === 0;
    // 已经替换过（replace 在里面、search 不在）算 APPLIED
    if (hits === 1) out.push({ id: p.id, status: "PENDING", file: p.file });
    else if (applied) out.push({ id: p.id, status: "APPLIED", file: p.file });
    else if (hits === 0) out.push({ id: p.id, status: "ANCHOR_GONE", file: p.file, why: p.why });
    else out.push({ id: p.id, status: "AMBIGUOUS", hits, file: p.file });
  }
  return out;
}

/** 幂等应用 */
export async function apply(root) {
  const states = await check(root);
  const report = [];
  for (const p of PATCHES) {
    const st = states.find((s) => s.id === p.id)?.status;
    if (st === "APPLIED") {
      report.push({ id: p.id, did: "skip (already applied)" });
      continue;
    }
    if (st !== "PENDING") {
      report.push({ id: p.id, did: `FAILED (${st})`, file: p.file, why: p.why });
      continue;
    }
    const abs = join(root, p.file);
    const text = await readFile(abs, "utf8");
    await writeFile(abs, text.replace(p.search, p.replace), "utf8");
    report.push({ id: p.id, did: "applied" });
  }
  return report;
}

// CLI
if (process.argv[1]?.endsWith("patches.mjs")) {
  // 只有非 --flag 的参数才是根目录
  const root = process.argv.slice(2).find((a) => !a.startsWith("--")) || ".";
  const mode = process.argv.includes("--apply") ? "apply" : process.argv.includes("--list") ? "list" : "check";
  if (mode === "list") {
    for (const p of PATCHES) console.log(`${p.id.padEnd(28)} ${p.file}`);
  } else if (mode === "check") {
    const r = await check(root);
    const bad = r.filter((x) => !["PENDING", "APPLIED"].includes(x.status));
    for (const x of r) console.log(`${x.status.padEnd(12)} ${x.id}`);
    console.log(`\n${r.length} 条补丁：${bad.length} 条异常`);
    process.exit(bad.length ? 1 : 0);
  } else {
    const r = await apply(root);
    for (const x of r) console.log(`${x.did.padEnd(24)} ${x.id}`);
    const failed = r.filter((x) => x.did.startsWith("FAILED"));
    console.log(`\n${r.length} 条：${failed.length} 条失败`);
    process.exit(failed.length ? 1 : 0);
  }
}
