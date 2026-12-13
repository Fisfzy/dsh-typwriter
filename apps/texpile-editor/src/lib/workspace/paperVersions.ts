export type PaperVersion = { hash: string; date: string; name: string };
export type PaperStatus = {
	hasRepo: boolean;
	branch: string | null;
	head: string | null;
	changes: { path: string; state: string }[];
	history: PaperVersion[];
	recoveries: { id: string; path: string; date: string }[];
	excluded: number;
	truncated: boolean;
};
export type PaperRemote =
	{ state: 'unbound' } | { state: 'empty' | 'connected' | 'synced'; url: string; targetBranch: string; remoteHead: string | null };
export type PaperVisibility = 'PRIVATE' | 'INTERNAL' | 'PUBLIC' | 'UNKNOWN';
export type PaperUpload = { token: string; url: string; branch: string; commit: string; visibility: PaperVisibility; files: string[] };
export type PaperTextRange = [number, number];
export type PaperExcerpts = { historical: string; current: string; revision: string };
export type PaperBindingReview = { token: string; url: string; branch: string; empty: boolean; remoteHead: string | null };
export type BoundPaper = Exclude<PaperRemote, { state: 'unbound' }>;

type PaperOperations = {
	status: [undefined, PaperStatus];
	save: [{ name: string; paths: string[] }, { head: string }];
	files: [{ hash: string }, string[]];
	compare: [{ hash: string; path: string }, string];
	restore: [{ hash: string; path: string }, string];
	readExcerpts: [{ hash: string; path: string }, PaperExcerpts];
	restoreExcerpt: [{ hash: string; path: string; revision: string; oldRange: PaperTextRange; currentRange: PaperTextRange }, string];
	undo: [{ id: string }, undefined];
	inspect: [undefined, PaperRemote];
	prepareBinding: [{ url: string; branch: string }, PaperBindingReview];
	bind: [{ token: string }, BoundPaper];
	create: [{ name: string; branch: string }, BoundPaper];
	clone: [{ url: string; name: string }, { root: string; remote: PaperRemote | null }];
	prepareUpload: [undefined, PaperUpload];
	upload: [{ token: string; visibility: Exclude<PaperVisibility, 'UNKNOWN'> }, PaperRemote];
};

type Reply<T> = { ok: true; value: T } | { ok: false; code: string };
type PaperWindow = Window & {
	typwriterPaperVersions?: (action: string, root: string, input?: unknown) => Promise<Reply<unknown>>;
};

export function hasPaperVersions(): boolean {
	return typeof window !== 'undefined' && typeof (window as PaperWindow).typwriterPaperVersions === 'function';
}

export async function paperVersions<K extends keyof PaperOperations>(
	action: K,
	root: string,
	input: PaperOperations[K][0]
): Promise<PaperOperations[K][1]> {
	const result = await (window as PaperWindow).typwriterPaperVersions?.(action, root, input);
	if (!result) throw new Error('unsupported');
	if (!result.ok) throw new Error(result.code);
	return result.value as PaperOperations[K][1];
}

const errors: Record<string, string> = {
	'binding-expired': '绑定确认已过期，请重新探测远端。',
	'binding-changed': '远端在探测后已变化，未绑定。请重新读取。',
	'no-git': '找不到 Git。请安装 Git 并重启 DSH。',
	'wrong-project': '当前论文文件夹已切换，请重新操作。',
	'parent-repo': '当前文件夹在另一个 Git 仓库内。请打开仓库根目录，写作台不会更改父仓库。',
	'unsafe-repo': '无法确认 Git 仓库安全。请在系统中检查文件夹所有者和 Git 信任设置。',
	'no-repo': '这里还没有 Git 仓库，请先保存一个本地版本。',
	'git-identity': 'Git 缺少作者姓名或邮箱，请先在系统 Git 中配置 user.name 和 user.email。',
	'bad-name': '请输入一行版本说明（最多 160 字）。',
	'bad-path': '所选文件无法纳入论文版本。',
	'changed-files': '文件已发生变化，请刷新当前改动后重试。',
	'save-failed': 'Git 未保存此版本。请检查 Git 状态、提交钩子或签名设置后重试。',
	conflict: '所选文件有 Git 冲突。请先处理冲突。',
	detached: '当前未在 Git 分支上。请切换到一个分支再保存或上传。',
	'bad-version': '找不到此版本，或它已不在当前分支历史中。',
	'no-old-file': '这个版本中没有可取回的普通文件。',
	'already-restored': '此文件已经与所选版本一致。',
	'restore-changed': '取回后这个文件又被改过，未覆盖新改动。',
	'unsafe-path': '该文件不是论文目录内的普通文件。',
	'file-too-large': '文件太大，无法在写作台中取回。',
	'not-text-file': '只支持在两边都是 UTF-8 文本的文件中取回段落。',
	'bad-excerpt': '选区无效，请分别重选旧版和当前稿的段落。',
	'excerpt-changed': '当前稿在预览后已变化，未写入。请退出后重新选择段落。',
	unwritten: '有编辑尚未写入磁盘，请解决文件保存问题后再试。',
	'bad-url': '请输入不含凭据的 HTTPS 或 SSH 仓库地址。',
	'url-alias': 'Git 会把该地址重写到其他目标。请使用实际地址，或先检查 Git URL 重写设置。',
	'bad-branch': '请输入有效的远程分支名，例如 main。',
	'bad-binding': '原来的远程配置已变化，请重新绑定并验证。',
	'no-gh': '创建 GitHub 仓库需要系统安装 GitHub CLI（gh）并登录；也可以先建库再绑定已有仓库。',
	'bad-repo-name': '请输入 GitHub 所有者和仓库名，例如 owner/paper。',
	'already-bound': '本稿已有绑定。请验证现有远程，或绑定另一个现有仓库。',
	'github-create-failed': '未能确认创建成功。请检查 GitHub CLI 登录、组织权限及仓库名，再到 GitHub 核实。',
	'private-created-unverified': 'GitHub 报告已创建，但未能核实其为私有库；未绑定或上传。',
	'private-created-unbound': '私有仓库已创建，但尚未验证连接。请检查系统 Git 凭据，再绑定已有仓库。',
	'bad-folder': '请输入可用的新文件夹名。',
	'folder-exists': '该文件夹已存在。请选择另一个新目录名，不会覆盖现有文件。',
	'no-folder-picker': '当前宿主无法选择克隆位置。请在 DSH Desktop 中克隆，或在系统 Git 中克隆后打开文件夹。',
	'not-bound': '先绑定远程仓库并验证连接。',
	'no-local-version': '请先保存一个本地版本，再准备上传。',
	'already-synced': '远端分支已与本地版本一致。',
	'remote-unreadable': '无法读取远端。请检查地址、网络及系统凭据。',
	'remote-auth': '无法凭当前凭据读取远端。请在系统 Git 凭据管理器或 SSH 中完成授权，不要把凭据发给助手。',
	'remote-rejected': '远端规则拒绝上传。请在托管平台检查分支规则或敏感信息提示。',
	'remote-changed': '目标分支已变化，未覆盖远端，请重新检查。',
	'remote-has-history': '远端已有不同的稿件，未上传也未合并。请克隆到新目录比较，处理后再同步。',
	'upload-expired': '上传确认已过期，请重新核对目标和文件。',
	'upload-changed': '论文版本、目标或可见性已变化。请重新核对后确认。',
	'upload-auth': '上传未获授权。请检查系统 Git 凭据和目标仓库的写入权限。',
	'upload-failed': 'Git 未能完成上传。请检查网络和远端的写入权限。',
	'upload-unverified': '未能确认远端分支与本地版本一致，请检查连接；不会标记为已同步。',
	'too-many-files': '待上传文件太多，无法完整列出供核对。请在系统 Git 中核对这段历史。',
	busy: '此论文还有 Git 操作正在进行。',
	unsupported: '当前宿主不支持论文版本，请更新插件并重启 DSH。'
};

export function paperError(error: unknown): string {
	const code = error instanceof Error ? error.message : '';
	if (code === 'cancelled') return '';
	return Object.hasOwn(errors, code) ? errors[code] : 'Git 操作未完成。请检查当前项目和系统 Git 后重试。';
}

export const paperBindingEvent = 'typwriter:paper-binding';
export const paperBindingChanged = 'typwriter:paper-binding-changed';
export type PaperBindingRequest = { url: string; rejectedAddress?: boolean };

export function parsePaperBindingCommand(text: string): PaperBindingRequest | null {
	const match = /^\/(?:连接仓库|paper-git)(?:\s+([\s\S]*))?$/u.exec(text.trim());
	if (!match) return null;
	const url = (match[1] ?? '').trim();
	if (!url) return { url: '' };
	if (url.length > 500 || /[\s\\?#]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(url) || [...url].some((ch) => ch < ' ' || ch === '\x7f')) {
		return { url: '', rejectedAddress: true };
	}
	if (/^[\w.-]+@[\w.-]+:[\w./~-]+$/u.test(url)) return { url };
	try {
		const address = new URL(url);
		if (
			/^(?:https|ssh):\/\//i.test(url) &&
			address.pathname.length > 1 &&
			!address.password &&
			((address.protocol === 'https:' && !address.username) || (address.protocol === 'ssh:' && /^[\w.-]*$/.test(address.username)))
		) {
			return { url };
		}
	} catch {
		// Invalid input isn't copied into the dialog or sent to the model.
	}
	return { url: '', rejectedAddress: true };
}
