import { axialKey, type Axial } from '$lib/hex/coords.js';
import { EP_PER_ACTION } from '$lib/game/constants.js';
import type { ClientGameState, ClientTile } from '$lib/game/engine.js';

/**
 * One survey tap — mirrors server EP/credits/explored flip. Does **not** create preview neighbors;
 * those are applied only when the server validates and sends tile patches / deltas.
 */
export function applyExploreTap(
	state: ClientGameState,
	q: number,
	r: number
): ClientGameState | null {
	const k = axialKey(q, r);
	const tile = state.tiles[k];
	if (!tile || tile.explored) return null;
	const cost = state.creditsPerEp * EP_PER_ACTION;
	if (state.credits < cost) return null;

	const newCredits = state.credits - cost;
	const newProg = tile.epProgress + EP_PER_ACTION;
	const nowExplored = newProg >= tile.epRequired;
	const newTile: ClientTile = nowExplored
		? { ...tile, explored: true, epProgress: tile.epRequired }
		: { ...tile, epProgress: newProg };

	return {
		...state,
		credits: newCredits,
		tiles: { ...state.tiles, [k]: newTile }
	};
}

/** Re-apply queued survey taps on top of an authoritative snapshot (socket / HTTP). */
export function replayExploreQueue(
	base: ClientGameState,
	queue: readonly Axial[]
): ClientGameState {
	let merged = base;
	for (const a of queue) {
		const n = applyExploreTap(merged, a.q, a.r);
		if (n) merged = n;
	}
	return merged;
}
