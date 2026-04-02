import type { ClientGameState, ClientTile } from './clientTypes.js';

export type ClientGameStateDelta = {
	credits?: number;
	stone?: number;
	coal?: number;
	seed?: number;
	ringCap?: number;
	creditsPerEp?: number;
	cityLevel?: number;
	cityCreditsPerTick?: number;
	generatorCreditsPerTick?: number;
	exploredCreditsPerTick?: number;
	creditsPerTick?: number;
	powerCapacityKw?: number;
	powerDemandKw?: number;
	hasPower?: boolean;
	nextTickInMs?: number;
	tiles?: Record<string, ClientTile | null>;
};

function tileEqual(a: ClientTile, b: ClientTile): boolean {
	return (
		a.explored === b.explored &&
		a.terrain === b.terrain &&
		a.epProgress === b.epProgress &&
		a.epRequired === b.epRequired &&
		a.building === b.building &&
		a.riverKind === b.riverKind &&
		a.riverRot === b.riverRot
	);
}

export function isDeltaEmpty(d: ClientGameStateDelta): boolean {
	return (
		d.credits === undefined &&
		d.stone === undefined &&
		d.coal === undefined &&
		d.seed === undefined &&
		d.ringCap === undefined &&
		d.creditsPerEp === undefined &&
		d.cityLevel === undefined &&
		d.cityCreditsPerTick === undefined &&
		d.generatorCreditsPerTick === undefined &&
		d.exploredCreditsPerTick === undefined &&
		d.creditsPerTick === undefined &&
		d.powerCapacityKw === undefined &&
		d.powerDemandKw === undefined &&
		d.hasPower === undefined &&
		d.nextTickInMs === undefined &&
		(d.tiles === undefined || Object.keys(d.tiles).length === 0)
	);
}

export function diffClientGameState(
	prev: ClientGameState,
	next: ClientGameState
): ClientGameStateDelta {
	const d: ClientGameStateDelta = {};

	if (prev.credits !== next.credits) d.credits = next.credits;
	if (prev.stone !== next.stone) d.stone = next.stone;
	if (prev.coal !== next.coal) d.coal = next.coal;
	if (prev.seed !== next.seed) d.seed = next.seed;
	if (prev.ringCap !== next.ringCap) d.ringCap = next.ringCap;
	if (prev.creditsPerEp !== next.creditsPerEp) d.creditsPerEp = next.creditsPerEp;
	if (prev.cityLevel !== next.cityLevel) d.cityLevel = next.cityLevel;
	if (prev.cityCreditsPerTick !== next.cityCreditsPerTick) d.cityCreditsPerTick = next.cityCreditsPerTick;
	if (prev.generatorCreditsPerTick !== next.generatorCreditsPerTick) {
		d.generatorCreditsPerTick = next.generatorCreditsPerTick;
	}
	if (prev.exploredCreditsPerTick !== next.exploredCreditsPerTick) {
		d.exploredCreditsPerTick = next.exploredCreditsPerTick;
	}
	if (prev.creditsPerTick !== next.creditsPerTick) d.creditsPerTick = next.creditsPerTick;
	if (prev.powerCapacityKw !== next.powerCapacityKw) d.powerCapacityKw = next.powerCapacityKw;
	if (prev.powerDemandKw !== next.powerDemandKw) d.powerDemandKw = next.powerDemandKw;
	if (prev.hasPower !== next.hasPower) d.hasPower = next.hasPower;
	if (prev.nextTickInMs !== next.nextTickInMs) d.nextTickInMs = next.nextTickInMs;

	const tilePatches: Record<string, ClientTile | null> = {};
	const keys = new Set([...Object.keys(prev.tiles), ...Object.keys(next.tiles)]);
	for (const k of keys) {
		const a = prev.tiles[k];
		const b = next.tiles[k];
		if (!b) {
			if (a) tilePatches[k] = null;
			continue;
		}
		if (!a || !tileEqual(a, b)) {
			tilePatches[k] = b;
		}
	}
	if (Object.keys(tilePatches).length > 0) {
		d.tiles = tilePatches;
	}

	return d;
}

export function applyClientGameStateDelta(
	base: ClientGameState,
	delta: ClientGameStateDelta
): ClientGameState {
	let tiles = base.tiles;
	if (delta.tiles && Object.keys(delta.tiles).length > 0) {
		tiles = { ...base.tiles };
		for (const [k, v] of Object.entries(delta.tiles)) {
			if (v === null) {
				delete tiles[k];
			} else {
				tiles[k] = v;
			}
		}
	}
	return {
		...base,
		credits: delta.credits ?? base.credits,
		stone: delta.stone ?? base.stone,
		coal: delta.coal ?? base.coal,
		seed: delta.seed ?? base.seed,
		ringCap: delta.ringCap ?? base.ringCap,
		creditsPerEp: delta.creditsPerEp ?? base.creditsPerEp,
		cityLevel: delta.cityLevel ?? base.cityLevel,
		cityCreditsPerTick: delta.cityCreditsPerTick ?? base.cityCreditsPerTick,
		generatorCreditsPerTick: delta.generatorCreditsPerTick ?? base.generatorCreditsPerTick,
		exploredCreditsPerTick: delta.exploredCreditsPerTick ?? base.exploredCreditsPerTick,
		creditsPerTick: delta.creditsPerTick ?? base.creditsPerTick,
		powerCapacityKw: delta.powerCapacityKw ?? base.powerCapacityKw,
		powerDemandKw: delta.powerDemandKw ?? base.powerDemandKw,
		hasPower: delta.hasPower ?? base.hasPower,
		nextTickInMs: delta.nextTickInMs ?? base.nextTickInMs,
		tiles
	};
}
