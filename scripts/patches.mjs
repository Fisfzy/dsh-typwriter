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
