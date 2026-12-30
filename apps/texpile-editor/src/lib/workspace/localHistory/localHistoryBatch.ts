import { nativeBridge } from '../fileSystem';
import { readLocalHistory } from './localHistory.svelte';

type HistoryRpc = {
	invoke?: (channel: 'history:readBatch' | 'history:read', path: string, ids: string[] | string) => Promise<unknown>;
};
type HistoryBridge = HistoryRpc & {
	localHistoryReadBatch?: (path: string, ids: string[]) => Promise<unknown>;
	rpc?: HistoryRpc;
};

// A generic invoke function can exist on a host that predates the batch channel.
const unsupported = new WeakSet<HistoryRpc>();

/** The same order as ids, including null for a copy removed since the list was read. */
export async function readLocalHistoryBatch(path: string, ids: string[]): Promise<(string | null)[]> {
	if (!ids.length) return [];
	const bridge = nativeBridge() as HistoryBridge | undefined;
	const rpc = bridge?.invoke ? bridge : bridge?.rpc;
	let result: unknown;
	if (bridge?.localHistoryReadBatch || (rpc?.invoke && !unsupported.has(rpc))) {
		try {
			result = bridge?.localHistoryReadBatch
				? await bridge.localHistoryReadBatch(path, ids)
				: await rpc?.invoke?.('history:readBatch', path, ids);
		} catch {
			// Older hosts reject unknown channels. Keep using their single-copy reader.
			if (!bridge?.localHistoryReadBatch && rpc) unsupported.add(rpc);
		}
	}
	// Accept positional results or an id-to-text map. Retry only missing/malformed slots.
	const batch = result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
	return Promise.all(
		ids.map(async (id, i) => {
			const text = Array.isArray(batch) ? batch[i] : batch?.[id];
			if (text === null || typeof text === 'string') return text;
			if (nativeBridge()?.localHistoryRead || !rpc?.invoke) return readLocalHistory(path, id);
			try {
				const single = await rpc.invoke('history:read', path, id);
				return typeof single === 'string' ? single : null;
			} catch {
				return null;
			}
		})
	);
}
