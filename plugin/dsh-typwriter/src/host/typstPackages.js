// 插件内置的 Typst 包（vendor/typst-packages）：给 typst / tinymist 子进程指一个本地包目录，
// 文档里的 #import "@preview/pelermaid:0.2.0" 不用联网就能编译。
//
// 为什么需要：包默认从 Typst Universe 下载到用户缓存。国内首次使用要等 2–4 秒，断网时直接在
// import 那行报错（2026-12-01 实测）；内置后首次编译约 0.3 秒，断网照常。
//
// 两条实测得来的规矩（详见 vendor/typst-packages/README.md）：
//   1. 只能给一个目录。tinymist lsp 不按 ; 拆分 TYPST_PACKAGE_PATH，"A;B" 会被当成一个不存在的
//      目录，本地包全部失效、转而联网下载。所以用户自己设过这个变量时我们不覆盖。
//   2. 本地副本优先于下载缓存，坏掉的副本不会自动回退。所以启动时核对关键文件的大小，对不上就
//      不设变量，退回联网——宁可慢，不能编译不了。
import { statSync } from 'node:fs';
import { join } from 'node:path';

/** 内置的包。命名空间固定是 preview；关键文件是体积最大、坏了就必然加载失败的那一个 */
const VENDORED = [
	{ name: 'pelermaid', version: '0.2.0', file: 'pele.kbc1', bytes: 991_149 },
	{ name: 'ctxjs', version: '0.5.0', file: 'ctxjs.wasm', bytes: 1_222_034 }
];

/**
 * 给 typst / tinymist 子进程的环境变量；不该生效时返回空对象，调用方原样展开即可。
 * @param pluginRoot 插件根目录（vendor/ 的上一级）
 * @param logger 可选：{ write(line) }。写明为什么没生效，排查「怎么又去下载了」时用
 */
export function typstPackageEnv(pluginRoot, logger) {
	if (process.env.TYPST_PACKAGE_PATH) {
		logger?.write?.('[typst-packages] 环境里已有 TYPST_PACKAGE_PATH，内置包目录不生效（只能给 Typst 一个目录）');
		return {};
	}
	const dir = join(pluginRoot, 'vendor', 'typst-packages');
	for (const { name, version, file, bytes } of VENDORED) {
		const path = join(dir, 'preview', name, version, file);
		let size = -1;
		try {
			size = statSync(path).size;
		} catch {
			/* 缺失：按对不上处理 */
		}
		if (size !== bytes) {
			logger?.write?.(
				`[typst-packages] ${name} ${version} 的 ${file} 缺失或大小不符（${size}，应为 ${bytes}），` +
					'不设 TYPST_PACKAGE_PATH，包走联网下载'
			);
			return {};
		}
	}
	// 留一行痕迹：重启后确认「新宿主在跑、变量设上了」看这里
	logger?.write?.(`[typst-packages] 内置包目录已启用：${dir}`);
	return { TYPST_PACKAGE_PATH: dir };
}
