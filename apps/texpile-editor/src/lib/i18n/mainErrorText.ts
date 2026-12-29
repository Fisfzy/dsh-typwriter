import { m } from '$lib/paraglide/messages';

export function localizeMainErrorCode(code: string | null | undefined): string | null {
	switch (code) {
		case 'conflict':
			return m.main_err_mcp_conflict();
		case 'unreadable':
			return m.main_err_mcp_unreadable();
		case 'cancelled':
			return m.main_err_cancelled();
		default:
			return null;
	}
}

export function localizeMainError(raw: string | null | undefined, fallback: string = ''): string {
	const text = raw?.trim();
	if (!text) return fallback;
	const byCode = localizeMainErrorCode(text);
	if (byCode) return byCode;
	switch (text) {
		case 'AI is disabled':
		case 'AI 未启用':
		case 'AI 已关闭':
			return m.main_err_ai_disabled();
		case 'Agent services not ready':
			return m.main_err_agent_services_not_ready();
		case 'DSH is not installed':
			return m.main_err_dsh_not_installed();
		case 'Sign in to DSH':
			return m.main_err_dsh_sign_in();
		case 'DSH ACP failed to start':
			return m.main_err_dsh_acp_start_failed();
		case 'DSH did not load the review-only policy. Paper text was not sent.':
			return m.main_err_proposal_policy();
		case 'DSH did not complete a read-only proposal':
			return m.main_err_proposal_incomplete();
		case 'DSH returned no proposal text':
			return m.main_err_proposal_empty();
		case 'Could not start DSH proposal':
			return m.main_err_proposal_start_failed();
		case 'Cannot read MCP settings or credentials from secure storage':
		case 'Cannot read MCP credentials from secure storage':
		case 'Cannot read MCP settings':
			return m.main_err_mcp_unreadable();
		case 'MCP settings changed. Reload before saving.':
			return m.main_err_mcp_conflict();
		case 'Invalid or duplicate HTTP MCP server':
			return m.main_err_mcp_invalid_duplicate();
		case 'Re-enter or clear the token when changing the URL':
			return m.main_err_mcp_token_url_change();
		case 'Zotero token unavailable':
			return m.main_err_zotero_token_unavailable();
		case 'Cannot save MCP settings or access secure storage':
			return m.main_err_mcp_save_storage();
		case 'Invalid HTTP MCP server':
			return m.main_err_mcp_invalid_server();
		case 'MCP server is missing or its URL changed':
			return m.main_err_mcp_missing_or_url_changed();
		case 'Unknown reasoning effort':
			return m.main_err_unknown_effort();
		case 'provider and model are required':
			return m.main_err_provider_model_required();
		case 'Use the ACP selector for this setting':
			return m.main_err_use_acp_selector();
		case 'Could not update DSH model settings':
			return m.main_err_model_update_failed();
		case 'DSH ACP permission preset unavailable':
			return m.main_err_perm_preset_unavailable();
		case 'Unknown permission preset':
			return m.main_err_perm_preset_unknown();
		case 'Could not update DSH ACP permission preset':
			return m.main_err_perm_preset_update_failed();
		case 'not ready':
			return m.main_err_session_not_ready();
		case 'busy':
			return m.main_err_session_busy();
		case 'closed':
			return m.main_err_session_closed();
		case 'bad request':
			return m.main_err_bad_request();
		case 'conversation changed':
			return m.main_err_conversation_changed();
		case 'Agent does not support chat history':
			return m.main_err_no_chat_history();
		case 'Could not list chats':
			return m.main_err_list_chats_failed();
		case 'Could not open chat':
			return m.main_err_open_chat_failed();
		case 'Agent did not start':
		case 'Could not start agent':
			return m.main_err_agent_start_failed();
		case 'custom agent workspace is missing or not a directory':
			return m.main_err_workspace_missing_dir();
		case 'DSH plugin preloading unavailable over ACP':
			return m.main_err_dsh_plugin_preload_unavailable();
		case 'agent did not advertise HTTP MCP support':
			return m.main_err_acp_no_http_mcp();
		case 'the handshake failed':
			return m.main_err_handshake_failed();
		case 'no models in its answer':
		case 'it listed no models':
			return m.main_err_no_models_listed();
		case 'the app server refused':
			return m.main_err_app_server_refused();
		default:
			break;
	}
	const notOnPath = /^(.+) was not found on PATH$/.exec(text);
	if (notOnPath) return m.main_err_not_on_path({ program: notOnPath[1] });
	const exitCode = /^(.+) exited with code (-?\d+)$/.exec(text);
	if (exitCode) return m.main_err_exit_code({ program: exitCode[1], code: exitCode[2] });
	return raw ?? fallback;
}

export function localizeMainResultError(result: { error?: string | null; code?: string | null } | null | undefined, fallback = ''): string {
	const byCode = localizeMainErrorCode(result?.code);
	if (byCode) return byCode;
	return localizeMainError(result?.error, fallback);
}
