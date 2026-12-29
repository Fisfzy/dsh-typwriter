// Each file as it was before a turn changed it, for the diff view's comparison and for Revert. In memory
// for the window's life: Texpile does not write copies of a writer's files to disk behind their back
import type { ChangedFile, TurnChange, TurnEndVersion } from '../agentPanel.types';

import { AGENT_REF } from '$lib/files/identity/versionUris';

export type RevertRecord = {
	before: string;
	after: TurnEndVersion;
	root: string | null;
	stillValid: () => boolean;
};

let records = new Map<string, RevertRecord>();
let turn = 0;

export function keepBefore(changes: TurnChange[], context?: { root?: string | null; stillValid?: () => boolean }): ChangedFile[] {
	turn += 1;
	const next = new Map(records);
	const files = changes.map((c): ChangedFile => {
		if (c.before === null) return { path: c.path, change: c.kind, ref: null };
		const ref = `${AGENT_REF}${turn}:${c.path}`;
		next.set(ref, {
			before: c.before,
			after: c.after ?? { kind: 'unknown' },
			root: context?.root ?? null,
			stillValid: context?.stillValid ?? (() => true)
		});
		return { path: c.path, change: c.kind, ref };
	});
	records = next;
	return files;
}

export function readBefore(ref: string): string | null {
	return records.get(ref)?.before ?? null;
}

export function readRevertRecord(ref: string): RevertRecord | undefined {
	return records.get(ref);
}
