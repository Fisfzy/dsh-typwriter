// git:* 通道返回给窗口的形状，和渲染层 lib/workspace/scm/git.ts 里的类型一一对应：上游 electron/src/git
// 的 TS 类型，这里用 JSDoc 写出来。宿主是纯 JS，但 apps/texpile-editor 的测试会导入这些模块，
// svelte-check 顺着导入检查它们——没有这些注解，每个参数都是隐式 any，返回到测试里也全是 any。

/** 合并双方都改了、文件里没有可以逐处挑选的地方，只能整个文件二选一 */
/** @typedef {'deleted-by-them' | 'deleted-by-us' | 'binary'} WholeFileChoice */

/** git 在一个操作等人收尾时留下的状态 */
/** @typedef {'merge' | 'rebase' | 'cherry-pick' | 'revert'} GitOperation */

/** 一个操作为什么没能进行 */
/** @typedef {'not-a-repo' | 'no-git' | 'unsafe'} GitReason */

/**
 * status 里的一行：绝对路径，和文件树的路径逐字节一致
 * @typedef {object} GitStatusEntry
 * @property {string} path
 * @property {string} x 暂存区的状态字母，没有是 ' '，未跟踪是 '?'
 * @property {string} y 工作区的状态字母
 * @property {boolean} [markers] 合并双方都改了、文件里还留着要人选的地方
 * @property {number} [files] 一整文件夹新文件并成的一行：里面有多少个文件
 * @property {WholeFileChoice} [choose] 合并双方都改了、要整个文件二选一的那种，以及为什么
 * @property {string} [from] 改名前的旧路径
 * @property {boolean} [ignoredInside] 这一行代表的文件夹里也有 .gitignore 留在外的文件，或自己的仓库：永远不整个删
 */

/**
 * `git:status` 的结果
 * @typedef {object} GitStatusResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [unsafe] reason 是 'unsafe' 时：git 不肯在里头工作的那个仓库
 * @property {string} [error]
 * @property {number} [truncated] 列表被截短了：一共有多少行
 * @property {string | null} [branch]
 * @property {GitStatusEntry[]} [entries]
 * @property {string | null} [tracking] 这个分支跟踪的上游（'origin/master'），没有是 null
 * @property {number} [ahead]
 * @property {number} [behind]
 * @property {boolean} [hasCommits]
 * @property {boolean} [detached]
 * @property {string} [head]
 * @property {GitOperation | null} [operation]
 * @property {string} [repoRoot]
 */

/**
 * 一个文件在某个版本里的内容
 * @typedef {object} GitShowResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {boolean} hasHead 文件没有提交过的基线时是 false，调用方对着空内容比
 * @property {string} [content]
 */

/**
 * `git:init`、`git:stage`、`git:commit` 这类操作的结果
 * @typedef {object} GitOpResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 */

/** @typedef {GitOpResult & { path?: string }} GitTrustResult */

/**
 * 两个状态之间不同的一个文件，绝对路径
 * @typedef {object} GitFileChange
 * @property {string} path
 * @property {'A' | 'M' | 'D' | 'R'} status
 * @property {string} [from] 改名时它原来的名字
 */

/**
 * 版本清单里的一条
 * @typedef {object} GitLogEntry
 * @property {string} hash
 * @property {string} short git 自己选的缩写
 * @property {string} subject
 * @property {string} [body] 消息第一行之后的部分，有才给
 * @property {string} [path] 在一个文件的日志里：这个版本时它的绝对路径，改过名的时候才有
 * @property {string} author
 * @property {string} date 作者日期，ISO 8601
 * @property {number} parentCount 两个及以上是合并提交
 */

/**
 * @typedef {object} GitLogResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {GitLogEntry[]} [entries]
 * @property {boolean} [hasMore] 历史比要的长，entries 是最新的那一段
 */

/**
 * @typedef {object} GitChangesResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {GitFileChange[]} [entries]
 */

/**
 * `git:restore` 的结果
 * @typedef {GitOpResult & { untracked?: string[], failure?: 'same' }} GitRestoreResult
 */

/** @typedef {GitChangesResult & { parent?: string | null }} GitVersionChangesResult */

/**
 * `git status --porcelain` 的一行，照 git 的拼法
 * @typedef {object} StatusFile
 * @property {string} path 仓库相对
 * @property {string} index
 * @property {string} working_dir
 * @property {string} [from] 改名或复制时原来的路径
 */

/**
 * status 读出来的东西
 * @typedef {object} StatusRead
 * @property {StatusFile[]} files
 * @property {string[]} conflicted 合并双方都改了的文件，按 git 表示"没合并完"的状态码
 * @property {string | null} current
 * @property {string | null} tracking
 * @property {number} ahead
 * @property {number} behind
 * @property {boolean} detached
 */

/**
 * 启动器记下的失败：git 的原话在 message 里，退出码挂在 exitCode 上
 * @typedef {Error & { exitCode?: number | null }} GitFailure
 */

/**
 * 上传为什么没发生。"failed to push some refs" 对下面每一种都是同一句话，而它们的区别才是作者能据以
 * 行动的部分。'cancelled' 是作者关掉了登录提示，是一个回答而不是失败。
 * 'secret'：GitHub 的推送保护在一个版本里发现了像密码或密钥的东西；'protected'：这个分支只接受规则允许的改动
 * @typedef {'no-upstream' | 'rejected' | 'auth' | 'forbidden' | 'secret' | 'protected' | 'network' | 'cancelled' | 'other'} PushFailure
 */

/**
 * @typedef {object} GitPushResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {PushFailure} [failure]
 * @property {string} [remote] 它发往（或本来要发往）的远程，消息里好点名
 */

/** @typedef {{ name: string, url: string }} GitRemote */

/**
 * `git:remotes` 的结果
 * @typedef {object} GitRemotesResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {GitRemote[]} [remotes]
 * @property {boolean} [atTopLevel] 打开的文件夹就是仓库的顶层，不是里面的一层
 */

/** 'conflict'：双方改了同一处，这次尝试已经撤销；'dirty'：没存成版本的工作挡在路上，什么都没试 */
/** @typedef {PushFailure | 'conflict' | 'dirty'} SyncFailure */

/**
 * @typedef {object} GitSyncResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {string} [error]
 * @property {SyncFailure} [failure]
 * @property {string} [remote]
 * @property {number} [pulled] 从远程收进来的版本数
 * @property {number} [pushed] 发过去的版本数
 * @property {string[]} [files] 'conflict' 或 'dirty' 时挡在路上的是什么，仓库相对
 */

/**
 * 一个凭据，照 git 凭据协议的拼法：protocol、host、username、password，外加 helper 自己加的任何字段
 * （有效期、刷新令牌），原样留着好交还给 approve 或 reject
 * @typedef {Record<string, string>} GitCredential
 */

/**
 * @typedef {object} GitCredentialResult
 * @property {boolean} ok
 * @property {'no-git'} [reason]
 * @property {string} [error]
 * @property {GitCredential} [credential]
 */

/**
 * 叠在联网命令环境上的变量。上游放的是 askpass 桥（把 git 的提问转进窗口）；这里没有窗口可问，
 * 放的是 `TYPWRITER_GIT_CREDENTIAL`——一个凭据文件的路径，没有系统凭据管理器时由内联 helper 读它
 * @typedef {Record<string, string>} GitAuthEnv
 */

/**
 * @typedef {object} GitFetchResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {PushFailure} [failure]
 * @property {string} [error]
 * @property {string} [remote]
 * @property {number} [behind] 这次 fetch 之后，那边有而这里没有的版本数
 * @property {number} [ahead] 这里有多而那边没有的
 */

/**
 * `git:combine`、`git:finishCombine` 的结果
 * @typedef {GitOpResult & {
 *   failure?: 'no-upstream' | 'busy' | 'dirty' | 'markers' | 'not-combining',
 *   with?: string,
 *   conflicts?: string[],
 *   files?: string[]
 * }} GitCombineResult
 */

/**
 * 建仓库为什么没成
 * @typedef {'auth' | 'exists' | 'scope' | 'network' | 'other'} HostFailure
 */

/**
 * 建好的仓库
 * @typedef {object} HostRepo
 * @property {string} fullName owner/name
 * @property {string} htmlUrl 仓库的网页
 * @property {string} cloneUrl git 推送用的 https 地址
 */

/** @typedef {{ ok: true, repo: HostRepo } | { ok: false, failure: HostFailure, error?: string }} HostCreateResult */

/**
 * `git:githubPublish`、`git:giteePublish` 的结果
 * @typedef {object} HostPublishResult
 * @property {boolean} ok
 * @property {GitReason} [reason]
 * @property {PushFailure | 'exists' | 'scope'} [failure] 登录、建仓库（'exists'、'scope'）或建好之后的那次上传
 * @property {string} [error]
 * @property {string} [remote]
 * @property {string} [url] 仓库一旦建好就有它的网页
 * @property {string} [fullName]
 */

/** @typedef {{ ok: true, login: string } | { ok: false, failure: 'cancelled' | 'expired' | 'denied' | 'unavailable' | 'network' | 'other', error?: string }} SignInResult */

export {};
