// 宿主接线实测：不经过 DSH，直接用真实的 LspHost / TypstProjectCompiler / Terminals，
// 在「下载不可能」的条件下（缓存目录指向一个用不了的位置）看三条路径能不能用内置的 pelermaid 出图。
// 变量没传到，编译就会在 import 那行报 package not found——所以出图即证明接线是通的。
//   node scripts/test-typst-packages-wiring.mjs [插件根目录]
// 需要 bin/ 里有 tinymist（publish 的检出里没有，运行副本里有）；没有就说明情况并成功退出。
// 只写临时目录：临时工程、临时 pid 账本（不碰真实宿主正在用的进程账本）。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { LspHost } from '../src/host/lsp.js';
import { Terminals } from '../src/host/term.js';
import { TypstProjectCompiler } from '../src/host/typst-compile.js';
import { typstPackageEnv } from '../src/host/typstPackages.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(process.argv[2] || join(HERE, '..'));
const BIN_DIR = join(PLUGIN_ROOT, 'bin');
const TINYMIST = join(BIN_DIR, process.platform === 'win32' ? 'tinymist.exe' : 'tinymist');

const MAIN = `#import "@preview/pelermaid:0.2.0": mermaid
#set page(width: 160mm, height: auto, margin: 8mm)
#set text(font: ("Times New Roman", "SimSun"), size: 10.5pt)
#mermaid("
flowchart LR
  A[语音输入] --> B[ASR 转写]
  B --> C{置信度达标?}
  C -->|是| D[进入标注]
  C -->|否| E[丢弃并记录]
")
`;

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? '[ ok ]' : '[FAIL]'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failed++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slash = (p) => String(p).replace(/\\/g, '/').toLowerCase();

if (!existsSync(TINYMIST)) {
  console.log(`跳过：${TINYMIST} 不存在。这个测试需要带 tinymist 的插件目录（运行副本），例如：
  node scripts/test-typst-packages-wiring.mjs "<运行副本路径>"`);
  process.exit(0);
}
if (process.env.TYPST_PACKAGE_PATH) {
  console.log(`失败：当前环境已设 TYPST_PACKAGE_PATH=${process.env.TYPST_PACKAGE_PATH}，宿主按规矩不覆盖内置目录，这个测试无法验证。`);
  process.exit(1);
}

const WORK = mkdtempSync(join(tmpdir(), 'typwriter-wiring-'));
const log = [];
const logger = { write: (l) => log.push(String(l)) };
const guard = setTimeout(() => {
  console.log('失败：90 秒内没有跑完');
  process.exit(2);
}, 90_000);

try {
  mkdirSync(join(WORK, '.texpile'));
  writeFileSync(join(WORK, '.texpile', 'config.json'), JSON.stringify({ main: 'main.typ', outputs: { pdf: 'output/main.pdf' } }));
  writeFileSync(join(WORK, 'main.typ'), MAIN);
  // 缓存目录的上级是个文件：typst 建不了缓存目录，任何包都下载不了
  process.env.TYPST_PACKAGE_CACHE_PATH = join(WORK, 'main.typ', 'no-cache');

  const packageEnv = typstPackageEnv(PLUGIN_ROOT, logger);
  const vendored = slash(packageEnv.TYPST_PACKAGE_PATH || '');
  check('宿主启动时会设置 TYPST_PACKAGE_PATH', !!vendored, log.join(' | '));
  if (!vendored) throw new Error('内置目录没有生效，后面的测试没有意义');

  // ---- 0. 对照组：同样的条件但不带变量，必须失败。否则说明「下载不可能」并没有成立，
  //         后面的通过就不能归功于变量传到了 ----
  const control = await new TypstProjectCompiler({ binDir: BIN_DIR, logger, store: null }).compile(WORK);
  check('对照组：不带变量时编译失败', control.ok === false, JSON.stringify(control).slice(0, 300));

  // ---- 1. Ctrl+S 出片：TypstProjectCompiler ----
  const compiler = new TypstProjectCompiler({ binDir: BIN_DIR, logger, store: null, packageEnv });
  const t0 = Date.now();
  const compiled = await compiler.compile(WORK);
  const pdf = join(WORK, 'output', 'main.pdf');
  const pdfBytes = existsSync(pdf) ? statSync(pdf).size : 0;
  check('出片（Ctrl+S 路径）：用内置的包编译成功', compiled.ok === true && pdfBytes > 10_000, JSON.stringify(compiled));
  check('出片日志照常落盘', log.some((l) => l.startsWith('[typst-compile] tinymist compile') && /exit=0/.test(l)), log.filter((l) => /typst-compile/.test(l)).join(' | '));
  console.log(`        出片耗时 ${Date.now() - t0} ms，PDF ${pdfBytes} 字节`);

  // ---- 2. 内置终端：Terminals ----
  let termOut = '';
  const terminals = new Terminals((channel, payload) => {
    if (channel === 'terminal:data' && payload?.id === 't1') termOut += String(payload.data || '');
  }, BIN_DIR, packageEnv);
  const shell = terminals.spawn({ id: 't1', cwd: WORK }).shell;
  const echo =
    shell === 'powershell' ? 'Write-Output "[$env:TYPST_PACKAGE_PATH]"' : shell === 'cmd' ? 'echo [%TYPST_PACKAGE_PATH%]' : 'printf "[%s]" "$TYPST_PACKAGE_PATH"';
  terminals.input({ id: 't1', data: `${echo}\r` });
  for (let i = 0; i < 60 && !/\[[^\]]*typst-packages[^\]]*\]/i.test(termOut); i++) await sleep(500);
  terminals.kill({ id: 't1' });
  check(`内置终端（${shell}）：子 shell 里能看到同一个变量`, slash(termOut).includes(`[${vendored}]`), termOut.trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 300));

  // ---- 3. 实时预览：LspHost（预览、诊断、导出对话框都用这个进程）----
  const rootUri = pathToFileURL(WORK).href;
  const docUri = pathToFileURL(join(WORK, 'main.typ')).href;
  const waiting = new Map();
  let lspId = 0;
  let onExit;
  const exited = new Promise((r) => (onExit = r));
  const lsp = new LspHost(
    BIN_DIR,
    (channel, payload) => {
      if (channel === 'typst:lsp:exit') onExit();
      if (channel !== 'typst:lsp:message' || typeof payload !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        return;
      }
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    },
    logger,
    join(WORK, 'lsp-children.json'),
    packageEnv
  );
  const request = (method, params) => {
    const id = ++lspId;
    const promise = new Promise((done) => waiting.set(id, done));
    lsp.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return promise;
  };
  const notify = (method, params) => lsp.send(JSON.stringify({ jsonrpc: '2.0', method, params }));

  const started = lsp.start(WORK);
  check('tinymist lsp 启动', started.ok === true, JSON.stringify(started));
  const init = await request('initialize', { rootUri, capabilities: {}, workspaceFolders: [{ uri: rootUri, name: 'wiring' }] });
  check('LSP 握手完成', !!init.result?.capabilities, JSON.stringify(init).slice(0, 200));
  check('pid 账本写的是临时文件（没碰真实宿主的账本）', existsSync(join(WORK, 'lsp-children.json')));
  notify('initialized', {});
  // 与编辑器一致：输出路径走 didChangeConfiguration，主文件用 pinMain 钉住
  notify('workspace/didChangeConfiguration', { settings: { formatterMode: 'typstyle', outputPath: join(WORK, 'lsp-out') } });
  await request('workspace/executeCommand', { command: 'tinymist.pinMain', arguments: ['main.typ'] });
  notify('textDocument/didOpen', { textDocument: { uri: docUri, languageId: 'typst', version: 1, text: readFileSync(join(WORK, 'main.typ'), 'utf8') } });
  let exported = null;
  for (let i = 0; i < 8; i++) {
    await sleep(i === 0 ? 1200 : 800);
    exported = await request('workspace/executeCommand', { command: 'tinymist.exportPdf', arguments: ['main.typ', {}] });
    if (!exported.error && exported.result) break;
  }
  const lspPdf = join(WORK, 'lsp-out.pdf');
  check('预览进程（LSP）：用内置的包编译并导出成功', !exported.error && existsSync(lspPdf), JSON.stringify(exported).slice(0, 300));
  check('缓存目录没有被创建（包不是下载来的）', !existsSync(process.env.TYPST_PACKAGE_CACHE_PATH));
  lsp.stop();
  // 进程的工作目录就是临时工程：等它真的退出去再删，否则 Windows 上目录被占着删不掉
  await Promise.race([exited, sleep(5000)]);
} finally {
  clearTimeout(guard);
  rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
