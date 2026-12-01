// 内置 Typst 包目录的环境变量（src/host/typstPackages.js）：不启动任何进程，只测它该不该生效。
//   node scripts/test-typst-packages.mjs
// 第 1 条同时核对仓库里的 vendor/ 是完整的；其余各条在临时目录里造假目录。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typstPackageEnv } from '../src/host/typstPackages.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');
const KEY_FILES = [
  ['pelermaid', '0.2.0', 'pele.kbc1', 991_149],
  ['ctxjs', '0.5.0', 'ctxjs.wasm', 1_222_034]
];

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? '[ ok ]' : '[FAIL]'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failed++;
}

/** 造一个假的插件根目录（名字里带中文和空格），关键文件按 sizes 填零；null 表示不放 */
function fakeRoot(label, sizes) {
  const root = mkdtempSync(join(tmpdir(), `typwriter-内置 包-${label}-`));
  KEY_FILES.forEach(([pkg, version, file], i) => {
    if (sizes[i] == null) return;
    const dir = join(root, 'vendor', 'typst-packages', 'preview', pkg, version);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), Buffer.alloc(sizes[i]));
  });
  return root;
}

const saved = process.env.TYPST_PACKAGE_PATH;
delete process.env.TYPST_PACKAGE_PATH;
const roots = [];
try {
  // 1. 仓库里的真实目录
  const real = typstPackageEnv(PLUGIN_ROOT);
  const realDir = real.TYPST_PACKAGE_PATH;
  check('真实插件目录：返回 vendor/typst-packages 的绝对路径', !!realDir && realDir === join(PLUGIN_ROOT, 'vendor', 'typst-packages'), JSON.stringify(real));

  // 2. 用户自己设过：不覆盖
  process.env.TYPST_PACKAGE_PATH = 'C:/elsewhere';
  const lines = [];
  const kept = typstPackageEnv(PLUGIN_ROOT, { write: (l) => lines.push(l) });
  check('用户已设 TYPST_PACKAGE_PATH：返回空对象、不覆盖', Object.keys(kept).length === 0 && process.env.TYPST_PACKAGE_PATH === 'C:/elsewhere', JSON.stringify(kept));
  check('用户已设时日志说明原因', lines.length === 1 && /TYPST_PACKAGE_PATH/.test(lines[0]), lines.join(' | '));
  delete process.env.TYPST_PACKAGE_PATH;

  // 3. 目录缺失
  const empty = fakeRoot('empty', [null, null]);
  roots.push(empty);
  check('vendor 目录缺失：返回空对象', Object.keys(typstPackageEnv(empty)).length === 0);

  // 4. 关键文件大小不符（第二个少一个字节）
  const broken = fakeRoot('broken', [991_149, 1_222_033]);
  roots.push(broken);
  const why = [];
  const none = typstPackageEnv(broken, { write: (l) => why.push(l) });
  check('关键文件大小不符：返回空对象', Object.keys(none).length === 0);
  check('大小不符时日志点名出问题的包', why.length === 1 && /ctxjs/.test(why[0]) && /ctxjs\.wasm/.test(why[0]), why.join(' | '));

  // 5. 完整的目录，路径含中文和空格
  const good = fakeRoot('good', [991_149, 1_222_034]);
  roots.push(good);
  const started = [];
  const env = typstPackageEnv(good, { write: (l) => started.push(l) });
  const dir = env.TYPST_PACKAGE_PATH;
  check('目录完整：只返回 TYPST_PACKAGE_PATH 一个变量', Object.keys(env).join() === 'TYPST_PACKAGE_PATH', JSON.stringify(env));
  check('路径是绝对路径、指向 vendor/typst-packages、不含分号', !!dir && isAbsolute(dir) && dir === join(good, 'vendor', 'typst-packages') && !dir.includes(';'), String(dir));
  check('路径里确实带着中文和空格', !!dir && /内置 包/.test(dir), String(dir));
  check('生效时日志留痕并带上目录（重启后验收看这一行）', started.length === 1 && /已启用/.test(started[0]) && started[0].includes(dir), started.join(' | '));
} finally {
  if (saved === undefined) delete process.env.TYPST_PACKAGE_PATH;
  else process.env.TYPST_PACKAGE_PATH = saved;
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
