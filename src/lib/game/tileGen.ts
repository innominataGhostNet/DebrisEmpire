import { axialKey, axialNeighbors, axialRing, type Axial } from '$lib/hex/coords.js';
import { TERRAIN } from '$lib/game/constants.js';
import { riverDecalForTileFromRecipe, terrainForTileFromRecipe } from '$lib/game/ringTerrainGen.js';
import { riverDecalFromSortedEdgePair } from '$lib/game/riverDecalFromEdges.js';

export { RIVER_KIND3_EDGE_PAIR_BY_ROT } from '$lib/game/riverDecalFromEdges.js';

export function terrainForTile(seed: number, q: number, r: number, recipeRingCap?: number): number {
	return terrainForTileFromRecipe(seed, q, r, recipeRingCap);
}

export function isOreTerrain(terrain: number): boolean {
	return (
		terrain === TERRAIN.COAL ||
		terrain === TERRAIN.IRON_ORE ||
		terrain === TERRAIN.COPPER_ORE ||
		terrain === TERRAIN.GOLD_ORE ||
		terrain === TERRAIN.ALUMINIUM_ORE
	);
}

/**
 * Total EP to survey a tile: ring² (axial ring from center).
 * Ring 1 → 1 EP, ring 100 → 10_000 EP. Center (ring 0) uses 0.
 */
export function epRequiredForTile(q: number, r: number): number {
	const ring = axialRing({ q, r });
	if (ring <= 0) return 0;
	return ring * ring;
}

export function tileKey(q: number, r: number): string {
	return axialKey(q, r);
}

export type RiverOverlayInfo = {
	/** 0 = none, 1/2/3 choose texture family. */
	kind: number;
	/** Rotation in 60 degree steps (0..5); shader applies CCW +steps × 60° on river decal UV. */
	rotSteps: number;
	/** Kind 3 only: sorted axial edge indices `(min,max)` used for `riverother.png` lookup. */
	kind3SortedPair?: readonly [number, number];
};

/**
 * Screen-parallel compass for axial neighbor index 0..5 (flat-top hex, `axialToWorld` / map camera).
 * Must match WebGL: **world y increases upward** (see `worldToNdcMatrix` — NDC y up). Older debug text
 * assumed browser-style +y down, which **swapped** the four diagonal names (1↔5, 2↔4).
 */
export const RIVER_AXIAL_EDGE_LABELS = [
	'right',
	'bottom-right',
	'bottom-left',
	'left',
	'top-left',
	'top-right'
] as const;

export type RiverNeighborDebug = {
	/** Index 0..5, same order as `axialNeighbors`. */
	dir: number;
	edge: (typeof RIVER_AXIAL_EDGE_LABELS)[number];
	/** Procedural terrain on that neighbor hex (`terrainForTile` / overlay recipe). */
	terrainId: number;
	/** Buckets used by `riverOverlayForTile` (river vs sea/lake/deep vs other). */
	overlayRole: 'river' | 'water' | 'land';
};

function neighborOverlayRole(terrainId: number): RiverNeighborDebug['overlayRole'] {
	if (terrainId === TERRAIN.RIVER) return 'river';
	if (terrainId === TERRAIN.SEA || terrainId === TERRAIN.DEEP_SEA || terrainId === TERRAIN.LAKE) {
		return 'water';
	}
	return 'land';
}

/** Six neighbors of the cell with procedural terrain — for debugging river overlay math. */
export function riverNeighborDebugForTile(
	seed: number,
	q: number,
	r: number,
	recipeRingCap?: number
): RiverNeighborDebug[] {
	const dirs = axialNeighbors({ q, r });
	const out: RiverNeighborDebug[] = [];
	for (let i = 0; i < 6; i++) {
		const n = dirs[i]!;
		const terrainId = terrainForTile(seed, n.q, n.r, recipeRingCap);
		out.push({
			dir: i,
			edge: RIVER_AXIAL_EDGE_LABELS[i]!,
			terrainId,
			overlayRole: neighborOverlayRole(terrainId)
		});
	}
	return out;
}

/**
 * Deterministic river sprite metadata from full generated terrain, independent of what tiles
 * are currently materialized on the client/server frontier.
 */
export function riverOverlayForTile(
	seed: number,
	q: number,
	r: number,
	recipeRingCap?: number
): RiverOverlayInfo {
	if (terrainForTile(seed, q, r, recipeRingCap) !== TERRAIN.RIVER) return { kind: 0, rotSteps: 0 };

	const carved = riverDecalForTileFromRecipe(seed, q, r, recipeRingCap);
	if (carved) {
		const out: RiverOverlayInfo = { kind: carved.kind, rotSteps: carved.rot };
		if (carved.kind3Pair) out.kind3SortedPair = carved.kind3Pair;
		return out;
	}

	const dirs = axialNeighbors({ q, r });
	const riverConnected: number[] = [];
	const waterConnected: number[] = [];
	const waterConnectedMask = new Array<boolean>(6).fill(false);
	for (let i = 0; i < dirs.length; i++) {
		const n = dirs[i]!;
		const nt = terrainForTile(seed, n.q, n.r, recipeRingCap);
		if (nt === TERRAIN.RIVER) riverConnected.push(i);
		if (nt === TERRAIN.SEA || nt === TERRAIN.DEEP_SEA || nt === TERRAIN.LAKE) {
			waterConnected.push(i);
			waterConnectedMask[i] = true;
		}
	}

	function sep(a: number, b: number): number {
		const d = Math.abs(a - b);
		return Math.min(d, 6 - d);
	}

	let connected: number[] = [];
	if (riverConnected.length >= 2) {
		// Include sea/lake/deep so pair choice can prefer outlet-to-water over river–river when
		// two streams meet on one hex before the same sea.
		connected = Array.from(new Set([...riverConnected, ...waterConnected])).sort((a, b) => a - b);
	} else if (riverConnected.length === 1 && waterConnected.length >= 1) {
		// Use every river + water edge (not just [river, one water]). Otherwise e.g. river on TR
		// plus lake on L and sea on BR only saw (1,3) or (1,5) and could never pick (3,5) → rot 3.
		connected = Array.from(new Set([...riverConnected, ...waterConnected])).sort((a, b) => a - b);
	} else if (waterConnected.length >= 2) {
		connected = [...waterConnected];
	} else {
		return { kind: 0, rotSteps: 0 };
	}

	// When both sea/lake and 2+ river edges exist, do not pick a river–river-only pair: that
	// reads as the streams joining each other instead of both exiting to the shared water.
	const skipRiverRiverPair =
		waterConnected.length > 0 && riverConnected.length >= 2;

	// Prefer the maximum graph separation. When several pairs tie at sep 2, take the
	// lexicographically largest sorted pair — e.g. {1,3,5} → (3,5) for L↔BR (rot 3), not (1,3) (rot 5).
	let bestSep = -1;
	let targetA = 0;
	let targetB = 0;
	for (let i = 0; i < connected.length; i++) {
		for (let j = i + 1; j < connected.length; j++) {
			const a = connected[i]!;
			const b = connected[j]!;
			if (
				skipRiverRiverPair &&
				!waterConnectedMask[a] &&
				!waterConnectedMask[b]
			) {
				continue;
			}
			const s = sep(a, b);
			const aa = Math.min(a, b);
			const bb = Math.max(a, b);
			if (s > bestSep) {
				bestSep = s;
				targetA = aa;
				targetB = bb;
			} else if (s === bestSep) {
				if (aa > targetA || (aa === targetA && bb > targetB)) {
					targetA = aa;
					targetB = bb;
				}
			}
		}
	}
	if (bestSep < 0) return { kind: 0, rotSteps: 0 };

	const dec = riverDecalFromSortedEdgePair(targetA, targetB);
	const out: RiverOverlayInfo = { kind: dec.kind, rotSteps: dec.rotSteps };
	if (dec.kind === 3) out.kind3SortedPair = [targetA, targetB];
	return out;
}

/** Shader / asset name for debug UI (`kind` from `riverOverlayForTile`). */
export function riverOverlayTextureLabel(kind: number): string {
	if (kind <= 0) return '— (no overlay)';
	if (kind === 1) return 'riveradjacent.png → u_riverAdj';
	if (kind === 2) return 'riveropposite.png → u_riverOpp';
	if (kind === 3) return 'riverother.png → u_riverOther';
	return `unknown kind ${kind}`;
}

export type PreviewTile = {
	q: number;
	r: number;
	terrain: number;
	epRequired: number;
};

/** Neighbors inside ring cap that should exist as preview when (q,r) becomes explored. */
export function frontierNeighbors(q: number, r: number, ringCap: number): Axial[] {
	return axialNeighbors({ q, r }).filter((n) => axialRing(n) <= ringCap);
}
