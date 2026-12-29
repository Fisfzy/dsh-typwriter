// RPC 派发：把渲染端 `window.texpileNative.*` 的调用映射到宿主实现。
// 通道名与 electron/preload.ts 里的 ipcRenderer.invoke 通道一一对应，
// 所以 shim 可以直接把 fn 名字透传过来。
import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import * as fsops from './fsops.js';
import * as agentlist from './agentlist.js';
import * as mcplist from './mcplist.js';
import * as wordexport from './wordexport.js';
import * as permissions from './permissions.js';
import { textProposalRunner } from './textProposal.js';
import { TinymistInstaller } from './tinymist.js';
import { TypstProjectCompiler } from './typst-compile.js';
import { saveFileDialog } from './dialog.js';
import { dshHome } from './state.js';
import { preparedPreviewHtml } from './previewPage.js';
import { findExecutable, findTinymist, userToolDirs } from './programs.js';
import { SETTING_KEYS, TypstBackendController } from './backend.js';
import { GIT_CHANNELS, createGitEngine } from './git.js';
import { LocalHistory, historyPath, historyText } from './localHistory.js';
import { createAcademicHandlers } from './academic-rpc.js';

/** 需要"真实现"的通道→实现表；其余走桩 */
let originHint = '';
/** index.js 在转发 /api/rpc 时回报 app 页面的 Origin（web=http://127.0.0.1:port，桌面=dsh-app://app）。 */
export function setOriginHint(h) {
	originHint = String(h ?? '');
}

export function createDispatch({
	store,
	terminals,
	lsp,
	acp,
	appDir,
	binDir,
	clearPendingLsp,
	previewServer,
	pickDirectory,
	logger,
	watcher,
	emit,
	getExtraDirs,
  // 可选：Git 围栏的允许根（不给则只认当前打开的论文目录）；本地历史的数据目录（不给则用 store 的）；
  // 插件版本（进学术查询的 User-Agent：Typwriter/<version>，不给则是 Typwriter/0）
  getAllowedRoots,
  historyDir,
  version
}) {
  const toolDirs = typeof getExtraDirs === 'function' ? getExtraDirs : () => userToolDirs(store?.state?.settings);
  // 选择器列出的是论文助手实际会看到的家目录：与 index.js 里 ACP 的 env() 同一规则
  const agentHome = async () => {
    const s = await store.getSettings();
    if (s.agentInheritHostPlugins === false) return join(dshHome(), 'typwriter-agent');
    return dshHome();
  };

  // 保存 .typ 之后把磁盘上的 PDF 重新生成：只在显式保存（保存命令 / Ctrl+S）时由前端调用，
  // 自动保存只写源码。实时预览只在内存里，磁盘上的 PDF 不会自己更新。
  const typstCompiler = new TypstProjectCompiler({ binDir, logger, store, getExtraDirs: toolDirs });
	const backend = new TypstBackendController({ store, lsp, previewServer, emit, logger });

  // 自带 tinymist 的安装器：插件包不再随附 bin/，所以「安装」必须真的能装（issue #22）
  const tinymistProbes = new Map();
  const tinymist = new TinymistInstaller({
    binDir,
    emit,
    logger,
    probe: () => tinymistInfo(findTinymist(binDir, true), tinymistProbes),
    forget: () => tinymistProbes.clear(),
    beforeRemove: () => lsp.stop()
  });

  const textProposals = textProposalRunner(binDir);

  const handlers = {
    // ---- 设置 / 启动 ----
    'settings:get': () => store.getSettings(),
    'settings:set': (partial) => store.setSettings(partial),
		'settings:replace': async (full) => {
			const current = await store.getSettings();
			const preserved = Object.fromEntries(
				Object.values(SETTING_KEYS)
					.filter((key) => key in current)
					.map((key) => [key, current[key]])
			);
			await store.save({ settings: { ...(full || {}), ...preserved } });
		},
		'typst:backend:getSettings': () => backend.getSettings(),
		'typst:backend:setSettings': (partial) => backend.updateSettings(partial),
		'typst:backend:visibility': (visible) => backend.setVisible(visible),
    'window:bootstrap': async () => ({
      open: (await store.getActiveRoot()) ? { kind: 'folder', path: await store.getActiveRoot() } : null,
      settings: await store.getSettings()
    }),
    'session:claimStartupTasks': () => true,

    // ---- 对话框 ----
    // 目录选择走 DSH 平台的 directoryPicker 服务（desktop 是原生 IFileOpenDialog，
    // remote 场景是 browse 后端）。以前这里直接返回 null，界面上的「打开文件夹」
    // 就永远打不开别的目录——实机安装的第一个故障。
    'dialog:openFolder': async () => {
      try {
        const picked = (await pickDirectory?.()) ?? null;
        logger?.write?.(`[dialog] openFolder -> ${picked ?? 'null'}`);
        return picked;
      } catch (e) {
        logger?.write?.(`[dialog] openFolder failed: ${e?.message || e}`);
        console.error('[typwriter] open folder dialog failed:', e?.message || e);
        return null;
      }
    },
    'dialog:pickFolder': async () => {
      try {
        return (await pickDirectory?.()) ?? null;
      } catch (e) {
        console.error('[typwriter] pick folder dialog failed:', e?.message || e);
        return null;
      }
    },
    // 原生「保存为…」：Typst 的导出入口（pickExportTarget）要它；平台只给目录选择器，
    // 单文件保存由 host/dialog.js 弹系统对话框（Windows/macOS，其它平台返回 null）
    'dialog:saveFile': (opts) => saveFileDialog({ ...(opts || {}), logger }),
    // 平台只提供目录选择器，没有「选任意已有文件」的能力；返回 null 让渲染端静默跳过
    'dialog:pickFile': () => null,
    'dialog:messageBox': () => null,
    'menu:popup': () => null,

    // ---- 工作区 ----
    // claim 是"这个目录现在归我"：落盘 + 起文件监视（外部改动靠它通知渲染端）
    'workspace:claim': async (root) => {
      if (typeof root === 'string' && root.trim()) {
        await store.setActiveRoot(root);
        watcher?.setRoot(root);
      }
      return { ok: true };
    },
    // 关闭工作区：清掉落盘的 activeRoot 并停止监视，下次打开回到开始页
    'workspace:release': async () => {
      watcher?.stop();
      await store.setActiveRoot(null);
      return { ok: true };
    },
    'shell:revealItem': async (path) => {
      const target = String(path || '');
      if (!target) return { ok: false, error: 'missing path' };
      try {
        let child;
        if (process.platform === 'win32') {
          // /select, 与路径必须是两个 argv 元素；detached 避免拖住宿主
          child = spawn('explorer.exe', ['/select,', target], { detached: true, stdio: 'ignore', windowsHide: true });
        } else if (process.platform === 'darwin') {
          child = spawn('open', ['-R', target], { detached: true, stdio: 'ignore' });
        } else {
          const absolute = resolve(target);
					const isDirectory = await stat(absolute).then(
						(s) => s.isDirectory(),
						() => false
					);
          child = spawn('xdg-open', [isDirectory ? absolute : dirname(absolute)], { detached: true, stdio: 'ignore' });
        }
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
        child.unref();
        return { ok: true };
      } catch (e) {
        logger?.write?.(`[reveal] ${e?.message || e}`);
        return { ok: false, error: String(e?.message || e) };
      }
    },

    // ---- 文件系统 ----
    'fs:scan': (root, exts) => fsops.fsScan(root, exts),
    'fs:tree': (root) => fsops.fsTree(root),
    'fs:treeScan': (root, exts) => fsops.fsTreeScan(root, exts),
    'fs:read': (path) => fsops.fsRead(path),
    'fs:write': async (path, content) => fsops.fsWrite(path, content),
    'fs:writeBinary': (path, bytes) => fsops.fsWriteBinary(path, bytes),
    'fs:stat': (path) => fsops.fsStat(path),
    'fs:probe': (path) => fsops.fsProbe(path),
    'fs:op': (body) => fsops.fsOp(body),
    'fs:trash': (body) => fsops.fsTrash(body),
    'fs:purgeUndo': () => fsops.fsPurgeUndo(),
    'fs:search': (root, q, regex, caseSensitive) => fsops.fsSearch(root, q, regex, caseSensitive),
    'fs:realRelative': (root, rel) => fsops.fsRealRelative(root, rel),
    'fs:formatLatex': (path, text) => fsops.fsFormatLatex(path, text),

    // ---- Typst 出片（保存命令 / Ctrl+S 触发；自动保存不出片） ----
    'typst:compile': async (opts = {}) => {
      const root = typeof opts?.root === 'string' && opts.root ? opts.root : await store.getActiveRoot();
      if (!root) return { ok: false, error: 'no-workspace', ms: 0 };
      return typstCompiler.compile(root, { saved: typeof opts?.path === 'string' ? opts.path : undefined });
    },

    // ---- 终端（= 编译通道） ----
    'terminal:available': () => terminals.available(),
    'terminal:spawn': (opts) => terminals.spawn(opts),
		'terminal:input': (opts) => {
			terminals.input(opts);
			return { ok: true };
		},
		'terminal:resize': (opts) => {
			terminals.resize(opts);
			return { ok: true };
		},
    'terminal:interrupt': (opts) => terminals.interrupt(opts),
		'terminal:kill': (opts) => {
			terminals.kill(opts);
			return { ok: true };
		},

    // ---- Typst 工具链 ----
    // 形状必须与 Texpile 的 TinymistInfo 完全一致：{command, version, typstVersion, source}。
    // 少 version 时 Preferences 会把内置 tinymist 判成「无法运行」，typstVersion/source
    // 缺了则详情行显示 "null (Typst undefined, ...)"——这也是"连不上 tinymist"观感的一部分。
    'typst:resolve': () => tinymistInfo(findTinymist(binDir, false, toolDirs()), tinymistProbes),
    // 形状见 app.d.ts 的 ManagedTinymistStatus：{pinned, supported, installed, step}
    'typst:tinymist:status': () => tinymist.status(),
    // 插件包不带 bin/（见 tinymist.js 的头注），这里是真的下载安装：进度走 SSE
    // typst:tinymist:progress，结果走 typst:tinymist:finished
    'typst:tinymist:install': () => tinymist.install(),
    'typst:tinymist:remove': () => tinymist.remove(),
    'typst:tinymist:cancel': () => {
      tinymist.cancel();
      return null;
    },
    'typst:packageFiles': () => null,

    // ---- 工具链探测（Preferences › Toolchain 的数据源） ----
    // 返回类型必须对齐 Texpile：probeToolchain → ToolProbe[]，distros → ToolDistro[]，
    // dirForms → 单个对象。以前这些通道返回 null，toolchainProbe.run() 会把 probes 置成
    // null，Preferences 一渲染就 TypeError——观感上就是"工具链/ tinymist 连不上"。
    'toolchain:probe': (opts) => probeTools(binDir, !!(opts && opts.refresh), toolDirs()),
    'toolchain:distros': () => [],
    'toolchain:dirForms': (entry) => dirForms(entry),

    // ---- 诊断：页面/桥脚本把关键阶段写进宿主日志（桌面端没有 DevTools 时靠它定位） ----
    'debug:log': (text) => {
      try {
        logger?.write?.('[app] ' + String(text).slice(0, 4000));
      } catch {
        /* ignore */
      }
      return null;
    },

    // ---- tinymist LSP：补全/诊断/悬停，以及预览（点击跳转靠它） ----
		'typst:lsp:start': async (root) => {
			const settings = await backend.getSettings();
			if (!settings.enabled) return { ok: false, error: 'Typst backend is disabled', settings };
      if (typeof clearPendingLsp === 'function') clearPendingLsp();
			const result = lsp.start(root);
			return { ...result, settings: { enabled: settings.enabled, autoSleep: settings.autoSleep } };
		},
		'typst:lsp:send': (json) => {
			backend.noteActivity();
			if (store.state?.settings?.typstBackendEnabled !== false) lsp.send(json);
			return null;
		},
		'typst:lsp:stop': () => {
			lsp.stop();
			previewServer?.close();
			return null;
    },

	// ---- Typst 实时预览 ----
	// 预览页从本机 loopback http 原点提供（previewServer.js）。原因只有一个：tinymist 的
	// 数据面会校验 WebSocket 握手的 Origin，且只接受它自己、vscode-webview:// 与
	// http://127.0.0.1 / http://localhost 上的页面。DSH 桌面端的页面原点是 dsh-app://app，
	// 同源提供会被 tinymist 直接断开（1006）→ 界面报「预览页面无法连接到 tinymist」。
	'typst:preview:prepare': async (opts = {}) => {
			if (!(await backend.getSettings()).enabled) return { ok: false, error: 'Typst backend is disabled' };
		const host = opts && typeof opts.host === 'string' ? opts.host : null;
		if (!host) return { ok: false, error: 'missing preview host' };
		if (!/^127\.0\.0\.1:\d+$/.test(host)) return { ok: false, error: 'refusing a non-loopback preview host' };
		// web 宿主（app 原点是 http://127.0.0.1/localhost）优先同源页：画布框选的合成角点
		// 只在同源页生效（loopback 跨源页不触发查看器点击处理，实测）。桌面宿主
		// （dsh-app://app 原点）必须走 loopback（tinymist 校验 Origin，同源被断连）。
		// origin 由 shim 显式上报（同源 fetch 的 Origin 头可能缺省，不可靠）。
		const preferSameOrigin = /https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(opts.origin || ''));
		try {
			if (preferSameOrigin) {
				const q = new URLSearchParams({
					host,
					bg: String(opts.background ?? '#ffffff'),
					fg: String(opts.foreground ?? '#000000'),
					thumb: String(opts.scrollbarThumb ?? '#888888'),
					radius: String(opts.scrollbarRadius ?? 6),
					dark: opts.dark ? '1' : '0'
				});
				return { ok: true, url: `/typwriter/preview-page?${q.toString()}`, sameOrigin: true };
			}
			const html = await preparedPreviewHtml({
				host,
				background: String(opts.background ?? '#ffffff'),
				foreground: String(opts.foreground ?? '#000000'),
				scrollbarThumb: String(opts.scrollbarThumb ?? '#888888'),
				scrollbarRadius: opts.scrollbarRadius ?? 6,
				dark: opts.dark === true || opts.dark === '1' || opts.dark === 'true'
			});
			if (!previewServer) {
				// 没有 loopback 服务时的退路：老的同源地址（只在 http 原点的宿主里可用）
				const q = new URLSearchParams({
					host,
					bg: String(opts.background ?? '#ffffff'),
					fg: String(opts.foreground ?? '#000000'),
					thumb: String(opts.scrollbarThumb ?? '#888888'),
					radius: String(opts.scrollbarRadius ?? 6),
					dark: opts.dark ? '1' : '0'
				});
				return { ok: true, url: `/typwriter/preview-page?${q.toString()}`, sameOrigin: true };
			}
			const url = await previewServer.serve(html);
			logger?.write?.(`[preview] prepared ${host} -> ${url}`);
			return { ok: true, url };
		} catch (e) {
			logger?.write?.(`[preview] prepare failed host=${host}: ${String(e?.message || e)}`);
			return { ok: false, error: String(e?.message || e) };
		}
	},
    'typst:preview:release': () => null,
    'typst:preview:pageHtml': () => ({ ok: false, error: 'unsupported' }),
    'typst:preview:prepareGuest': () => ({ ok: false, error: 'unsupported' }),
    'typst:relay:open': () => null,
    'typst:relay:send': () => null,
    'typst:relay:close': () => null,

    // ---- ACP：底部 Agent 面板（这里接的是 DSH） ----
    'acp:detect': () => acp.detect(),
    'acp:start': () => acp.start(),
    // 预热：dsh --profile acp 冷启动实测 9-16s（node_modules 冷读 + Defender 扫描 + 插件装载），
    // 用户打开 Typwriter 时就把它拉起待命，之后点开 AGENT 面板即秒进。start() 幂等：
    // 已活复用、并发复用，面板真开时不会二次起动
    'acp:prewarm': async () => {
      const root = store.state?.activeRoot;
      if (!root) return { ok: false, reason: 'no-folder' };
      try {
        const st = await acp.start();
        return st?.ok ? { ok: true } : st;
      } catch (e) {
        return { ok: false, error: String(e?.message || e) };
      }
    },
    'acp:prompt': (blocks) => acp.prompt(blocks),
		'acp:cancel': () => {
			acp.cancel();
			return null;
		},
		'acp:answer': (body) => {
			acp.answer(body?.id, body?.optionId ?? null);
			return null;
		},
    'acp:config': (body) => acp.setConfig(body?.configId, body?.value),
    'acp:chats': () => acp.chats(),
    'acp:openChat': (id) => acp.openChat(id),
		'acp:close': () => {
			acp.close();
			return null;
		},
    // 润色用的命令行 agent：DSH 走 `--profile headless`（一句话任务、文本输出）
    'agent:detect': () => ({ claude: false, codex: false, agy: false, dsh: true }),
    // 预设选择器的数据源：读本机 DSH 的技能 / 插件
    'agent:listSkills': async () => ({ ok: true, skills: await agentlist.listSkills(await agentHome()) }),
    'agent:listPlugins': async () => ({ ok: true, plugins: await agentlist.listPlugins(await agentHome()) }),
    // AGENT 工具栏的模型 / 思考强度（写 <home>/settings.json，新 agent 生效）
    'agent:modelInfo': async () => ({ ok: true, ...(await agentlist.modelInfo(await agentHome())) }),
    'agent:setModel': async (sel) => ({ ok: true, ...(await agentlist.setModel(await agentHome(), sel || {})) }),
    // MCP 服务器管理（配置存插件设置，生成 DSH profile patch；改动重启对话生效）
    'agent:mcpList': async () => {
      const s = await store.getSettings();
      return { ok: true, servers: await mcplist.mcpList(s) };
    },
    'agent:mcpSet': async (servers) => {
      const r = await mcplist.mcpSet(servers || [], dshHome());
      // 配置的源头是插件设置：patch 是派生物，两边一起落
      await store.setSettings({ mcpServers: r.servers });
      return { ok: true, servers: r.servers };
    },
    'agent:mcpTest': async (server) => mcplist.mcpTest(server || {}),
    'agent:zoteroToken': async () => ({ ok: true, token: await mcplist.zoteroMcpToken() }),
    // Word 导出（L2Word 流水线）：环境体检 + skill 部署（AGENT 对话按 skill 驱动五阶段）
    'wordExport:doctor': async () => wordexport.doctor(),
    'wordExport:deploySkill': async () => wordexport.deploySkill(dshHome),
    'wordExport:skillDeployed': async () => ({ ok: true, deployed: wordexport.skillDeployed(dshHome) }),
    // AGENT 会话权限预设（面板下拉；写 profile patch 的 defaultPreset，新对话生效）
    'agent:permissionGet': async () => permissions.permissionGet(dshHome()),
    'agent:permissionSet': async (preset) => permissions.permissionSet(dshHome(), preset),
    'agent:run': (body) => textProposals.run(body || {}),
    'agent:cancel': (id) => textProposals.cancel(id),

    // ---- 更新：不支持 ----
    'update:check': () => ({ status: 'unsupported' })
  };

  // ---- Git：沙箱引擎替换掉上游的桩 ----
  // 每个根目录与文件参数都在引擎里限制到允许根内（越界即 EACCES，与 fs:* 一致）；分支名 / 版本号 /
  // 远端名先校验再进 argv。允许根 = 调用方给的（index.js 的 claimedRoots）+ 当前打开的论文目录。
  const gitAllowedRoots = async () => {
    const roots = typeof getAllowedRoots === 'function' ? await getAllowedRoots() : [];
    const active = store ? await store.getActiveRoot() : null;
    return [...new Set([...(Array.isArray(roots) ? roots : []), ...(active ? [active] : [])])];
  };
  const git = createGitEngine({ allowedRoots: gitAllowedRoots });
  for (const [channel, method] of Object.entries(GIT_CHANNELS)) {
    handlers[channel] = (...args) => git[method](...args);
  }
  // 克隆是唯一边跑边报进度、且能被停下的 git 调用：进度走同一条 SSE（面板用 onGitCloneProgress 订阅）。
  // 目标文件夹的父目录与其它根参数一样被围栏：克隆会在磁盘上写一整棵目录树
  handlers['git:clone'] = (url, parent, name, opts) =>
    git.gitClone(
      url,
      parent,
      name,
      opts && typeof opts === 'object' ? opts : {},
      (p) => emit?.('git:cloneProgress', p)
    );

  // ---- 本地历史：按 VS Code 的方式放在插件自己的数据目录，不在项目里 ----
  const historyHome = historyDir || join(store?.root || join(dshHome(), 'typwriter'), 'history');
  let historyStore = null;
  const history = () => (historyStore ??= new LocalHistory(historyHome));
  // 偏好设置里关掉「保留本地历史」后窗口还会问；重命名的条目是在这里写的，不是窗口
  const historyRecording = async () => (store ? (await store.getSettings()).localHistory : undefined) !== false;
  handlers['history:add'] = async (p, content, source) =>
    (await historyRecording()) ? history().add(historyPath(p), historyText(content), source === undefined ? undefined : historyText(source, 200)) : null;
  handlers['history:list'] = (p) => history().list(historyPath(p));
  handlers['history:read'] = (p, id) => history().read(historyPath(p), historyText(id, 64));
  handlers['history:remove'] = (p, id) => history().remove(historyPath(p), historyText(id, 64));
  handlers['history:rename'] = (p, id, label) => history().rename(historyPath(p), historyText(id, 64), historyText(label, 200));
  handlers['history:removeAll'] = () => history().removeAll();
  // 项目里有历史的文件，以及每个文件是否还在
  handlers['history:all'] = async (root) =>
    (await history().all(historyPath(root))).map((f) => ({ ...f, exists: existsSync(f.resource) }));
  // 条目无论如何都跟着走：关掉时留下的不能被一次重命名困住
  handlers['history:move'] = async (from, to) => history().move(historyPath(from), historyPath(to), await historyRecording());
  handlers['history:usage'] = () => history().usage();
  // 按时间与总量上限修剪：启动一分钟后一次，而不是每次保存；之后开着的窗口每天一次
  const pruneHistory = () => void history().prune().catch(() => {});
  const pruneSoon = setTimeout(pruneHistory, 60_000);
  pruneSoon.unref?.();
  const pruneDaily = setInterval(pruneHistory, 24 * 60 * 60_000);
  pruneDaily.unref?.();

  // ---- 学术写作：Zotero（Better BibTeX）、DOI / ISBN / PMID 查询、模板（用户存档 + Typst Universe 画廊）----
  // 模板存在插件自己的数据目录（store.root，与本地历史同一个家；没有 store 时退回 $DSH_HOME/typwriter）。
  // root 的围栏与 Git 共用上面那份允许根：每次调用现取，用户换了论文目录后新目录立刻放行、旧目录立刻收回。
  // 画廊按本机 tinymist 的 Typst 版本过滤需要更新编译器的模板（探测结果与 typst:resolve 共用缓存；
  // 没装 tinymist 或探测不到时不过滤）。
  const academic = createAcademicHandlers({
    dataDir: store?.root || join(dshHome(), 'typwriter'),
    allowedRoots: gitAllowedRoots,
    logger,
    version,
    getTypstVersion: async () =>
      (await tinymistInfo(findTinymist(binDir, false, toolDirs()), tinymistProbes))?.typstVersion ?? null
  });
  Object.assign(handlers, academic);

  // 无害桩：只要返回 ok / null，渲染端就会静默跳过
  const SILENT = new Set([
		'window:appearance',
		'window:close',
		'window:close-decision',
		'window:cursorScreenPoint',
		'window:glassWorks',
		'window:isMaximized',
		'window:menu-state',
		'window:minimize',
		'window:new',
		'window:openFolderNew',
		'window:overlay',
		'window:reload-workspace',
		'window:setGlass',
		'window:setZoom',
		'window:toggle-devtools',
		'window:toggleMaximize',
		'startup:mainStats',
		'toolchain:texBib',
		'mcp:status',
		'mcp:setEnabled',
		'mcp:publishState',
		'acp:detect'
  ]);

  async function call(fn, args) {
    if (typeof fn !== 'string') throw new Error('missing fn');
    if (process.env.TYPWRITER_TRACE) {
      console.log(`[rpc] ${fn} ${JSON.stringify(args || []).slice(0, 140)}`);
    }
    const h = handlers[fn];
    if (h) return await h(...args);
    if (SILENT.has(fn)) return null;
    throw new Error(`typwriter: 未实现的通道 ${fn}`);
  }

  return {
    call,
    handlers,
    SILENT,
    typstCompiler,
    git,
    dispose: () => {
      clearTimeout(pruneSoon);
      clearInterval(pruneDaily);
      git.gitCancelClone();
      backend.dispose();
    }
  };
}

/** tinymist --version 只跑一次：结果缓存，`source` 是 Texpile 的 TinymistInfo 契约字段。
 *  必须是异步的：宿主与整个 DSH 共用一条事件循环，同步 spawn 会把面板正要加载的那批静态文件
 *  全卡在后面（杀毒软件第一次扫一个大体积 exe 可能要好几秒）。 */
function tinymistInfo(program, probes) {
  if (!program) return null;
  const { command, source } = program;
  if (probes.has(command)) return probes.get(command);
  const probe = (async () => {
    let out = '';
    try {
      out = await runVersion(command);
    } catch {
      return null;
    }
		const version = /Build Git Describe:\s*v?([0-9][^\s]*)/i.exec(out)?.[1] ?? /^\s*tinymist\s+v?([0-9][^\s]*)/im.exec(out)?.[1] ?? null;
    const typstVersion = /Typst Version:\s*v?([0-9][^\s]*)/i.exec(out)?.[1] ?? null;
    return {
      command,
      version: version ?? 'unknown',
      typstVersion: typstVersion ?? 'unknown',
      source
    };
  })();
  probes.set(command, probe);
  return probe;
}

function runVersion(command) {
  return new Promise((resolve, reject) => {
    execFile(command, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/** Preferences 里逐行显示的探测结果；tinymist 单独走 typst:resolve，这里不重复。
 *  每次进面板都会问一遍，结果缓存十分钟；`refresh` 强制重探。 */
const PROBE_TOOLS = ['latexmk', 'pdflatex', 'lualatex', 'xelatex', 'biber', 'bibtex', 'latexindent', 'synctex', 'git'];
const PROBE_TTL_MS = 10 * 60_000;
let probeCache = { key: '', at: 0, value: null };

async function probeTools(binDir, refresh = false, extraDirs = []) {
  const key = JSON.stringify([String(binDir || ''), extraDirs]);
  const cached = probeCache.key === key && probeCache.value && Date.now() - probeCache.at < PROBE_TTL_MS ? probeCache.value : null;
  if (cached && !refresh) return cached;
  const value = await Promise.all(
    PROBE_TOOLS.map(async (id) => {
      const command = findExecutable(id, { binDir, extraDirs });
      return command
        ? { id, found: true, command, detail: command }
        : { id, found: false, command: id };
    })
  );
  probeCache = { key, at: Date.now(), value };
  return value;
}

/** toolchain:dirForms —— Texpile 用它把设置里的目录写法补成绝对/真实路径 */
function dirForms(entry) {
  const text = String(entry ?? '').trim();
  const absolute = text ? resolve(text) : '';
  let real = absolute;
  try {
    real = realpathSync(absolute);
  } catch {
    /* 目录不存在：real 与 absolute 相同即可 */
  }
  return {
    absolute,
    // 网页宿主没有"便携版应用"概念，永远返回绝对路径写法
    relative: null,
    exists: !!absolute && existsSync(absolute),
    real
  };
}
