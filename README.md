# Typwriter

**A DeepSeek Harness (DSH) plugin that turns the editor into a Typst / LaTeX paper-writing workbench — with a DSH agent living in the sidebar.**

把 DSH 变成论文写作台：可视化编辑、实时预览、PDF 审阅，以及一个住侧栏里、能读你文献库的 DSH 智能体。

![Typwriter 工作区](docs/images/hero-workspace.png)

---

## 它能做什么

### ✍️ 论文级编辑面（继承自 [Texpile](https://github.com/texpile/texpile)）

- **可视化编辑**：所写即所得的 Typst 正文，公式双击进入 MathLive 编辑，悬停查看公式标签
- **实时预览**：tinymist 驱动的 PDF 预览，点击跳转、光标跟随；远页画布会释放、滚回时再画，超大文档按屏幕像素比渲染
- **源码 / 可视化双模**，三栏布局，右缘活动栏一键切换 **PDF 审阅 / AGENT 对话 / 代码修改**

### 🧩 表格、图片与公式

- **表格可视化**：选中单元格即出现行列操作，插入/删除列时保持其余列宽比例；列宽、对齐可拖拽，`Tab` 在单元格间移动
- **图片**：手输宽度与拖拽缩放走同一套宽度模型，插入失败会明确报错而不是静默
- **公式**：输入 `$…$` 直接转成行内公式；复制含行内公式的选区时，源码与渲染两侧都保留
- **计数**：中文、日文按字计词，不再把一串汉字算成一个词

### 📤 导出

- **保存 PDF**：PDF 工具栏「…」以及 **编辑 › 保存当前 PDF**（没有打开 PDF 时该项置灰）
- **导出 PDF / PNG / SVG**：Typst 自己的导出对话框，路径由系统「另存为」选择；Windows 用 PowerShell 对话框，macOS 用 `osascript`，Linux 需要 Zenity 或 KDialog
- **保存后自动出片**：显式保存 `.typ` 后按项目配置重建 PDF（`outputs.pdf` 优先，其次 `output/<main>.pdf`），自动保存不触发

### 🤖 AGENT 对话（接 DSH 本体）

![AGENT 面板](docs/images/agent-panel.png)

- 与 DSH 对话，**模型与思考强度切换**直接对齐 DSH 本体的模型列表（pi-ai 目录 ∩ 你的凭证），新对话即生效
- **会话历史**：查看 / 接续 / 归档过往对话
- 左侧文件树**拖文件进对话**即是上下文；空输入框自带「总结 / 润色 / 检查语法」快捷指令
- 进入 Typwriter 即后台**预热** agent 进程，打开面板不用等冷启动

#### 可选：连接本机 ACP 代理

默认继续用 DeepSeek Harness。在 **偏好设置 → AI 助手 → 本地 ACP** 查看宿主配置状态和配置说明；「已配置」不代表代理已登录。要接入其他代理，先在**运行 DSH 的机器和账号**下安装并登录支持 ACP v1（stdio）的代理。例如，安装 [Codex ACP 适配器](https://github.com/agentclientprotocol/codex-acp) 后，用 Codex CLI 执行 `codex login`。

启动 DSH 前，将 `TYPWRITER_LOCAL_ACP` 设为 JSON 数组：第一项为可执行文件的绝对路径，随后每项为一个原样传入的参数。重启 DSH，打开论文目录，在右侧 AGENT 面板顶部选 **Local ACP**。例如在 Linux/macOS：

```bash
TYPWRITER_LOCAL_ACP='["/absolute/path/to/codex-acp"]' dsh web --host 127.0.0.1 --port 4410 --no-open
```

Windows 使用绝对 `.exe` 路径；如果代理只提供 npm 的 `.cmd`，用 `node.exe` 的绝对路径加上代理 JS 入口的绝对路径。启动器不会执行 shell、展开参数或从网页接受命令。删除环境变量并重启即可关闭入口。

代理运行在论文目录，但仍拥有宿主账号及代理自身配置允许的权限；论文目录不是沙箱。只在信任该代理和可访问 DSH 的用户时启用。Typwriter 不会自动接受 ACP 授权，也不代代理读写文件或运行终端命令。模型、权限模式和历史仅在代理支持时显示；历史只列当前论文目录。登录和凭证由代理自己管理，不要把凭证放进启动参数。

### 🔌 MCP 外接工具（如 Zotero 文献库）

![偏好设置 · MCP 管理](docs/images/prefs-mcp.png)

在 **偏好设置 → AI 助手 → MCP 服务器** 里添加任意 streamable-http MCP 端点，AGENT 即获得其全部工具。内置 **「+ Zotero 文献库」一键接入**（自动读取 [llm-for-zotero](https://github.com/yilewang/llm-for-zotero) 的凭证）——检索文献、读条目、写笔记、打标签、导入，直接在论文对话里完成。

### 🧠 论文助手预设

人格（系统提示）+ 预载技能 / 插件选择器，读的是**本机 DSH 真实清单**（`~/.dsh`），不是写死的列表。

## 安装

入口在 DSH 侧栏：**插件 → Typst 写作台**（插件按钮下方）。

![DSH 侧栏入口](docs/images/dsh-entry.png)

### 从 npm 安装（推荐）

```bash
dsh plugin add dsh-typwriter
```

> npm 包里不带 `typst` / `tinymist` 二进制。首次使用时在 **偏好设置 → 工具链** 里点「安装」，
> 插件会按平台下载官方版本（tinymist 0.15.12 / typst 0.15.1）并校验可运行；也仍然支持自己把
> 它们放进 PATH 或 `plugin/dsh-typwriter/bin/`。手动下载见
> [typst releases](https://github.com/typst/typst/releases) / [tinymist releases](https://github.com/Myriad-Dreamin/tinymist/releases)。

### 从源码构建

```bash
# 1) 构建前端（Node ≥ 24, pnpm ≥ 9）
pnpm install
pnpm --filter texpile-editor exec vite build --outDir dist-typwriter --base /typwriter/app/

# 2) 拷入插件目录
mkdir -p plugin/dsh-typwriter/app
cp -r apps/texpile-editor/dist-typwriter/. plugin/dsh-typwriter/app/

# 3) 在仓库根目录装进 DSH 的 web profile 并启动
dsh plugin --profile web add "link:$PWD/plugin/dsh-typwriter"
dsh web --host 127.0.0.1 --port 4410 --no-open
```

在同一台机器的浏览器打开 DSH 打印的链接，然后从侧栏进入 Typwriter。Linux 可使用 DSH Web；DSH Desktop 0.2.2-rc.5 没有 Linux 版。Linux 的单文件导出对话框需要宿主有图形会话，并安装 Zenity 或 KDialog；「在文件管理器中显示」需要 `xdg-open`。

**工具链**：需要 `typst` 与 `tinymist` 在 PATH 或 `plugin/dsh-typwriter/bin/`（不入库，52 MB + 64 MB，见 [typst releases](https://github.com/typst/typst/releases) / [tinymist releases](https://github.com/Myriad-Dreamin/tinymist/releases)；验证版本 typst 0.15.1 / tinymist 0.15.12）。

## 架构

```
DSH 宿主（桌面 / Web，同一套）
 └─ plugin/dsh-typwriter
     ├─ src/host/*.js      宿主半片：/typwriter 静态路由 + RPC + SSE 事件总线
     │                      └─ 子进程：tinymist（LSP+预览）· typst（编译）· dsh --profile acp（AGENT）
     ├─ src/browser/shim.js 浏览器垫片：window.texpileNative* → HTTP/SSE，Texpile 渲染端零改动
     ├─ src/client/index.js DSH 入口注册（侧栏按钮 + 主区 iframe）
     └─ app/                构建好的编辑器 SPA
```

- 渲染端在**同源 iframe** 里跑，Tailwind 不污染 DSH 主题
- 所有单向事件（LSP 帧、终端输出、AGENT 事件）走一条 SSE 流
- 对 Texpile 上游的每一处修改都记录在 `scripts/patches.mjs`（`--list` 可查），改动守则见 [`PATCHING.md`](PATCHING.md)

## 开发调试

```bash
node plugin/dsh-typwriter/scripts/dev-server.mjs 4400 [论文目录]   # 独立宿主，免装进 DSH
pnpm run preflight                                                # 补丁锚点 + svelte 结构检查（≈1 s）
pnpm --filter texpile-editor check && pnpm --filter texpile-editor lint && pnpm --filter texpile-editor testonce
```

设计与验收记录（中文）在 [`docs/typwriter/`](docs/typwriter/)。

## 已知限制

- **宿主代码变更需要重启 DSH**：插件宿主（Node 侧）随 DSH 启动加载，只重开面板不会生效；面板顶部会在宿主落后于磁盘代码时提示
- Electron 集成测试套件尚未适配本 fork（CI 中已停用，见 `.github/workflows/test.yml`）
- macOS 应用图标未提供（随上游品牌素材一并移除）
- Linux 的单文件导出对话框需要图形会话与 Zenity / KDialog；「在文件管理器中显示」需要 `xdg-open`

## 安装体积（slim 包）

插件默认提供一个精简 app 包：只保留 Typst 工作台需要的编辑器/预览/AGENT 资源，去掉 Texpile
完整版里可选的 Grammarly 类功能资产：

| 被剪掉的内容 | 大小 |
|---|---:|
| `app/assets/data/`（CTAN LaTeX 包元数据，约 6900 个文件） | 23 MB |
| `app/spell/`（8 种非英语 CSpell 词典） | 14 MB |
| `app/assets/harper_wasm_*.wasm`（Harper 英语语法检查） | 19 MB |
| 启动页演示视频 | 1.4 MB |

瘦身后 app 约 **23 MB / 640 个文件**（原约 81 MB / 7500 个），Typst 编辑、编译、预览和 AGENT
面板不受影响；LaTeX 补全退化为内置基础表，拼写/语法检查关闭（这两个能力已在 1.7.7 起下线）。

构建时在打包前执行：

```bash
node plugin/dsh-typwriter/scripts/prune-app.mjs plugin/dsh-typwriter/app
```

## 与 Texpile 的关系

Typwriter 是 [Texpile](https://github.com/texpile/texpile) 的 **AGPL-3.0 fork**，编辑面来自 Texpile；本 fork 贡献了宿主桥接、AGENT 面板、MCP 管理与布局增强。

> 本项目与 Texpile 项目**无隶属、无背书关系**。"Texpile" 名称与标志为其商标；本 fork 使用**自己的名称与原创美术**。见 [`NOTICE`](NOTICE)。

## 许可

**AGPL-3.0** —— 见 [`LICENSE`](LICENSE)。作为 Texpile 的衍生作品，我们的修改同样适用该许可；若以网络服务形式运行修改版，AGPL §13 要求向用户提供对应源码。
