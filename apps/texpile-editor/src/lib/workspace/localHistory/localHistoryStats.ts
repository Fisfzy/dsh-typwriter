// what each copy in Version History is, for its row: how many words changed since the copy before it, and whether
// it is what the file holds now
import { diffWords } from 'diff';
import type { LocalHistoryEntry } from './localHistory.svelte';
import { readLocalHistoryBatch } from './localHistoryBatch';

/** `words`: null for the oldest copy, which has nothing before it, and 'many' past what is worth counting */
export type CopyStats = { same: boolean; words: number | 'many' | null };

// a whole file rewritten would take a word diff seconds; past this many changed words it is "many changes"
const MAX_EDITS = 3000;

/** words added and removed between two texts */
export function wordsChanged(before: string, after: string): number | 'many' {
	const parts = diffWords(before, after, { maxEditLength: MAX_EDITS });
	if (!parts) return 'many';
	let n = 0;
	for (const p of parts) if (p.added || p.removed) n += p.value.match(/\S+/g)?.length ?? 0;
	return n;
}

const FIRST_ROWS = 25;
const BATCH_SIZE = 5;
const SLICE_MS = 8;

function yieldToPanel(delay = 0): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, delay));
}

// Keep counts only. The file on disk can change independently of a pair of saved copies.
const counts = new Map<string, number | 'many'>();
let cachedPath: string | undefined;

function countPair(path: string, prev: LocalHistoryEntry, cur: LocalHistoryEntry, before: string, after: string) {
	if (cachedPath !== path) {
		counts.clear();
		cachedPath = path;
	}
	const key = `${prev.id}::${cur.id}::${prev.timestamp}::${cur.timestamp}`;
	const cached = counts.get(key);
	if (cached !== undefined) return cached;
	const words = before === after ? 0 : wordsChanged(before, after);
	if (counts.size >= 512) counts.delete(counts.keys().next().value!);
	counts.set(key, words);
	return words;
}

/** Fill reactive rows newest first. Carry the next older text across the batch boundary
 *  so each copy is read once and only one small batch of full texts is retained. */
export async function copyStats(
	path: string,
	entries: LocalHistoryEntry[],
	now: string | null,
	out: Map<string, CopyStats>,
	signal: AbortSignal
): Promise<void> {
	let carry: string | null | undefined;
	for (let start = 0; start < entries.length; start += BATCH_SIZE) {
		// Let the list paint before the first diff. Older rows can fill in more slowly.
		await yieldToPanel(start < FIRST_ROWS ? 0 : 16);
		if (signal.aborted) return;
		const end = Math.min(start + BATCH_SIZE, entries.length);
		const batch = entries.slice(start + (start ? 1 : 0), end + 1);
		const texts = await readLocalHistoryBatch(
			path,
			batch.map((entry) => entry.id)
		);
		if (signal.aborted) return;
		if (carry !== undefined) texts.unshift(carry);
		let started = performance.now();
		for (let i = start; i < end; i++) {
			// Expensive pairs get their own turn instead of running five back to back.
			if (i > start && performance.now() - started >= SLICE_MS) {
				await yieldToPanel();
				if (signal.aborted) return;
				started = performance.now();
			}
			const text = texts[i - start];
			const older = texts[i - start + 1];
			const words = text == null || older == null ? null : countPair(path, entries[i + 1], entries[i], older, text);
			out.set(entries[i].id, { same: text !== null && text === now, words });
		}
		carry = texts[BATCH_SIZE];
	}
}
