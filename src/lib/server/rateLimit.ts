import { MAX_ACTIONS_PER_10S } from '$lib/game/constants.js';

const WINDOW_MS = 10_000;
const buckets = new Map<string, number[]>();

export function allowAction(gameId: string): boolean {
	return allowActions(gameId, 1);
}

/** Reserves `count` quota slots for one logical request (e.g. batched explores). */
export function allowActions(gameId: string, count: number): boolean {
	if (count < 1) return true;
	const now = Date.now();
	const arr = buckets.get(gameId) ?? [];
	const pruned = arr.filter((t) => now - t < WINDOW_MS);
	if (pruned.length + count > MAX_ACTIONS_PER_10S) return false;
	for (let i = 0; i < count; i++) pruned.push(now);
	buckets.set(gameId, pruned);
	return true;
}
