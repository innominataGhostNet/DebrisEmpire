import {
	CITY_BASE_CREDITS_PER_TICK,
	CREDITS_PER_STONE_RATIO,
	STONE_PER_EXTRACTOR_PER_TICK
} from '$lib/game/constants.js';

/**
 * Credits produced by the primary city each shuttle tick.
 * Level 1: base only. Each step to level k adds k×10, except when k is a multiple of 10,
 * which adds 100×k (10× the linear coefficient at that tier).
 */
/** Credits from all extractor buildings each shuttle tick (stone → credits conversion). */
export function generatorCreditsPerTick(extractorCount: number): number {
	const n = Math.max(0, Math.floor(Number(extractorCount)) || 0);
	return Math.floor(n * STONE_PER_EXTRACTOR_PER_TICK * CREDITS_PER_STONE_RATIO);
}

export function cityCreditsPerTick(level: number): number {
	const L = Math.max(1, Math.floor(Number(level)) || 1);
	let rate = CITY_BASE_CREDITS_PER_TICK;
	for (let k = 2; k <= L; k++) {
		const linearBump = k * 10;
		const bump = k % 10 === 0 ? 10 * linearBump : linearBump;
		rate += bump;
	}
	return rate;
}

/** Cost in credits to upgrade from `currentLevel` to `currentLevel + 1`. */
export function cityUpgradeCost(currentLevel: number): number {
	const L = Math.max(1, Math.floor(Number(currentLevel)) || 1);
	return L * L * 500;
}
