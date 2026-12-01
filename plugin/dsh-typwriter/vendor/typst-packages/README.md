# 内置的 Typst 包

插件自带的 Typst 包目录，结构就是 Typst 的 package path：`preview/<名字>/<版本>/`。
宿主启动时用 `TYPST_PACKAGE_PATH` 把它指给 typst / tinymist（见 `src/host/typstPackages.js`），
文档里的 `#import "@preview/pelermaid:0.2.0": mermaid` 不用联网就能编译。

这里的文件是 Typst Universe 发布的压缩包**原样解开**，没有改动任何一个字节。

| 包 | 版本 | 压缩包 sha256 | 许可 | 作用 |
| --- | --- | --- | --- | --- |
| pelermaid | 0.2.0 | `8fcc5d6edfa306a3132d565d1487072125c486999a46308629a872b82ea7d000` | MIT AND ISC | 用 Pele 渲染 Mermaid 图 |
| ctxjs | 0.5.0 | `87d593dbc414413288a973c1af0fbf9d93db9cf2ff37715258ee1d680141afda` | MIT | pelermaid 依赖的 QuickJS 运行时（wasm 插件） |

## 两条规矩（2026-12-01 用 tinymist 0.15.12 / typst 0.15.1 实测）

- **这个目录只能整体交给 Typst，不能再拼第二个目录。** `tinymist lsp` 不按 `;` 拆分
  `TYPST_PACKAGE_PATH`：`A;B` 会被当成一个不存在的目录，本地包全部失效、转而联网下载。
  所以用户自己设过这个变量时，宿主不覆盖。
- **本地副本优先于下载缓存，坏掉的副本不会自动回退。** 同一版本两边都有时用这里的；
  这里的文件损坏时编译直接报错，哪怕联网能下到好副本。所以宿主启动时会核对关键文件的
  大小（`pele.kbc1`、`ctxjs.wasm`），对不上就不设变量，退回联网下载。

没内置的包不受影响：Typst 先查这个目录，查不到照常去缓存和网上取。

## 升级或新增

1. 把官方压缩包下载到一个空的临时目录，核对 sha256：
   `curl -L -o pelermaid-<版本>.tar.gz https://packages.typst.org/preview/pelermaid-<版本>.tar.gz`
2. 解到一个新的空目录：`tar -xzf pelermaid-<版本>.tar.gz -C preview/pelermaid/<版本>`。
3. 同步改 `src/host/typstPackages.js` 里的清单：版本号、关键文件名和它的大小（`stat` 看）。
4. 跑 `node scripts/test-typst-packages.mjs`；`bin/` 里有 tinymist 的话再跑
   `node scripts/test-typst-packages-wiring.mjs`。
5. 旧版本目录确认没有文档引用后再删。
