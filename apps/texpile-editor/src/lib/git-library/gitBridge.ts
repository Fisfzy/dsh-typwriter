export type GitRemoteInfo = { name: string; url: string };

export type GitRepoStatus =
	| { isRepo: false }
	| {
			isRepo: true;
			repoRoot?: string;
			branch?: string | null;
			upstream?: string | null;
			ahead?: number;
			behind?: number;
			dirtyCount?: number;
			hasConflicts?: boolean;
			remotes?: GitRemoteInfo[];
	  };

export type GitLibraryBinding = {
	root: string;
	url: string;
	branch?: string | null;
	platform?: 'github' | 'gitee' | 'other';
	host?: string;
	boundAt?: string | number;
	lastSyncAt?: string | number | null;
};

export type GitOverview = {
	ok: boolean;
	root?: string | null;
	binding?: GitLibraryBinding | null;
	repo?: GitRepoStatus;
	account?: { github?: string | null; gitee?: string | null };
	oauth?: { clientIdConfigured?: boolean };
	error?: string;
};

export type GitHostRepo = {
	name: string;
	fullName?: string;
	cloneUrl: string;
	sshUrl?: string;
	private?: boolean;
	defaultBranch?: string;
	description?: string;
};

export type GitSyncMode = 'sync' | 'pull' | 'push' | 'commitAndSync';

export type TypwriterGitBridge = {
	overview(root?: string | null): Promise<GitOverview>;
	bind(opts: { root?: string; url: string; branch?: string }): Promise<{ ok: boolean; error?: string; binding?: GitLibraryBinding }>;
	unbind(root?: string | null): Promise<{ ok: boolean; error?: string }>;
	sync(opts: { root?: string; mode: GitSyncMode; message?: string }): Promise<{
		ok: boolean;
		error?: string;
		failure?: string;
		ahead?: number;
		behind?: number;
		hasConflicts?: boolean;
	}>;
	hostAccount(host: string): Promise<string | null>;
	hostSignIn(body: { host: string; token: string }): Promise<{ ok: boolean; login?: string; error?: string }>;
	hostSignOut(host: string): Promise<unknown>;
	hostRepos(opts: { host?: string; page?: number }): Promise<{ ok: boolean; repos?: GitHostRepo[]; error?: string; failure?: string }>;
	githubStartSignIn(): Promise<{ ok: boolean; userCode?: string; verificationUri?: string; error?: string }>;
	githubFinishSignIn(): Promise<{ ok: boolean; login?: string; error?: string; failure?: string; cancelled?: boolean }>;
	githubCancelSignIn(): Promise<unknown>;
	githubSignOut(): Promise<unknown>;
	githubAvailable(): Promise<boolean>;
	getGithubClientId(): Promise<string>;
	setGithubClientId(clientId: string): Promise<unknown>;
	openExternal(url: string): Promise<{ ok: boolean; error?: string } | void>;
	onAuthChanged(cb: (...args: unknown[]) => void): () => void;
	onRepoChanged(cb: (...args: unknown[]) => void): () => void;
};

declare global {
	interface Window {
		typwriterGit?: TypwriterGitBridge;
	}
}

export function getGitBridge(): TypwriterGitBridge | undefined {
	if (typeof window === 'undefined') return undefined;
	return typeof window.typwriterGit?.overview === 'function' ? window.typwriterGit : undefined;
}

export function errorMessage(e: unknown): string {
	if (e instanceof Error && e.message) return e.message;
	if (typeof e === 'string' && e) return e;
	return String(e ?? '未知错误');
}
