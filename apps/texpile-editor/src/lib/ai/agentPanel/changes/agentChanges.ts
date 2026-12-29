// What a file in a turn's "Changed by" list does: show the change in the diff view, or put the file back
// as it was before the turn
import { m } from '$lib/paraglide/messages';
import type { GitBadge } from '$lib/workspace/scm/git';
import { nativeBridge } from '$lib/workspace/fileSystem';
import { toaster } from '$lib/modals/toaster-svelte';
import { agentHost } from '../agentHost.svelte';
import { readRevertRecord } from './agentBefore';
import type { ChangedFile } from '../agentPanel.types';

export function changeBadge(file: ChangedFile): GitBadge {
	return file.change === 'added' ? 'A' : file.change === 'deleted' ? 'D' : 'M';
}

/** a deleted file has nothing to open; a new one has no earlier text to compare with */
export function openChanges(file: ChangedFile, agent: string): void {
	const host = agentHost.current;
	if (!host || file.change === 'deleted') return;
	if (file.ref) host.openCompareTab(file.path, { hash: file.ref, subject: m.agent_panel_before({ agent }) });
	else host.openFile(file.path);
}

export function canRevert(file: ChangedFile): boolean {
	if (file.change === 'added' || !file.ref) return false;
	const record = readRevertRecord(file.ref);
	if (!record || record.after.kind === 'unknown' || !record.stillValid()) return false;
	if (file.change === 'modified') return record.after.kind === 'text';
	if (file.change === 'deleted') return record.after.kind === 'missing' && !!nativeBridge()?.fsOp;
	return false;
}

/** 条件回退：绝不退回 writeText 强写。失败时保留用户内容并说明原因。 */
export async function revertChange(file: ChangedFile): Promise<boolean> {
	function fail(description: string): boolean {
		toaster.error({ title: m.agent_revert_failed_title(), description, duration: 8000 });
		return false;
	}
	const host = agentHost.current;
	const ref = file.ref;
	const record = ref ? readRevertRecord(ref) : undefined;
	if (!host || !ref || !record) return fail(m.agent_revert_no_record());
	if (file.change === 'added' || record.after.kind === 'unknown') return fail(m.agent_revert_unknown_after());
	const rec = record;
	function stillValid(): boolean {
		return rec.stillValid() && agentHost.current === host;
	}
	if (!stillValid()) return fail(m.agent_revert_stale());

	if (file.change === 'modified') {
		if (record.after.kind !== 'text' || !host.revertFileIfUnchanged) return fail(m.agent_revert_unsupported());
		const ok = await host.revertFileIfUnchanged(file.path, record.after.text, record.before, stillValid).catch(() => false);
		if (!ok) return fail(m.agent_revert_file_changed());
		return true;
	}
	if (file.change === 'deleted') {
		if (record.after.kind !== 'missing' || !host.restoreDeletedFile) return fail(m.agent_revert_delete_unconfirmed());
		if (!nativeBridge()?.fsOp) return fail(m.agent_revert_exclusive_unsupported());
		const ok = await host.restoreDeletedFile(file.path, record.before, stillValid).catch(() => false);
		if (!ok) return fail(m.agent_revert_target_conflict());
		return true;
	}
	return fail(m.agent_revert_added_no_before());
}
