import { errorMessage, getGitBridge, type GitOverview } from './gitBridge';

export const modalData = $state({
	overview: null as GitOverview | null,
	bridgeError: '',
	overviewError: '',
	loadingOverview: false,
	githubUser: null as string | null,
	giteeUser: null as string | null,
	githubAvailableState: false
});

let overviewSeq = 0;

export function formatTime(v: string | number | null | undefined): string {
	if (!v) return '从未同步';
	const d = new Date(v);
	return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN');
}

export async function refreshOverview(): Promise<void> {
	const bridge = getGitBridge();
	if (!bridge) {
		modalData.bridgeError = '未检测到 window.typwriterGit 桥接。请在 Typwriter 宿主环境中打开本页面（桥接尚未注入或版本过旧）。';
		return;
	}
	modalData.bridgeError = '';
	const seq = ++overviewSeq;
	modalData.loadingOverview = true;
	try {
		const [ov, hostLogin, avail] = await Promise.all([
			bridge.overview(),
			bridge.hostAccount('github.com').catch(() => null),
			bridge.githubAvailable().catch(() => false)
		]);
		if (seq !== overviewSeq) return;
		if (ov && ov.ok !== false) {
			modalData.overview = ov;
			modalData.overviewError = '';
		} else {
			modalData.overviewError = ov?.error || '读取 Git 概览失败';
		}
		modalData.githubUser = ov?.account?.github ?? hostLogin ?? null;
		modalData.giteeUser = ov?.account?.gitee ?? null;
		modalData.githubAvailableState = !!avail || !!ov?.oauth?.clientIdConfigured;
	} catch (e) {
		modalData.overviewError = errorMessage(e);
	} finally {
		if (seq === overviewSeq) modalData.loadingOverview = false;
	}
}
