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
    "id": "paper.agent-prompt-box-1",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\timport AgentImagePill from '../AgentImagePill.svelte';\n\timport { configOptionButton, configOptionMenu } from './configOptionMenu';\n\timport { reasoningEffortLabel, reasoningEffortOptions, type CatalogEffort } from './reasoningEffortOptions';\n\timport { SlashMenu } from './slashMenu.svelte';\n\timport AgentCommandMenu from './AgentCommandMenu.svelte';\n\timport AgentAddMenu from './AgentAddMenu.svelte';\n\timport AgentContextUsage from './AgentContextUsage.svelte';\n\timport { COMPACT_CHAT_MESSAGE } from './contextUsageMeter';\n\timport { runsCommand } from '../../slashMatch';\n\timport { attachedKey } from '../../attach/attached';\n\timport { EditorSelection } from '../../attach/editorSelection.svelte';\n\timport { ImageAttachments } from '../../attach/imageAttachments.svelte';",
    "replace": "\timport AgentImagePill from '../AgentImagePill.svelte';\n\timport { configOptionButton, configOptionMenu } from './configOptionMenu';\n\timport { reasoningEffortLabel, reasoningEffortOptions, type CatalogEffort } from './reasoningEffortOptions';\n\timport AgentCommandMenu from './AgentCommandMenu.svelte';\n\timport AgentAddMenu from './AgentAddMenu.svelte';\n\timport AgentContextUsage from './AgentContextUsage.svelte';\n\timport { COMPACT_CHAT_MESSAGE } from './contextUsageMeter';\n\timport { runsCommand } from '../../slashMatch';\n\timport { createPaperPrompt } from './paperBindingCommand';\n\timport { attachedKey } from '../../attach/attached';\n\timport { EditorSelection } from '../../attach/editorSelection.svelte';\n\timport { ImageAttachments } from '../../attach/imageAttachments.svelte';"
  },
  {
    "id": "paper.agent-prompt-box-2",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\t\tif (injected) text = injected;\n\t});\n\tconst images = new ImageAttachments(() => props.takesImages);\n\tconst slash = new SlashMenu(\n\t\t() => text,\n\t\t() => props.commands\n\t);\n\tconst menuId = $props.id();\n\tconst selected = new EditorSelection();\n\t$effect(() => selected.watch());",
    "replace": "\t\tif (injected) text = injected;\n\t});\n\tconst images = new ImageAttachments(() => props.takesImages);\n\tconst paper = createPaperPrompt(() => props.commands);\n\tconst slash = paper.slash(() => text);\n\tconst menuId = $props.id();\n\tconst selected = new EditorSelection();\n\t$effect(() => selected.watch());"
  },
  {
    "id": "paper.agent-prompt-box-3",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\tlet detached = $state<string | null>(null);\n\tconst attached = $derived.by((): Attached | null => {\n\t\t// a command goes alone: the agent runs one only when its text comes by itself\n\t\tif (!props.file || runsCommand(text, props.commands)) return null;\n\t\tconst lines = props.takesSelection && selected.current?.path === props.file ? selected.current.lines : null;\n\t\tconst a = { path: props.file, lines };\n\t\treturn attachedKey(a) === detached ? null : a;",
    "replace": "\tlet detached = $state<string | null>(null);\n\tconst attached = $derived.by((): Attached | null => {\n\t\t// a command goes alone: the agent runs one only when its text comes by itself\n\t\tif (!props.file || runsCommand(text, paper.commands)) return null;\n\t\tconst lines = props.takesSelection && selected.current?.path === props.file ? selected.current.lines : null;\n\t\tconst a = { path: props.file, lines };\n\t\treturn attachedKey(a) === detached ? null : a;"
  },
  {
    "id": "paper.agent-prompt-box-4",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\n\tfunction send(): void {\n\t\tif (props.working || empty) return;\n\t\tprops.onSend(text, allAttached, images.list);\n\t\ttext = '';\n\t\timages.clear();\n\t\textras = [];",
    "replace": "\n\tfunction send(): void {\n\t\tif (props.working || empty) return;\n\t\tif (!paper.run(text)) props.onSend(text, allAttached, images.list);\n\t\ttext = '';\n\t\timages.clear();\n\t\textras = [];"
  },
  {
    "id": "paper.agent-prompt-box-5",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\t\t\t\t<AgentAddMenu\n\t\t\t\t\tagent={props.agent}\n\t\t\t\t\ttakesImages={props.takesImages}\n\t\t\t\t\tcanAttachFile={!!props.file && !attached && !runsCommand(text, props.commands)}\n\t\t\t\t\tonImages={(files) => images.add(files)}\n\t\t\t\t\tonAttachFile={() => (detached = null)}\n\t\t\t\t/>",
    "replace": "\t\t\t\t<AgentAddMenu\n\t\t\t\t\tagent={props.agent}\n\t\t\t\t\ttakesImages={props.takesImages}\n\t\t\t\t\tcanAttachFile={!!props.file && !attached && !runsCommand(text, paper.commands)}\n\t\t\t\t\tonImages={(files) => images.add(files)}\n\t\t\t\t\tonAttachFile={() => (detached = null)}\n\t\t\t\t/>"
  },
  {
    "id": "paper.agent-prompt-box-6",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/box/AgentPromptBox.svelte",
    "search": "\t\t\t{#if props.usage}\n\t\t\t\t<AgentContextUsage\n\t\t\t\t\tusage={props.usage}\n\t\t\t\t\tcommands={props.commands}\n\t\t\t\t\tworking={props.working}\n\t\t\t\t\tagent={props.agent}\n\t\t\t\t\tonCompact={() => props.onSend(COMPACT_CHAT_MESSAGE, [], [])}",
    "replace": "\t\t\t{#if props.usage}\n\t\t\t\t<AgentContextUsage\n\t\t\t\t\tusage={props.usage}\n\t\t\t\t\tcommands={paper.commands}\n\t\t\t\t\tworking={props.working}\n\t\t\t\t\tagent={props.agent}\n\t\t\t\t\tonCompact={() => props.onSend(COMPACT_CHAT_MESSAGE, [], [])}"
  },
  {
    "id": "paper.agent-pane-1",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPane.svelte",
    "search": "\timport { Bot, History, MessageSquarePlus, X } from '@lucide/svelte';\n\timport { Popover, Portal } from '@skeletonlabs/skeleton-svelte';\n\timport AgentPanel from './AgentPanel.svelte';\n\timport AgentHistoryList from './AgentHistoryList.svelte';\n\timport { agentSession, restartAgentSession } from '../agentSession.svelte';\n\timport { agentUnavailable } from '../agentAvailability';",
    "replace": "\timport { Bot, History, MessageSquarePlus, X } from '@lucide/svelte';\n\timport { Popover, Portal } from '@skeletonlabs/skeleton-svelte';\n\timport AgentPanel from './AgentPanel.svelte';\n\timport AgentPaperBinding from './AgentPaperBinding.svelte';\n\timport { paperAssistant } from '$lib/workspace/paperAssistant.svelte';\n\timport { workspaceRoot } from '$lib/workspace/workspaceStore';\n\timport AgentHistoryList from './AgentHistoryList.svelte';\n\timport { agentSession, restartAgentSession } from '../agentSession.svelte';\n\timport { agentUnavailable } from '../agentAvailability';"
  },
  {
    "id": "paper.agent-pane-2",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPane.svelte",
    "search": "\tlet { width = 420, onStartResize, onResizeByKey, onClose }: Props = $props();\n\n\tconst blocked = $derived(agentUnavailable());\n\tconst agentName = $derived(agentSession.agent ? agentLabel(agentSession.agent) : null);\n</script>\n",
    "replace": "\tlet { width = 420, onStartResize, onResizeByKey, onClose }: Props = $props();\n\n\tconst blocked = $derived(agentUnavailable());\n\tconst paperTask = $derived(paperAssistant.task?.root === workspaceRoot.current ? paperAssistant.task : null);\n\tconst agentName = $derived(agentSession.agent ? agentLabel(agentSession.agent) : null);\n</script>\n"
  },
  {
    "id": "paper.agent-pane-3",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/lib/ai/agentPanel/ui/AgentPane.svelte",
    "search": "\t\t\t<X class=\"size-4\" />\n\t\t</button>\n\t</header>\n\t{#if blocked}\n\t\t<div class=\"text-muted p-3 text-xs\">\n\t\t\t{blocked === 'desktop'",
    "replace": "\t\t\t<X class=\"size-4\" />\n\t\t</button>\n\t</header>\n\t{#if paperTask}\n\t\t{#key paperTask}\n\t\t\t<AgentPaperBinding root={paperTask.root} request={paperTask.request} onClose={() => (paperAssistant.task = null)} />\n\t\t{/key}\n\t{/if}\n\t{#if blocked}\n\t\t<div class=\"text-muted p-3 text-xs\">\n\t\t\t{blocked === 'desktop'"
  },
  {
    "id": "paper.workspace-chrome-1",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceChrome.svelte",
    "search": "\timport LayoutControls from './titlebar/LayoutControls.svelte';\n\timport { documentControls } from '$lib/preview/documentControls.svelte';\n\timport WorkspaceSidebar from './WorkspaceSidebar.svelte';\n\timport RightRail from './RightRail.svelte';\n\timport ReviewPane from './ReviewPane.svelte';\n\timport SnippetPatternsBar from './SnippetPatternsBar.svelte';",
    "replace": "\timport LayoutControls from './titlebar/LayoutControls.svelte';\n\timport { documentControls } from '$lib/preview/documentControls.svelte';\n\timport WorkspaceSidebar from './WorkspaceSidebar.svelte';\n\timport { hasPaperVersions, paperBindingEvent } from '$lib/workspace/paperVersions';\n\timport { paperAssistant } from '$lib/workspace/paperAssistant.svelte';\n\timport RightRail from './RightRail.svelte';\n\timport ReviewPane from './ReviewPane.svelte';\n\timport SnippetPatternsBar from './SnippetPatternsBar.svelte';"
  },
  {
    "id": "paper.workspace-chrome-2",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceChrome.svelte",
    "search": "\n\t// the AGENT pane can run here: the bridge exists and AI is not turned off (same gate as LayoutControls)\n\tconst agentOn = $derived(!panelTabOff() && !!acpBridge());\n\n\t// 一进工作区就后台预拉起 dsh：acp 冷启动实测 9-16s（冷盘 + Defender 扫描 + 插件装载），\n\t// 等用户点开 AGENT 面板再起就是一段转圈；prewarm 幂等，面板真开时直接复用待命进程。",
    "replace": "\n\t// the AGENT pane can run here: the bridge exists and AI is not turned off (same gate as LayoutControls)\n\tconst agentOn = $derived(!panelTabOff() && !!acpBridge());\n\n\tfunction openAssistantPaperBinding(event: Event) {\n\t\tif (!hasPaperVersions() || guest || fileMode.current || !workspaceRoot.current || !(event instanceof CustomEvent)) return;\n\t\tpaperAssistant.task = { root: workspaceRoot.current, request: event.detail };\n\t\tlayout.setAgentPane(true);\n\t}\n\n\t$effect(() => {\n\t\twindow.addEventListener(paperBindingEvent, openAssistantPaperBinding);\n\t\treturn () => window.removeEventListener(paperBindingEvent, openAssistantPaperBinding);\n\t});\n\n\t// 一进工作区就后台预拉起 dsh：acp 冷启动实测 9-16s（冷盘 + Defender 扫描 + 插件装载），\n\t// 等用户点开 AGENT 面板再起就是一段转圈；prewarm 幂等，面板真开时直接复用待命进程。"
  },
  {
    "id": "paper.workspace-chrome-3",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceChrome.svelte",
    "search": "\t\t\t{guest}\n\t\t\tbind:view={layout.sidebarView}\n\t\t\tscmBusy={scm.busy}\n\t\t\t{toc}\n\t\t\ttocFraction={layout.tocFraction}\n\t\t\thistoryFraction={layout.historyFraction}",
    "replace": "\t\t\t{guest}\n\t\t\tbind:view={layout.sidebarView}\n\t\t\tscmBusy={scm.busy}\n\t\t\tflushPaperEdits={actions.flushPaperEdits}\n\t\t\topenClonedPaper={actions.openClonedPaper}\n\t\t\t{toc}\n\t\t\ttocFraction={layout.tocFraction}\n\t\t\thistoryFraction={layout.historyFraction}"
  },
  {
    "id": "paper.workspace-sidebar-1",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceSidebar.svelte",
    "search": "\timport FileTree from '$lib/filetree/FileTree.svelte';\n\timport GlobalSearch from '$lib/search/GlobalSearch.svelte';\n\timport type { ReplaceSpec } from '$lib/search/replaceInFiles';\n\timport SourceControlPanel from '$lib/workspace/scm/ui/SourceControlPanel.svelte';\n\timport TableOfContents from './TableOfContents.svelte';\n\timport SidebarIconButton from './SidebarIconButton.svelte';",
    "replace": "\timport FileTree from '$lib/filetree/FileTree.svelte';\n\timport GlobalSearch from '$lib/search/GlobalSearch.svelte';\n\timport type { ReplaceSpec } from '$lib/search/replaceInFiles';\n\timport { hasPaperVersions } from '$lib/workspace/paperVersions';\n\timport PaperVersionsPanel from './PaperVersionsPanel.svelte';\n\timport SourceControlPanel from '$lib/workspace/scm/ui/SourceControlPanel.svelte';\n\timport TableOfContents from './TableOfContents.svelte';\n\timport SidebarIconButton from './SidebarIconButton.svelte';"
  },
  {
    "id": "paper.workspace-sidebar-2",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceSidebar.svelte",
    "search": "\t\tguest: boolean;\n\t\tview: 'explorer' | 'scm' | 'search';\n\t\tscmBusy: boolean;\n\t\t/** what the Contents pane under the tree lists */\n\t\ttoc: TocList;\n\t\ttocFraction: number;",
    "replace": "\t\tguest: boolean;\n\t\tview: 'explorer' | 'scm' | 'search';\n\t\tscmBusy: boolean;\n\t\tflushPaperEdits: () => Promise<boolean>;\n\t\topenClonedPaper: (path: string) => void;\n\t\t/** what the Contents pane under the tree lists */\n\t\ttoc: TocList;\n\t\ttocFraction: number;"
  },
  {
    "id": "paper.workspace-sidebar-3",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceSidebar.svelte",
    "search": "\t\tguest,\n\t\tview = $bindable(),\n\t\tscmBusy,\n\t\ttoc,\n\t\ttocFraction,\n\t\thistoryFraction,",
    "replace": "\t\tguest,\n\t\tview = $bindable(),\n\t\tscmBusy,\n\t\tflushPaperEdits,\n\t\topenClonedPaper,\n\t\ttoc,\n\t\ttocFraction,\n\t\thistoryFraction,"
  },
  {
    "id": "paper.workspace-sidebar-4",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceSidebar.svelte",
    "search": "\t\t\t\t\t{\n\t\t\t\t\t\tkey: 'scm',\n\t\t\t\t\t\ticon: GitBranch,\n\t\t\t\t\t\tlabel: m.wsview_source_control(),\n\t\t\t\t\t\tactive: view === 'scm',\n\t\t\t\t\t\t// not build output: it starts unticked, and every compile would leave a badge that never clears\n\t\t\t\t\t\tcount: gitChanges.current.filter((c) => !isBuildArtifact(c.path)).length,",
    "replace": "\t\t\t\t\t{\n\t\t\t\t\t\tkey: 'scm',\n\t\t\t\t\t\ticon: GitBranch,\n\t\t\t\t\t\tlabel: hasPaperVersions() ? '论文版本' : m.wsview_source_control(),\n\t\t\t\t\t\tactive: view === 'scm',\n\t\t\t\t\t\t// not build output: it starts unticked, and every compile would leave a badge that never clears\n\t\t\t\t\t\tcount: gitChanges.current.filter((c) => !isBuildArtifact(c.path)).length,"
  },
  {
    "id": "paper.workspace-sidebar-5",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceSidebar.svelte",
    "search": "\t\t\t<!-- the panel owns its own scrolling: it is two regions with a splitter between them, each\n\t\t     scrolling on its own, and an outer scroller here would fight both -->\n\t\t\t<div class=\"min-h-0 flex-1\">\n\t\t\t\t<SourceControlPanel\n\t\t\t\t\troot={workspaceRoot.current ?? ''}\n\t\t\t\t\tisRepo={isGitRepo.current}\n\t\t\t\t\tparentRepo={parentRepoToConfirm(workspaceRoot.current, gitRepoRoot.current)}\n\t\t\t\t\tonUseParentRepo={() => void useParentRepoNow(workspaceRoot.current)}\n\t\t\t\t\tgitMissing={gitMissing.current}\n\t\t\t\t\tonRecheckGit={scmRecheckGit}\n\t\t\t\t\toperation={gitOperation.current}\n\t\t\t\t\tbranch={gitBranch.current}\n\t\t\t\t\ttracking={gitTracking.current}\n\t\t\t\t\tahead={gitAhead.current}\n\t\t\t\t\tbehind={gitBehind.current}\n\t\t\t\t\thasCommits={gitHasCommits.current}\n\t\t\t\t\tdetached={gitDetached.current}\n\t\t\t\t\tchanges={gitChanges.current}\n\t\t\t\t\thistory={gitHistory.current}\n\t\t\t\t\thistoryError={gitHistoryError.current}\n\t\t\t\t\thistoryHasMore={gitHistoryHasMore.current}\n\t\t\t\t\tonShowMoreHistory={() => void showMoreGitHistory(workspaceRoot.current)}\n\t\t\t\t\tbusy={scmBusy}\n\t\t\t\t\tonInit={scmInit}\n\t\t\t\t\tonDiscard={scmDiscard}\n\t\t\t\t\tonCommit={scmCommit}\n\t\t\t\t\tonRestore={scmRestore}\n\t\t\t\t\tonIgnoreArtifacts={scmIgnoreArtifacts}\n\t\t\t\t\tonCompare={scmCompare}\n\t\t\t\t\tonLoadChanges={scmChangesSince}\n\t\t\t\t\tonOpenDiff={scmOpenDiff}\n\t\t\t\t\tonRefresh={onRefreshGit}\n\t\t\t\t\tonPublish={scmPublish}\n\t\t\t\t\tonSync={scmSync}\n\t\t\t\t\tonOpenConflict={scmOpenConflict}\n\t\t\t\t\tonFinishCombine={scmFinishCombine}\n\t\t\t\t\tonCancelCombine={scmCancelCombine}\n\t\t\t\t\t{historyFraction}\n\t\t\t\t\tbind:splitEl={scmSplitEl}\n\t\t\t\t\t{onStartHistoryResize}\n\t\t\t\t\t{onResizeHistoryByKey}\n\t\t\t\t/>\n\t\t\t</div>\n\t\t{:else}\n\t\t\t<div class=\"flex min-h-0 flex-1 flex-col\" bind:this={splitEl}>",
    "replace": "\t\t\t<!-- the panel owns its own scrolling: it is two regions with a splitter between them, each\n\t\t     scrolling on its own, and an outer scroller here would fight both -->\n\t\t\t<div class=\"min-h-0 flex-1\">\n\t\t\t\t{#if hasPaperVersions() && workspaceRoot.current}\n\t\t\t\t\t{#key workspaceRoot.current}\n\t\t\t\t\t\t<PaperVersionsPanel root={workspaceRoot.current} flush={flushPaperEdits} onClone={openClonedPaper} onChange={onRefreshTree} />\n\t\t\t\t\t{/key}\n\t\t\t\t{:else}\n\t\t\t\t\t<SourceControlPanel\n\t\t\t\t\t\troot={workspaceRoot.current ?? ''}\n\t\t\t\t\t\tisRepo={isGitRepo.current}\n\t\t\t\t\t\tparentRepo={parentRepoToConfirm(workspaceRoot.current, gitRepoRoot.current)}\n\t\t\t\t\t\tonUseParentRepo={() => void useParentRepoNow(workspaceRoot.current)}\n\t\t\t\t\t\tgitMissing={gitMissing.current}\n\t\t\t\t\t\tonRecheckGit={scmRecheckGit}\n\t\t\t\t\t\toperation={gitOperation.current}\n\t\t\t\t\t\tbranch={gitBranch.current}\n\t\t\t\t\t\ttracking={gitTracking.current}\n\t\t\t\t\t\tahead={gitAhead.current}\n\t\t\t\t\t\tbehind={gitBehind.current}\n\t\t\t\t\t\thasCommits={gitHasCommits.current}\n\t\t\t\t\t\tdetached={gitDetached.current}\n\t\t\t\t\t\tchanges={gitChanges.current}\n\t\t\t\t\t\thistory={gitHistory.current}\n\t\t\t\t\t\thistoryError={gitHistoryError.current}\n\t\t\t\t\t\thistoryHasMore={gitHistoryHasMore.current}\n\t\t\t\t\t\tonShowMoreHistory={() => void showMoreGitHistory(workspaceRoot.current)}\n\t\t\t\t\t\tbusy={scmBusy}\n\t\t\t\t\t\tonInit={scmInit}\n\t\t\t\t\t\tonDiscard={scmDiscard}\n\t\t\t\t\t\tonCommit={scmCommit}\n\t\t\t\t\t\tonRestore={scmRestore}\n\t\t\t\t\t\tonIgnoreArtifacts={scmIgnoreArtifacts}\n\t\t\t\t\t\tonCompare={scmCompare}\n\t\t\t\t\t\tonLoadChanges={scmChangesSince}\n\t\t\t\t\t\tonOpenDiff={scmOpenDiff}\n\t\t\t\t\t\tonRefresh={onRefreshGit}\n\t\t\t\t\t\tonPublish={scmPublish}\n\t\t\t\t\t\tonSync={scmSync}\n\t\t\t\t\t\tonOpenConflict={scmOpenConflict}\n\t\t\t\t\t\tonFinishCombine={scmFinishCombine}\n\t\t\t\t\t\tonCancelCombine={scmCancelCombine}\n\t\t\t\t\t\t{historyFraction}\n\t\t\t\t\t\tbind:splitEl={scmSplitEl}\n\t\t\t\t\t\t{onStartHistoryResize}\n\t\t\t\t\t\t{onResizeHistoryByKey}\n\t\t\t\t\t/>\n\t\t\t\t{/if}\n\t\t\t</div>\n\t\t{:else}\n\t\t\t<div class=\"flex min-h-0 flex-1 flex-col\" bind:this={splitEl}>"
  },
  {
    "id": "paper.workspace-view-1",
    "why": "接入 DSH 论文版本与受控远程连接，保留独立编辑器原有行为。",
    "file": "apps/texpile-editor/src/views/workspace/WorkspaceView.svelte",
    "search": "\t\treplaceInFolder: makeFolderReplace(replaceWiring)\n\t};\n\tconst actions = makeMainActions(actionDeps);\n\tconst chromeActions = makeChromeActions(actionDeps);\n\n\t// the Ctrl+K palette. Registered rather than passed down: it reaches roughly a dozen of these\n\t// actions, and threading that through WorkspaceChrome and WorkspaceMain to a dialog would touch",
    "replace": "\t\treplaceInFolder: makeFolderReplace(replaceWiring)\n\t};\n\tconst actions = makeMainActions(actionDeps);\n\tconst chromeActions = {\n\t\t...makeChromeActions(actionDeps),\n\t\tflushPaperEdits: async () => {\n\t\t\tawait saver.flushAndWait();\n\t\t\treturn saver.stranded().length === 0;\n\t\t},\n\t\topenClonedPaper: (path: string) => void files.folder.open(path)\n\t};\n\n\t// the Ctrl+K palette. Registered rather than passed down: it reaches roughly a dozen of these\n\t// actions, and threading that through WorkspaceChrome and WorkspaceMain to a dialog would touch"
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
