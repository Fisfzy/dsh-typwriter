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
import { deleteWholeTable } from '$lib/editor/visual/extensions/table/wholeTableEdits';`
  },
  {
    id: "table.delete-wrapper-menu-action",
    why: "右键删除移除网格、表题和标签",
    file: `${APP}/lib/editor/visual/contextMenu/contextMenuItems.ts`,
    search: "deleteTable(state, dispatch);",
    replace: "deleteWholeTable(state, dispatch);"
  },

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
