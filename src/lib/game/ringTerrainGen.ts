import type { Axial } from '$lib/hex/coords.js';
import { axialKey, axialNeighbors, axialRing, parseAxialKey } from '$lib/hex/coords.js';
import { RING_CAP_DEFAULT, TERRAIN } from '$lib/game/constants.js';
import { riverDecalFromSortedEdgePair } from '$lib/game/riverDecalFromEdges.js';
import ringRecipeJson from '$lib/game/ringRecipe.json';

type RecipeFile = {
	version: number;
	fallback: Record<string, number>;
	rings: Array<{ ring: number; weights: Record<string, number> }>;
};

const recipeData = ringRecipeJson as unknown as RecipeFile;

const TERRAIN_NAME_TO_ID: Record<string, number> = {
	STORM: TERRAIN.STORM,
	COAL: TERRAIN.COAL,
	IRON_ORE: TERRAIN.IRON_ORE,
	COPPER_ORE: TERRAIN.COPPER_ORE,
	GOLD_ORE: TERRAIN.GOLD_ORE,
	ALUMINIUM_ORE: TERRAIN.ALUMINIUM_ORE,
};

const MAX_RECIPE_RING = Math.max(...recipeData.rings.map((r) => r.ring), 0);

export type RiverCarvedDecal = {
	kind: number;
	rot: number;
	kind3Pair?: readonly [number, number];
};

type SeedCache = { maxRing: number; tiles: Map<string, number>; riverDecal: Map<string, RiverCarvedDecal> };
/** Terrain depends on total rings built; cache per (seed, recipeRingCap). */
const caches = new Map<string, SeedCache>();

function terrainCacheKey(seed: number, recipeRingCap: number): string {
	return `${seed}:${recipeRingCap}`;
}

const recipeByRing = new Map<number, Record<string, number>>();
for (const row of recipeData.rings) {
	recipeByRing.set(row.ring, row.weights);
}

const SAFE_LAND_RING = 2;
const TARGET_SEA_RATIO = 0.2;
const MAX_MOUNTAIN_LAND_RATIO = 0.12;

/** 0 = no inner starter shaping (pure noise); 1 = full meadow blob + sea bias. Lower for less uniform center land. */
const STARTER_BLOB_OPACITY = 0.55;
const ENABLE_MAP_GEN_TIMING =
	typeof process !== 'undefined' &&
	process.env.NODE_ENV !== 'production' &&
	process.env.MAP_GEN_TIMING === '1';
const NEIGHBOR_DQ = [1, 1, 0, -1, -1, 0] as const;
const NEIGHBOR_DR = [0, -1, -1, 0, 1, 1] as const;

function nowMs(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function makeRng(seed: number, ring: number): () => number {
	let s = Math.imul(seed ^ Math.imul(ring, 0x9e3779b1), 0x85ebca6b) | 0;
	return () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return (s >>> 0) / 4294967296;
	};
}

function shuffleInPlace<T>(arr: T[], rnd: () => number): void {
	for (let i = arr.length - 1; i > 0; i--) {
		const j = Math.floor(rnd() * (i + 1));
		[arr[i], arr[j]] = [arr[j]!, arr[i]!];
	}
}

function listRingCells(ring: number): Axial[] {
	if (ring === 0) return [{ q: 0, r: 0 }];
	const out: Axial[] = [];
	for (let q = -ring; q <= ring; q++) {
		for (let r = -ring; r <= ring; r++) {
			if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === ring) out.push({ q, r });
		}
	}
	return out;
}

function listDiskCells(maxRing: number): Axial[] {
	const total = 1 + 3 * maxRing * (maxRing + 1);
	const out = new Array<Axial>(total);
	let i = 0;
	for (let ring = 0; ring <= maxRing; ring++) {
		const cells = listRingCells(ring);
		for (const cell of cells) out[i++] = cell;
	}
	return out;
}

function hash32(x: number, y: number, seed: number): number {
	let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
	h = (h ^ (h >>> 13)) | 0;
	h = Math.imul(h, 1274126177);
	return h ^ (h >>> 16);
}

function rand01(x: number, y: number, seed: number): number {
	return (hash32(x, y, seed) >>> 0) / 4294967295;
}

function clamp01(v: number): number {
	return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	if (edge0 === edge1) return x < edge0 ? 0 : 1;
	const t = clamp01((x - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
}

function fade(t: number): number {
	// Quintic easing for smooth value-noise interpolation.
	return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function valueNoise2D(x: number, y: number, seed: number): number {
	const x0 = Math.floor(x);
	const y0 = Math.floor(y);
	const x1 = x0 + 1;
	const y1 = y0 + 1;
	const tx = x - x0;
	const ty = y - y0;
	const u = fade(tx);
	const v = fade(ty);

	const v00 = rand01(x0, y0, seed) * 2 - 1;
	const v10 = rand01(x1, y0, seed) * 2 - 1;
	const v01 = rand01(x0, y1, seed) * 2 - 1;
	const v11 = rand01(x1, y1, seed) * 2 - 1;

	return lerp(lerp(v00, v10, u), lerp(v01, v11, u), v);
}

function fbm(x: number, y: number, seed: number, octaves = 5, lacunarity = 2, gain = 0.5): number {
	let total = 0;
	let amp = 1;
	let freq = 1;
	let maxAmp = 0;
	for (let i = 0; i < octaves; i++) {
		total += valueNoise2D(x * freq, y * freq, seed + i * 1013) * amp;
		maxAmp += amp;
		amp *= gain;
		freq *= lacunarity;
	}
	return total / maxAmp;
}

function warpedAxial(q: number, r: number, seed: number): { q: number; r: number } {
	const wx = fbm(q * 0.045, r * 0.045, seed ^ 0x6261c0a5, 3, 2, 0.55) * 2.8;
	const wr = fbm(q * 0.045, r * 0.045, seed ^ 0x517ee111, 3, 2, 0.55) * 2.8;
	return { q: q + wx, r: r + wr };
}

function elevationAt(q: number, r: number, seed: number): number {
	const w = warpedAxial(q, r, seed);
	const continent = fbm(w.q * 0.016, w.r * 0.016, seed ^ 0x1111aaaa, 5, 2, 0.55);
	const macro = fbm(w.q * 0.035, w.r * 0.035, seed ^ 0x2222bbbb, 4, 2, 0.5);
	const ridged = 1 - Math.abs(fbm(w.q * 0.052, w.r * 0.052, seed ^ 0x3333cccc, 4, 2.1, 0.52));
	const detail = fbm(w.q * 0.094, w.r * 0.094, seed ^ 0x4444dddd, 3, 2.2, 0.45);
	const h = continent * 0.62 + macro * 0.2 + ridged * 0.1 + detail * 0.08;
	return Math.max(-1, Math.min(1, h));
}

function seaScoreAt(q: number, r: number, seed: number, elevation: number): number {
	// Ocean-sized features + moisture + small breakup.
	const oceanPlate = fbm(q * 0.0075, r * 0.0075, seed ^ 0x5017babe, 4, 2, 0.56);
	const moisture = fbm(q * 0.023, r * 0.023, seed ^ 0x9e4d6b2c, 4, 2.05, 0.5);
	const coastBreak = fbm(q * 0.061, r * 0.061, seed ^ 0xdead10cc, 2, 2.2, 0.55);
	const jitter = rand01(Math.floor(q * 8), Math.floor(r * 8), seed ^ 0x89abcdef) * 2 - 1;
	return elevation * 0.6 + oceanPlate * 0.25 + moisture * 0.1 + coastBreak * 0.05 + jitter * 0.008;
}

export function terrainNoiseSample(seed: number, q: number, r: number): number {
	return seaScoreAt(q, r, seed, elevationAt(q, r, seed));
}

function percentile(sorted: number[], p: number): number {
	if (sorted.length === 0) return 0;
	const idx = Math.max(0, Math.min(sorted.length - 1, Math.round((sorted.length - 1) * clamp01(p))));
	return sorted[idx]!;
}

function weightsToCounts(weights: Record<string, number>, total: number): Map<string, number> {
	const entries = Object.entries(weights).filter(([, w]) => w > 0);
	if (entries.length === 0 || total <= 0) return new Map();
	const sumW = entries.reduce((s, [, w]) => s + w, 0);
	const floors: [string, number][] = entries.map(([k, w]) => [k, Math.floor((w / sumW) * total)]);
	const out = new Map(floors);
	let rem = total - floors.reduce((s, [, n]) => s + n, 0);
	const frac = entries.map(([k, w]) => ({ k, frac: (w / sumW) * total - Math.floor((w / sumW) * total) })).sort((a, b) => b.frac - a.frac);
	for (let i = 0; i < rem; i++) {
		const k = frac[i % frac.length]!.k;
		out.set(k, (out.get(k) ?? 0) + 1);
	}
	return out;
}

function computeCoastDistance(tiles: Axial[], terrain: Map<string, number>): Map<string, number> {
	const dist = new Map<string, number>();
	const queue: Axial[] = [];
	const tileSet = new Set<string>(tiles.map((t) => axialKey(t.q, t.r)));
	const isWater = (t: number | undefined) =>
		t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA || t === TERRAIN.LAKE;
	for (const t of tiles) {
		const k = axialKey(t.q, t.r);
		if (isWater(terrain.get(k))) {
			dist.set(k, 0);
			queue.push(t);
		}
	}
	let qi = 0;
	while (qi < queue.length) {
		const curr = queue[qi++]!;
		const d = dist.get(axialKey(curr.q, curr.r))!;
		for (const nb of axialNeighbors(curr)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk)) continue;
			if (!dist.has(nk)) {
				dist.set(nk, d + 1);
				queue.push(nb);
			}
		}
	}
	return dist;
}

function computeOceanDepth(tiles: Axial[], terrain: Map<string, number>): Map<string, number> {
	const depth = new Map<string, number>();
	const queue: Axial[] = [];
	const tileSet = new Set<string>(tiles.map((t) => axialKey(t.q, t.r)));
	const isOcean = (t: number | undefined) => t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA;

	for (const t of tiles) {
		const k = axialKey(t.q, t.r);
		if (!isOcean(terrain.get(k))) continue;
		let coastAdjacent = false;
		for (const nb of axialNeighbors(t)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk)) continue;
			if (!isOcean(terrain.get(nk))) {
				coastAdjacent = true;
				break;
			}
		}
		if (coastAdjacent) {
			depth.set(k, 0);
			queue.push(t);
		}
	}

	if (queue.length === 0) {
		for (const t of tiles) {
			const k = axialKey(t.q, t.r);
			if (isOcean(terrain.get(k))) {
				depth.set(k, 0);
				queue.push(t);
			}
		}
	}

	let qi = 0;
	while (qi < queue.length) {
		const cur = queue[qi++]!;
		const ck = axialKey(cur.q, cur.r);
		const cd = depth.get(ck) ?? 0;
		for (const nb of axialNeighbors(cur)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk) || depth.has(nk)) continue;
			if (!isOcean(terrain.get(nk))) continue;
			depth.set(nk, cd + 1);
			queue.push(nb);
		}
	}

	return depth;
}

/** Sea bodies smaller than this (connected SEA+DEEP_SEA hex count) are lakes only: no deep water, not treated as ocean. */
const MIN_OCEAN_SEA_HEXES = 40;

function demoteSmallSeaBodiesToLakes(tiles: Axial[], terrain: Map<string, number>, tileSet: Set<string>): void {
	const isSeaBody = (t: number | undefined) => t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA;
	const visited = new Set<string>();
	for (const start of tiles) {
		const sk = axialKey(start.q, start.r);
		if (!tileSet.has(sk) || visited.has(sk) || !isSeaBody(terrain.get(sk))) continue;
		const queue: Axial[] = [start];
		const comp: Axial[] = [];
		let qi = 0;
		while (qi < queue.length) {
			const cur = queue[qi++]!;
			const ck = axialKey(cur.q, cur.r);
			if (!tileSet.has(ck) || visited.has(ck)) continue;
			const ct = terrain.get(ck);
			if (!isSeaBody(ct)) continue;
			visited.add(ck);
			comp.push(cur);
			for (const nb of axialNeighbors(cur)) {
				const nk = axialKey(nb.q, nb.r);
				if (!tileSet.has(nk) || visited.has(nk)) continue;
				if (isSeaBody(terrain.get(nk))) queue.push(nb);
			}
		}
		if (comp.length >= MIN_OCEAN_SEA_HEXES) continue;
		for (const c of comp) {
			terrain.set(axialKey(c.q, c.r), TERRAIN.LAKE);
		}
	}
}

/**
 * Large ocean bodies need at least one DEEP_SEA tile or rivers can never validate (everything becomes LAKE).
 * Only runs for bodies with at least MIN_OCEAN_SEA_HEXES tiles (smaller bodies are already lakes).
 */
function ensureMajorOceansHaveDeepWater(
	tiles: Axial[],
	terrain: Map<string, number>,
	tileSet: Set<string>,
	oceanDepth: Map<string, number>
): void {
	const isSeaBody = (t: number | undefined) => t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA;
	const visited = new Set<string>();
	for (const start of tiles) {
		const sk = axialKey(start.q, start.r);
		if (!tileSet.has(sk) || visited.has(sk) || !isSeaBody(terrain.get(sk))) continue;
		const queue: Axial[] = [start];
		const comp: Axial[] = [];
		let hasDeep = false;
		let qi = 0;
		while (qi < queue.length) {
			const cur = queue[qi++]!;
			const ck = axialKey(cur.q, cur.r);
			if (!tileSet.has(ck) || visited.has(ck)) continue;
			const ct = terrain.get(ck);
			if (!isSeaBody(ct)) continue;
			visited.add(ck);
			comp.push(cur);
			if (ct === TERRAIN.DEEP_SEA) hasDeep = true;
			for (const nb of axialNeighbors(cur)) {
				const nk = axialKey(nb.q, nb.r);
				if (!tileSet.has(nk) || visited.has(nk)) continue;
				if (isSeaBody(terrain.get(nk))) queue.push(nb);
			}
		}
		if (hasDeep || comp.length < MIN_OCEAN_SEA_HEXES) continue;
		let best: Axial | null = null;
		let bestD = -1;
		for (const c of comp) {
			const k = axialKey(c.q, c.r);
			if (terrain.get(k) !== TERRAIN.SEA) continue;
			const d = oceanDepth.get(k) ?? 0;
			if (d > bestD) {
				bestD = d;
				best = c;
			}
		}
		if (best) terrain.set(axialKey(best.q, best.r), TERRAIN.DEEP_SEA);
	}
}

/** Bodies made only of SEA (no DEEP_SEA) become LAKE — true ocean always has deep water. */
function convertShallowSeaBodiesToLakes(tiles: Axial[], terrain: Map<string, number>, tileSet: Set<string>): void {
	const isSeaBody = (t: number | undefined) => t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA;
	const visited = new Set<string>();
	for (const start of tiles) {
		const sk = axialKey(start.q, start.r);
		if (!tileSet.has(sk) || visited.has(sk) || !isSeaBody(terrain.get(sk))) continue;
		const queue: Axial[] = [start];
		const comp: Axial[] = [];
		let hasDeep = false;
		let qi = 0;
		while (qi < queue.length) {
			const cur = queue[qi++]!;
			const ck = axialKey(cur.q, cur.r);
			if (!tileSet.has(ck) || visited.has(ck)) continue;
			const ct = terrain.get(ck);
			if (!isSeaBody(ct)) continue;
			visited.add(ck);
			comp.push(cur);
			if (ct === TERRAIN.DEEP_SEA) hasDeep = true;
			for (const nb of axialNeighbors(cur)) {
				const nk = axialKey(nb.q, nb.r);
				if (!tileSet.has(nk) || visited.has(nk)) continue;
				if (isSeaBody(terrain.get(nk))) queue.push(nb);
			}
		}
		if (hasDeep) continue;
		for (const c of comp) {
			const k = axialKey(c.q, c.r);
			if (terrain.get(k) === TERRAIN.SEA) terrain.set(k, TERRAIN.LAKE);
		}
	}
}

/** Flood-fill through SEA / DEEP_SEA / LAKE — outlet is valid only if it reaches real ocean (DEEP_SEA). */
function outletReachesDeepOcean(
	terrain: Map<string, number>,
	tileSet: Set<string>,
	outlet: Axial
): boolean {
	const startKey = axialKey(outlet.q, outlet.r);
	const isConnectiveWater = (t: number | undefined) =>
		t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA || t === TERRAIN.LAKE;
	if (!isConnectiveWater(terrain.get(startKey))) return false;
	if (terrain.get(startKey) === TERRAIN.DEEP_SEA) return true;
	const seen = new Set<string>([startKey]);
	const queue: Axial[] = [outlet];
	let qi = 0;
	while (qi < queue.length) {
		const cur = queue[qi++]!;
		const ck = axialKey(cur.q, cur.r);
		const ct = terrain.get(ck);
		if (ct === TERRAIN.DEEP_SEA) return true;
		for (const nb of axialNeighbors(cur)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk) || seen.has(nk)) continue;
			if (!isConnectiveWater(terrain.get(nk))) continue;
			seen.add(nk);
			queue.push(nb);
		}
	}
	return false;
}

function axialCmp(a: Axial, b: Axial): number {
	if (a.q !== b.q) return a.q - b.q;
	return a.r - b.r;
}

function isTraversableRiverCorridor(t: number | undefined): boolean {
	return (
		t === TERRAIN.MEADOW ||
		t === TERRAIN.HILLS ||
		t === TERRAIN.ROCK ||
		t === TERRAIN.LAKE
	);
}

/** True if this hex touches water that connects to deep ocean (river may end at that water). */
function cellTouchesOceanLinkedWater(
	tile: Axial,
	terrain: Map<string, number>,
	tileSet: Set<string>,
	outletMemo: Map<string, boolean>
): boolean {
	for (const nb of axialNeighbors(tile)) {
		const nk = axialKey(nb.q, nb.r);
		if (!tileSet.has(nk)) continue;
		const nt = terrain.get(nk);
		if (nt !== TERRAIN.SEA && nt !== TERRAIN.DEEP_SEA && nt !== TERRAIN.LAKE) continue;
		let reaches = outletMemo.get(nk);
		if (reaches === undefined) {
			reaches = outletReachesDeepOcean(terrain, tileSet, nb);
			outletMemo.set(nk, reaches);
		}
		if (reaches) return true;
	}
	return false;
}

/**
 * Fewest hex steps through land + lakes to a hex that borders ocean-linked water.
 * Greedy elevation walks hug shorelines; this gives a single main stem (no branches).
 */
function buildDistToOceanFrontier(
	tiles: Axial[],
	terrain: Map<string, number>,
	tileSet: Set<string>
): Map<string, number> {
	const dist = new Map<string, number>();
	const queue: Axial[] = [];
	const outletMemo = new Map<string, boolean>();
	for (const tile of tiles) {
		const k = axialKey(tile.q, tile.r);
		if (!isTraversableRiverCorridor(terrain.get(k))) continue;
		if (!cellTouchesOceanLinkedWater(tile, terrain, tileSet, outletMemo)) continue;
		dist.set(k, 0);
		queue.push(tile);
	}
	let qi = 0;
	while (qi < queue.length) {
		const cur = queue[qi++]!;
		const ck = axialKey(cur.q, cur.r);
		const d = dist.get(ck) ?? 0;
		for (const nb of axialNeighbors(cur)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk) || dist.has(nk)) continue;
			if (!isTraversableRiverCorridor(terrain.get(nk))) continue;
			dist.set(nk, d + 1);
			queue.push(nb);
		}
	}
	return dist;
}

function collectLakeComponentKeys(start: Axial, terrain: Map<string, number>, tileSet: Set<string>): Set<string> {
	const out = new Set<string>();
	const queue: Axial[] = [start];
	let qi = 0;
	while (qi < queue.length) {
		const cur = queue[qi++]!;
		const ck = axialKey(cur.q, cur.r);
		if (!tileSet.has(ck) || out.has(ck)) continue;
		if (terrain.get(ck) !== TERRAIN.LAKE) continue;
		out.add(ck);
		for (const nb of axialNeighbors(cur)) queue.push(nb);
	}
	return out;
}

/** Land cells sharing an edge with this mountain-lake body (outflow candidates). */
function landOutletsBesideLakeBody(
	lakeBody: Set<string>,
	terrain: Map<string, number>,
	tileSet: Set<string>
): Axial[] {
	const starters: Axial[] = [];
	const seen = new Set<string>();
	for (const lk of lakeBody) {
		const p = parseAxialKey(lk);
		for (const nb of axialNeighbors(p)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk) || lakeBody.has(nk) || seen.has(nk)) continue;
			const nt = terrain.get(nk);
			if (nt !== TERRAIN.MEADOW && nt !== TERRAIN.HILLS && nt !== TERRAIN.ROCK) continue;
			seen.add(nk);
			starters.push(nb);
		}
	}
	return starters;
}

function neighborDirIndex(from: Axial, to: Axial): number | null {
	for (let i = 0; i < 6; i++) {
		if (from.q + NEIGHBOR_DQ[i]! === to.q && from.r + NEIGHBOR_DR[i]! === to.r) return i;
	}
	return null;
}

/** Kind/rot from path tangent + lake/sea arms (authoritative vs neighbor guessing). */
function riverDecalAlongCarvedPath(
	path: Axial[],
	i: number,
	lakeBody: Set<string>,
	tileSet: Set<string>,
	terrain: Map<string, number>
): RiverCarvedDecal | null {
	const p = path[i]!;

	let prev: Axial;
	if (i > 0) {
		prev = path[i - 1]!;
	} else {
		let found: Axial | null = null;
		for (const nb of axialNeighbors(p)) {
			if (lakeBody.has(axialKey(nb.q, nb.r))) {
				found = nb;
				break;
			}
		}
		if (!found) return null;
		prev = found;
	}

	let next: Axial | null = null;
	if (i + 1 < path.length) {
		next = path[i + 1]!;
	} else {
		for (const nb of axialNeighbors(p)) {
			if (nb.q === prev.q && nb.r === prev.r) continue;
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk)) continue;
			const t = terrain.get(nk);
			if (t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA || t === TERRAIN.LAKE) {
				next = nb;
				break;
			}
		}
	}
	if (!next) return null;

	const d0 = neighborDirIndex(p, prev);
	const d1 = neighborDirIndex(p, next);
	if (d0 === null || d1 === null) return null;
	const aa = Math.min(d0, d1);
	const bb = Math.max(d0, d1);
	const dec = riverDecalFromSortedEdgePair(aa, bb);
	const out: RiverCarvedDecal = { kind: dec.kind, rot: dec.rotSteps };
	if (dec.kind === 3) out.kind3Pair = [aa, bb];
	return out;
}

/** 1/N steps take axis-straight continuation when available; rest meander among shortest-path cells. */
const RIVER_STRAIGHT_STEP_ONE_IN = 12;
/** When only one `dist−1` neighbor exists, still-long straight corridors are common; occasionally step along the same BFS layer to meander. */
const RIVER_SIDESTEP_ONE_IN = 4;
const RIVER_SIDESTEP_MAX_STREAK = 2;

function pickRiverStepMeander(
	candidates: Axial[],
	pathSalt: number,
	guard: number,
	heightMap: Map<string, number>
): Axial {
	let best: Axial | null = null;
	let bestScore = Infinity;
	let bestTie = 0xffffffff;
	for (const nb of candidates) {
		const nk = axialKey(nb.q, nb.r);
		const e = heightMap.get(nk) ?? 0;
		const jitter = rand01(nb.q, nb.r, pathSalt ^ guard ^ 0xc0ffee) * 0.85;
		const score = e * 0.18 + jitter;
		const tie = hash32(nb.q, nb.r, pathSalt ^ guard) >>> 0;
		if (score < bestScore || (score === bestScore && tie < bestTie)) {
			bestScore = score;
			bestTie = tie;
			best = nb;
		}
	}
	return best!;
}

/**
 * Retrace BFS toward ocean: each step usually moves to dist − 1 (shortest path).
 * When that layer has a single hex for many steps in a row, the river becomes a ruler-straight
 * channel after the first outlet choice — so we sometimes move to a same-dist neighbor (contour
 * sidestep) for a few steps, then resume toward the sea.
 */
function traceShortestPathToOcean(
	start: Axial,
	dist: Map<string, number>,
	tileSet: Set<string>,
	pathSalt: number,
	heightMap: Map<string, number>
): Axial[] | null {
	const sk = axialKey(start.q, start.r);
	if (!dist.has(sk)) return null;
	const path: Axial[] = [start];
	const pathKeySet = new Set<string>([sk]);
	let cur = start;
	let sidestepStreak = 0;

	for (let guard = 0; guard < 4096; guard++) {
		const ck = axialKey(cur.q, cur.r);
		const curD = dist.get(ck);
		if (curD === undefined) return null;
		if (curD === 0) return path;
		const want = curD - 1;

		const candidates: Axial[] = [];
		const sameLayer: Axial[] = [];
		for (const nb of axialNeighbors(cur)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk)) continue;
			const nd = dist.get(nk);
			if (nd === want) candidates.push(nb);
			if (nd === curD) {
				if (path.length >= 2) {
					const prev = path[path.length - 2]!;
					if (nb.q === prev.q && nb.r === prev.r) continue;
				}
				if (!pathKeySet.has(nk)) sameLayer.push(nb);
			}
		}
		candidates.sort(axialCmp);
		sameLayer.sort(axialCmp);

		const trySidestep =
			sidestepStreak < RIVER_SIDESTEP_MAX_STREAK &&
			candidates.length === 1 &&
			sameLayer.length > 0 &&
			path.length >= 2 &&
			(hash32(cur.q, cur.r, pathSalt ^ guard ^ 0x5eed) >>> 0) % RIVER_SIDESTEP_ONE_IN === 0;

		let next: Axial | null = null;

		if (trySidestep) {
			next = pickRiverStepMeander(sameLayer, pathSalt, guard, heightMap);
			sidestepStreak++;
		} else {
			if (candidates.length === 0) return null;
			sidestepStreak = 0;

			let straightAt: Axial | null = null;
			if (path.length >= 2) {
				const prev2 = path[path.length - 2]!;
				const incoming = neighborDirIndex(cur, prev2);
				if (incoming !== null) {
					const straightDir = (incoming + 3) % 6;
					const prefer = {
						q: cur.q + NEIGHBOR_DQ[straightDir]!,
						r: cur.r + NEIGHBOR_DR[straightDir]!
					};
					const pk = axialKey(prefer.q, prefer.r);
					if (tileSet.has(pk) && dist.get(pk) === want) straightAt = prefer;
				}
			}

			const roll = (hash32(cur.q, cur.r, pathSalt ^ Math.imul(guard, 0x9e3779b1)) >>> 0) % RIVER_STRAIGHT_STEP_ONE_IN;
			if (straightAt != null && roll === 0) {
				next = straightAt;
			} else {
				next = pickRiverStepMeander(candidates, pathSalt, guard, heightMap);
			}
		}

		path.push(next!);
		const nsk = axialKey(next!.q, next!.r);
		pathKeySet.add(nsk);
		cur = next!;
	}
	return null;
}

/** Minimum land hexes along a traced path before carving a river from that mountain lake. */
const MIN_RIVER_LAND_HEXES = 6;

/** Granular labels while building one full disk pass (final ring expansion). */
const TERRAIN_BUILD_PHASES = [
	'Charting elevation and sea moisture…',
	'Placing oceans…',
	'Smoothing coastlines…',
	'Mapping distance to open water…',
	'Spreading hills, mountains, and meadows…',
	'Blending the colony landing zone…',
	'Balancing mountain spread…',
	'Carving mountain lakes…',
	'Setting shallows, depths, and inland seas…',
	'Weaving rivers to the sea…',
	'Securing the spawn region…',
	'Placing ore deposits and storm belts…'
] as const;

/** Yields phase index 0..11 before each major block; sync consumers ignore values. */
function* buildTerrainUpToRingGen(
	seed: number,
	targetRing: number,
	cache: SeedCache
): Generator<number, void> {
	const allTiles = listDiskCells(targetRing);
	const tileSet = new Set(allTiles.map((t) => axialKey(t.q, t.r)));
	const riverDecalOut = new Map<string, RiverCarvedDecal>();

	const heightMap = new Map<string, number>();
	const seaScoreMap = new Map<string, number>();
	const terrain = new Map<string, number>();
	const outerSeaScores: number[] = [];
	const outerElevations: number[] = [];
	const starterInfluence = new Map<string, number>();

	// Soft starter meadow "blob" with noisy edges to avoid harsh circles.
	const starterRadius = Math.max(6, Math.min(14, Math.floor(targetRing * 0.24)));
	const starterInner = starterRadius * 0.55;
	const starterOuter = starterRadius * 1.25;

	yield 0;
	// 1) Evaluate base fields.
	for (const tile of allTiles) {
		const key = axialKey(tile.q, tile.r);
		const e = elevationAt(tile.q, tile.r, seed);
		const s = seaScoreAt(tile.q, tile.r, seed, e);
		const ring = axialRing(tile);
		const wobble = fbm(tile.q * 0.08, tile.r * 0.08, seed ^ 0x7a31beef, 3, 2, 0.55) * 1.8;
		const effectiveRing = ring - wobble;
		const influence = clamp01((1 - smoothstep(starterInner, starterOuter, effectiveRing)) * STARTER_BLOB_OPACITY);
		heightMap.set(key, e);
		seaScoreMap.set(key, s);
		starterInfluence.set(key, influence);
		if (ring > SAFE_LAND_RING) {
			outerSeaScores.push(s);
			outerElevations.push(e);
		}
	}

	yield 1;
	// 2) Initial sea classification from percentile on sea score.
	const seaThreshold = percentile([...outerSeaScores].sort((a, b) => a - b), TARGET_SEA_RATIO);
	for (const tile of allTiles) {
		if (axialRing(tile) <= SAFE_LAND_RING) continue;
		const k = axialKey(tile.q, tile.r);
		const s = seaScoreMap.get(k) ?? 0;
		const starterBias = starterInfluence.get(k) ?? 0;
		// Near spawn, bias away from sea; edge fades smoothly into normal terrain.
		if (s + starterBias * 0.45 <= seaThreshold) {
			terrain.set(k, TERRAIN.SEA);
		}
	}

	const outerTiles = allTiles.filter((t) => axialRing(t) > SAFE_LAND_RING);
	const ringCellsByRing = Array.from({ length: targetRing + 1 }, () => [] as Axial[]);
	for (const tile of allTiles) {
		ringCellsByRing[axialRing(tile)]!.push(tile);
	}

	yield 2;
	// 3) Light smoothing only (keep noise shape recognizable).
	for (const tile of outerTiles) {
		const k = axialKey(tile.q, tile.r);
		const isSea = terrain.get(k) === TERRAIN.SEA;
		let seaNeighbors = 0;
		for (const nb of axialNeighbors(tile)) {
			const nk = axialKey(nb.q, nb.r);
			if (!tileSet.has(nk)) continue;
			if (terrain.get(nk) === TERRAIN.SEA) seaNeighbors++;
		}
		if (isSea && seaNeighbors === 0) terrain.delete(k);
		if (!isSea && seaNeighbors === 6) terrain.set(k, TERRAIN.SEA);
	}

	yield 3;
	// 4) Distance to coast for inland classification.
	const coastDist = computeCoastDistance(allTiles, terrain);
	const sortedElevations = [...outerElevations].sort((a, b) => a - b);
	const mountainCut = percentile(sortedElevations, 0.86);
	const hillCut = percentile(sortedElevations, 0.66);

	yield 4;
	// 5) Land classification.
	for (const tile of allTiles) {
		const k = axialKey(tile.q, tile.r);
		if (terrain.get(k) === TERRAIN.SEA) continue;
		const e = heightMap.get(k) ?? 0;
		const d = coastDist.get(k) ?? 0;
		if (e > mountainCut && d > 6) {
			terrain.set(k, TERRAIN.ROCK);
		} else if (e > hillCut && d > 2) {
			terrain.set(k, TERRAIN.HILLS);
		} else {
			terrain.set(k, TERRAIN.MEADOW);
		}
	}

	yield 5;
	// Blend the starter blob into surrounding terrain: strong center meadow, soft edge transitions.
	for (const tile of allTiles) {
		const k = axialKey(tile.q, tile.r);
		const inf = starterInfluence.get(k) ?? 0;
		const t = terrain.get(k);
		if (inf >= 0.62) {
			terrain.set(k, TERRAIN.MEADOW);
			continue;
		}
		if (inf >= 0.40 && t === TERRAIN.ROCK) {
			terrain.set(k, TERRAIN.HILLS);
			continue;
		}
		if (inf >= 0.28 && t === TERRAIN.HILLS) {
			terrain.set(k, TERRAIN.MEADOW);
		}
	}

	yield 6;
	// 5b) Hard cap mountain share so ROCK never dominates the map.
	const isWater = (t: number | undefined) =>
		t === TERRAIN.SEA || t === TERRAIN.DEEP_SEA || t === TERRAIN.LAKE;
	const outerLandTiles = outerTiles.filter((t) => !isWater(terrain.get(axialKey(t.q, t.r))));
	const maxRockTiles = Math.floor(outerLandTiles.length * MAX_MOUNTAIN_LAND_RATIO);
	const rockTiles = outerLandTiles.filter((t) => terrain.get(axialKey(t.q, t.r)) === TERRAIN.ROCK);
	if (rockTiles.length > maxRockTiles) {
		const toDemote = [...rockTiles]
			.sort(
				(a, b) =>
					(heightMap.get(axialKey(a.q, a.r)) ?? 0) - (heightMap.get(axialKey(b.q, b.r)) ?? 0)
			)
			.slice(0, rockTiles.length - maxRockTiles);
		for (const tile of toDemote) {
			terrain.set(axialKey(tile.q, tile.r), TERRAIN.HILLS);
		}
	}

	yield 7;
	// 6) Mountain lakes: small inland water pockets carved into high ROCK.
	const lakeRnd = makeRng(seed ^ 0x1337beef, targetRing);
	const mountainTiles = outerTiles.filter((t) => {
		const k = axialKey(t.q, t.r);
		return terrain.get(k) === TERRAIN.ROCK && (starterInfluence.get(k) ?? 0) < 0.20;
	});
	shuffleInPlace(mountainTiles, lakeRnd);
	const lakeSeeds: Axial[] = [];
	const maxLakeSeeds = Math.max(2, Math.floor(targetRing / 3));
	for (const seedTile of mountainTiles) {
		if (lakeSeeds.length >= maxLakeSeeds) break;
		const sk = axialKey(seedTile.q, seedTile.r);
		const se = heightMap.get(sk) ?? 0;
		const sd = coastDist.get(sk) ?? 0;
		if (se < mountainCut + 0.05 || sd < 7) continue;
		if (lakeRnd() > 0.22) continue;
		let size = 1 + Math.floor(lakeRnd() * 2);
		const frontier: Axial[] = [seedTile];
		const seen = new Set<string>([sk]);
		let carved = 0;
		let fi = 0;
		while (fi < frontier.length && size > 0) {
			const cur = frontier[fi++]!;
			const ck = axialKey(cur.q, cur.r);
			if (terrain.get(ck) === TERRAIN.SEA || terrain.get(ck) === TERRAIN.LAKE) continue;
			terrain.set(ck, TERRAIN.LAKE);
			carved++;
			size--;
			for (const nb of axialNeighbors(cur)) {
				const nk = axialKey(nb.q, nb.r);
				if (!tileSet.has(nk) || seen.has(nk)) continue;
				if (terrain.get(nk) !== TERRAIN.ROCK) continue;
				seen.add(nk);
				frontier.push(nb);
			}
		}
		if (carved > 0) lakeSeeds.push(seedTile);
	}

	yield 8;
	// 6b) Shallow vs deep sea (true ocean has deep water).
	const oceanDepthPreRiver = computeOceanDepth(allTiles, terrain);
	for (const tile of allTiles) {
		const k = axialKey(tile.q, tile.r);
		if (terrain.get(k) !== TERRAIN.SEA) continue;
		const d = oceanDepthPreRiver.get(k) ?? 0;
		if (d >= 2) terrain.set(k, TERRAIN.DEEP_SEA);
	}

	// Ponds and small seas → lake only (never deep / never classed as ocean for river rules).
	demoteSmallSeaBodiesToLakes(allTiles, terrain, tileSet);

	// Large oceans that still have no deep (e.g. thin coast rings) get one deep tile so rivers can reach the sea.
	ensureMajorOceansHaveDeepWater(allTiles, terrain, tileSet, oceanDepthPreRiver);

	// 6c) Isolated shallow seas (no deep tiles in the body) → lakes; rivers may target these only if they connect to ocean.
	convertShallowSeaBodiesToLakes(allTiles, terrain, tileSet);

	yield 9;
	// 7) Rivers: BFS from ocean frontier; one traced path per mountain lake when it does not reuse existing river land.
	const distToOcean = buildDistToOceanFrontier(allTiles, terrain, tileSet);
	const riverCarvedKeys = new Set<string>();
	const riverLakeOrder = [...lakeSeeds];
	shuffleInPlace(riverLakeOrder, makeRng(seed ^ 0x51eb12, targetRing));

	for (const lakeCenter of riverLakeOrder) {
		const lakeBody = collectLakeComponentKeys(lakeCenter, terrain, tileSet);
		if (lakeBody.size === 0) continue;
		const outlets = landOutletsBesideLakeBody(lakeBody, terrain, tileSet);
		let bestStart: Axial | null = null;
		let bestStartDist = Infinity;
		for (const o of outlets) {
			const od = distToOcean.get(axialKey(o.q, o.r));
			if (od === undefined) continue;
			if (od < bestStartDist || (od === bestStartDist && bestStart && axialCmp(o, bestStart) < 0)) {
				bestStartDist = od;
				bestStart = o;
			}
		}
		if (bestStart === null) continue;
		const pathSalt =
			seed ^
			0x51eb12 ^
			Math.imul(lakeCenter.q, 0x9e3779b1) ^
			Math.imul(lakeCenter.r, 0x85ebca6b);
		const path = traceShortestPathToOcean(bestStart, distToOcean, tileSet, pathSalt, heightMap);
		if (!path) continue;
		let landSteps = 0;
		for (const p of path) {
			const tt = terrain.get(axialKey(p.q, p.r));
			if (tt === TERRAIN.MEADOW || tt === TERRAIN.HILLS || tt === TERRAIN.ROCK) landSteps++;
		}
		if (landSteps < MIN_RIVER_LAND_HEXES) continue;
		let overlapsExistingRiver = false;
		for (const p of path) {
			const pk = axialKey(p.q, p.r);
			if (riverCarvedKeys.has(pk)) {
				overlapsExistingRiver = true;
				break;
			}
		}
		if (overlapsExistingRiver) continue;
		for (let pi = 0; pi < path.length; pi++) {
			const p = path[pi]!;
			const pk = axialKey(p.q, p.r);
			const t = terrain.get(pk);
			if (
				t !== TERRAIN.SEA &&
				t !== TERRAIN.DEEP_SEA &&
				t !== TERRAIN.LAKE &&
				axialRing(p) > SAFE_LAND_RING
			) {
				terrain.set(pk, TERRAIN.RIVER);
				riverCarvedKeys.add(pk);
				const dec = riverDecalAlongCarvedPath(path, pi, lakeBody, tileSet, terrain);
				if (dec) riverDecalOut.set(pk, dec);
			}
		}
	}

	yield 10;
	// 8) Guarantee safe spawn region is land.
	for (const tile of allTiles) {
		if (axialRing(tile) > SAFE_LAND_RING) continue;
		const k = axialKey(tile.q, tile.r);
		terrain.set(k, TERRAIN.MEADOW);
	}

	yield 11;
	// 9) Special resources (ores + STORM) on land only.
	const specialsRnd = makeRng(seed ^ 0xf00dcafe, targetRing);
	for (let ring = 0; ring <= targetRing; ring++) {
		const landCells: Axial[] = [];
		for (const c of ringCellsByRing[ring]!) {
			const t = terrain.get(axialKey(c.q, c.r));
			if (t === TERRAIN.MEADOW) landCells.push(c);
		}

		const weights = ring <= MAX_RECIPE_RING ? (recipeByRing.get(ring) ?? recipeData.fallback) : recipeData.fallback;
		const counts = weightsToCounts(weights, landCells.length);

		shuffleInPlace(landCells, specialsRnd);
		let idx = 0;
		for (const [name, count] of counts) {
			const id = TERRAIN_NAME_TO_ID[name];
			if (!id) continue;
			for (let i = 0; i < count && idx < landCells.length; i++) {
				terrain.set(axialKey(landCells[idx++]!.q, landCells[idx - 1]!.r), id);
			}
		}
	}

	// Commit
	cache.tiles.clear();
	for (const [k, t] of terrain) cache.tiles.set(k, t);
	cache.riverDecal.clear();
	for (const [k, d] of riverDecalOut) cache.riverDecal.set(k, d);
	cache.maxRing = targetRing;
}

function buildTerrainUpToRing(seed: number, targetRing: number, cache: SeedCache): void {
	const g = buildTerrainUpToRingGen(seed, targetRing, cache);
	let n = g.next();
	while (!n.done) {
		n = g.next();
	}
}

async function buildTerrainUpToRingAsync(
	seed: number,
	targetRing: number,
	cache: SeedCache,
	onPhase?: (message: string) => void | Promise<void>
): Promise<void> {
	const gen = buildTerrainUpToRingGen(seed, targetRing, cache);
	let r = gen.next();
	while (!r.done) {
		const idx = r.value;
		const phaseStart = ENABLE_MAP_GEN_TIMING ? nowMs() : 0;
		const msg = TERRAIN_BUILD_PHASES[idx];
		if (msg && onPhase) {
			await onPhase(msg);
			await new Promise<void>((res) => setImmediate(res));
		}
		if (ENABLE_MAP_GEN_TIMING) {
			const elapsed = nowMs() - phaseStart;
			console.debug(`[map-gen] ring ${targetRing} phase ${idx} "${msg ?? 'unknown'}" ${elapsed.toFixed(1)}ms`);
		}
		r = gen.next();
	}
}

/**
 * Builds the procedural terrain cache up to `ringCap` (same final output as first full map query).
 * Awaits between procedural phases so streamed HTTP progress can flush (long CPU was starving the UI).
 */
export async function ensureTerrainCacheForRingCap(
	seed: number,
	ringCap: number,
	onProgress?: (p: { message: string; step: number; total: number }) => void | Promise<void>
): Promise<void> {
	const c = cacheForSeedAndRingCap(seed, ringCap);
	if (c.maxRing >= ringCap) return;
	const phaseCount = TERRAIN_BUILD_PHASES.length;
	const totalSteps = phaseCount;
	let step = 0;
	await buildTerrainUpToRingAsync(seed, ringCap, c, async (msg) => {
		step++;
		await onProgress?.({
			message: msg,
			step: Math.min(step, totalSteps),
			total: totalSteps
		});
	});
}

function cacheForSeedAndRingCap(seed: number, recipeRingCap: number): SeedCache {
	const k = terrainCacheKey(seed, recipeRingCap);
	let c = caches.get(k);
	if (!c) {
		c = { maxRing: -1, tiles: new Map(), riverDecal: new Map() };
		caches.set(k, c);
	}
	return c;
}

/**
 * Terrain for (q,r) on the disk of radius `recipeRingCap` (same as game `ringCap` on the server).
 * Building only up to `axialRing(q,r)` changes coast/river vs a full-cap recipe — always pass ring cap.
 */
export function terrainForTileFromRecipe(
	seed: number,
	q: number,
	r: number,
	recipeRingCap: number = RING_CAP_DEFAULT
): number {
	const ring = axialRing({ q, r });
	if (ring > recipeRingCap) return TERRAIN.MEADOW;

	const c = cacheForSeedAndRingCap(seed, recipeRingCap);
	if (c.maxRing < recipeRingCap) {
		buildTerrainUpToRing(seed, recipeRingCap, c);
	}
	return c.tiles.get(axialKey(q, r)) ?? TERRAIN.MEADOW;
}

/** Sprite kind/rot stored when the river was carved (preferred over neighbor inference). */
export function riverDecalForTileFromRecipe(
	seed: number,
	q: number,
	r: number,
	recipeRingCap: number = RING_CAP_DEFAULT
): RiverCarvedDecal | undefined {
	const ring = axialRing({ q, r });
	if (ring > recipeRingCap) return undefined;

	const c = cacheForSeedAndRingCap(seed, recipeRingCap);
	if (c.maxRing < recipeRingCap) {
		buildTerrainUpToRing(seed, recipeRingCap, c);
	}
	return c.riverDecal.get(axialKey(q, r));
}

export function clearTerrainCache(): void {
	caches.clear();
}