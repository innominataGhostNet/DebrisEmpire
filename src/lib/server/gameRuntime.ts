import type { Game } from '@prisma/client';
import type { ClientGameState } from '$lib/game/clientTypes.js';
import { GameError } from '$lib/game/clientTypes.js';
import {
	BASE_CITY_POWER_KW,
	COAL_PER_MINING_DRILL_PER_TICK,
	COAL_PER_POWERPLANT_PER_TICK,
	COAL_POWERPLANT_BUILD_COAL_COST,
	COAL_POWERPLANT_COST,
	COAL_POWERPLANT_POWER_KW,
	CREDITS_PER_COAL_RATIO,
	CREDITS_PER_EXPLORED_TILE_PER_TICK,
	CREDITS_PER_STONE_RATIO,
	EP_PER_ACTION,
	EXTRACTOR_COST,
	EXTRACTOR_POWER_USE_KW,
	MINING_DRILL_COST,
	MINING_DRILL_POWER_USE_KW,
	RING_CAP_DEFAULT,
	STARTING_COAL,
	STARTING_CREDITS,
	STONE_PER_EXTRACTOR_PER_TICK,
	TICK_INTERVAL_SEC
} from '$lib/game/constants.js';
import {
	cityCreditsPerTick,
	cityUpgradeCost,
	generatorCreditsPerTick
} from '$lib/game/cityEconomy.js';
import {
	parseColonyStateJson,
	parseMapPatchJson,
	patchMapByKey,
	stringifyColonyState,
	type ColonyPersistV1,
	type ColonyTilePersist,
	type MapPatchEntry
} from '$lib/game/colonyPersist.js';
import {
	decodeMapBlob,
	encodeMapBlob,
	encodeMapBlobWithTerrainResolver,
	type DecodedMapBlob,
	type StaticCell
} from '$lib/game/mapBlobCodec.js';
import { diffClientGameState, type ClientGameStateDelta } from '$lib/game/stateDelta.js';
import {
	epRequiredForTile,
	frontierNeighbors,
	isOreTerrain,
	terrainForTile,
	tileKey
} from '$lib/game/tileGen.js';
import { parseAxialKey } from '$lib/hex/coords.js';
import { prisma } from '$lib/server/prisma.js';

/** Prisma `Bytes` fields expect `Uint8Array<ArrayBuffer>`; copy so TS accepts it. */
function bytesForPrisma(buf: Buffer): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(buf);
}

const COLONY_FLUSH_MS = TICK_INTERVAL_SEC * 1000;

const runtimes = new Map<string, GameRuntime>();
const loading = new Map<string, Promise<GameRuntime>>();
let flushTimer: ReturnType<typeof setInterval> | null = null;

function ensureFlushTimer(): void {
	if (flushTimer) return;
	flushTimer = setInterval(() => {
		void flushAllDirty();
	}, 1000);
}

async function flushAllDirty(): Promise<void> {
	const now = Date.now();
	for (const rt of runtimes.values()) {
		if (!rt.dirty) continue;
		if (now - rt.lastFlushMs < COLONY_FLUSH_MS) continue;
		await rt.persistColony();
	}
}

function cloneGameRow(g: Game): Game {
	return { ...g, lastTickAt: new Date(g.lastTickAt) };
}

export class GameRuntime {
	gameId: string;
	gameRow: Game;
	decoded: DecodedMapBlob;
	colony: ColonyPersistV1;
	patches: MapPatchEntry[];
	patchMap: Map<string, MapPatchEntry>;
	dirty = false;
	lastFlushMs = Date.now();
	lastMutMs = Date.now();

	constructor(
		gameId: string,
		gameRow: Game,
		decoded: DecodedMapBlob,
		colony: ColonyPersistV1,
		patches: MapPatchEntry[]
	) {
		this.gameId = gameId;
		this.gameRow = cloneGameRow(gameRow);
		this.decoded = decoded;
		this.colony = colony;
		this.patches = patches;
		this.patchMap = patchMapByKey(patches);
	}

	markDirty(): void {
		this.dirty = true;
		this.lastMutMs = Date.now();
		ensureFlushTimer();
	}

	effectiveStatic(key: string): StaticCell | null {
		const base = this.decoded.byKey.get(key);
		if (!base) return null;
		const p = this.patchMap.get(key);
		if (!p) return base;
		return {
			terrain: p.terrain ?? base.terrain,
			riverKind: p.riverKind ?? base.riverKind,
			riverRot: p.riverRot ?? base.riverRot
		};
	}

	clientScalarState() {
		const g = this.gameRow;
		const step = TICK_INTERVAL_SEC * 1000;
		const next = g.lastTickAt.getTime() + step - Date.now();
		const cl = g.cityLevel ?? 1;
		const cityTick = cityCreditsPerTick(cl);
		const { ex, dr, pl, xp } = this.colony.cx;
		const gameCoal = g.coal ?? 0;
		const coalProduced = dr * COAL_PER_MINING_DRILL_PER_TICK;
		const availableCoal = gameCoal + coalProduced;
		const activePlants = Math.min(pl, Math.floor(availableCoal / COAL_PER_POWERPLANT_PER_TICK));
		const coalAfterPlantFuel = Math.max(
			0,
			availableCoal - activePlants * COAL_PER_POWERPLANT_PER_TICK
		);
		const powerCapacityKw = BASE_CITY_POWER_KW + activePlants * COAL_POWERPLANT_POWER_KW;
		const powerDemandKw = ex * EXTRACTOR_POWER_USE_KW + dr * MINING_DRILL_POWER_USE_KW;
		const hasPower = powerDemandKw <= powerCapacityKw;
		const genTick = hasPower ? generatorCreditsPerTick(ex) : 0;
		const exploredTick = xp * CREDITS_PER_EXPLORED_TILE_PER_TICK;
		return {
			credits: g.credits,
			stone: g.stone,
			coal: gameCoal,
			seed: g.seed,
			ringCap: g.ringCap,
			creditsPerEp: g.creditsPerEp,
			cityLevel: cl,
			cityCreditsPerTick: cityTick,
			generatorCreditsPerTick: genTick,
			exploredCreditsPerTick: exploredTick,
			creditsPerTick:
				cityTick +
				genTick +
				exploredTick +
				Math.floor(coalAfterPlantFuel * CREDITS_PER_COAL_RATIO),
			powerCapacityKw,
			powerDemandKw,
			hasPower,
			nextTickInMs: Math.max(0, next)
		};
	}

	toClientGameState(): ClientGameState {
		const g = this.gameRow;
		const scalar = this.clientScalarState();

		const tiles: ClientGameState['tiles'] = {};
		for (const key of Object.keys(this.colony.t)) {
			const st = this.effectiveStatic(key);
			if (!st) continue;
			const o = this.colony.t[key]!;
			tiles[key] = {
				explored: o.x,
				terrain: st.terrain,
				epProgress: o.p,
				epRequired: o.e,
				building: o.b,
				riverKind: st.riverKind,
				riverRot: st.riverRot
			};
		}

		return {
			id: g.id,
			...scalar,
			tiles
		};
	}

	advanceTicks(): void {
		const g = this.gameRow;
		const now = Date.now();
		const stepMs = TICK_INTERVAL_SEC * 1000;
		let t = g.lastTickAt.getTime();
		let { credits, stone } = g;
		let coal = g.coal ?? 0;
		const { ex, dr, pl, xp } = this.colony.cx;
		while (t + stepMs <= now) {
			coal += dr * COAL_PER_MINING_DRILL_PER_TICK;
			const activePlants = Math.min(pl, Math.floor(coal / COAL_PER_POWERPLANT_PER_TICK));
			coal -= activePlants * COAL_PER_POWERPLANT_PER_TICK;
			const powerCapacityKw = BASE_CITY_POWER_KW + activePlants * COAL_POWERPLANT_POWER_KW;
			const powerDemandKw = ex * EXTRACTOR_POWER_USE_KW + dr * MINING_DRILL_POWER_USE_KW;
			if (powerDemandKw <= powerCapacityKw) {
				stone += ex * STONE_PER_EXTRACTOR_PER_TICK;
			}
			credits += Math.floor(stone * CREDITS_PER_STONE_RATIO);
			credits += cityCreditsPerTick(g.cityLevel ?? 1);
			credits += xp * CREDITS_PER_EXPLORED_TILE_PER_TICK;
			credits += Math.floor(coal * CREDITS_PER_COAL_RATIO);
			coal = 0;
			stone = 0;
			t += stepMs;
		}
		g.lastTickAt = new Date(t);
		g.credits = credits;
		g.stone = stone;
		g.coal = coal;
		this.markDirty();
	}

	ensurePreview(): void {
		const cap = this.gameRow.ringCap;
		const exploredKeys = Object.entries(this.colony.t)
			.filter(([, v]) => v.x)
			.map(([k]) => k);
		for (const k of exploredKeys) {
			const { q, r } = parseAxialKey(k);
			for (const n of frontierNeighbors(q, r, cap)) {
				const nk = tileKey(n.q, n.r);
				if (!this.decoded.byKey.has(nk)) continue;
				if (this.colony.t[nk]) continue;
				this.colony.t[nk] = {
					x: false,
					p: 0,
					e: epRequiredForTile(n.q, n.r),
					b: null
				};
			}
		}
	}

	async persistColony(): Promise<void> {
		if (!this.dirty) return;
		try {
			await prisma.game.update({
				where: { id: this.gameId },
				data: {
					credits: this.gameRow.credits,
					stone: this.gameRow.stone,
					coal: this.gameRow.coal,
					cityLevel: this.gameRow.cityLevel,
					creditsPerEp: this.gameRow.creditsPerEp,
					lastTickAt: this.gameRow.lastTickAt,
					colonyStateJson: stringifyColonyState(this.colony),
					mapPatchJson: JSON.stringify(this.patches)
				}
			});
		} catch (e) {
			const code = e && typeof e === 'object' && 'code' in e ? (e as { code: string }).code : '';
			if (code === 'P2025') {
				invalidateRuntime(this.gameId);
				return;
			}
			throw e;
		}
		this.dirty = false;
		this.lastFlushMs = Date.now();
	}
}

async function ensureGameHasMapBlob(gameId: string): Promise<void> {
	const game = await prisma.game.findUnique({ where: { id: gameId } });
	if (!game) throw new GameError('Game not found', 'NOT_FOUND');
	if (game.mapBlob) return;

	const tiles = await prisma.tile.findMany({ where: { gameId } });
	if (tiles.length > 0) {
		await migrateTilesToBlob(gameId, game, tiles);
		return;
	}

	const buf = await encodeMapBlob(game.seed, game.ringCap);
	const decoded = decodeMapBlob(buf);
	const colony: ColonyPersistV1 = {
		t: { [tileKey(0, 0)]: { x: true, p: 0, e: 0, b: 'primary_hab' } },
		cx: { ex: 0, dr: 0, pl: 0, xp: 1 }
	};
	const tmp = new GameRuntime(gameId, game, decoded, colony, []);
	tmp.ensurePreview();
	await prisma.game.update({
		where: { id: gameId },
		data: {
			mapBlob: bytesForPrisma(buf),
			colonyStateJson: stringifyColonyState(tmp.colony),
			mapPatchJson: '[]'
		}
	});
	invalidateRuntime(gameId);
}

async function migrateTilesToBlob(
	gameId: string,
	game: Game,
	tiles: { q: number; r: number; explored: boolean; epProgress: number; epRequired: number; building: string | null; terrain: number }[]
): Promise<void> {

	const tileByKey = new Map(
		tiles.map((t) => [tileKey(t.q, t.r), t] as const)
	);
	const buf = encodeMapBlobWithTerrainResolver(game.seed, game.ringCap, (q, r) => {
		const row = tileByKey.get(tileKey(q, r));
		return row?.terrain ?? terrainForTile(game.seed, q, r, game.ringCap);
	});

	let ex = 0,
		dr = 0,
		pl = 0,
		xp = 0;
	const t: Record<string, ColonyTilePersist> = {};
	for (const row of tiles) {
		const k = tileKey(row.q, row.r);
		t[k] = { x: row.explored, p: row.epProgress, e: row.epRequired, b: row.building };
		if (row.explored) xp++;
		if (row.building === 'extractor') ex++;
		else if (row.building === 'mining_drill') dr++;
		else if (row.building === 'coal_powerplant') pl++;
	}

	await prisma.$transaction(async (tx) => {
		await tx.tile.deleteMany({ where: { gameId } });
		await tx.game.update({
			where: { id: gameId },
			data: {
				mapBlob: bytesForPrisma(buf),
				colonyStateJson: stringifyColonyState({ t, cx: { ex, dr, pl, xp } }),
				mapPatchJson: '[]'
			}
		});
	});
	invalidateRuntime(gameId);
}

async function loadRuntimeFromDb(gameId: string): Promise<GameRuntime> {
	await ensureGameHasMapBlob(gameId);
	const game = await prisma.game.findUnique({ where: { id: gameId } });
	if (!game?.mapBlob) throw new GameError('Map not initialized', 'BAD_REQUEST');

	const decoded = decodeMapBlob(Buffer.from(game.mapBlob));
	const colony = parseColonyStateJson(game.colonyStateJson);
	reconcileColonyCounts(colony);
	const patches = parseMapPatchJson(game.mapPatchJson);
	return new GameRuntime(gameId, game, decoded, colony, patches);
}

function reconcileColonyCounts(colony: ColonyPersistV1): void {
	let ex = 0,
		dr = 0,
		pl = 0,
		xp = 0;
	for (const o of Object.values(colony.t)) {
		if (o.x) xp++;
		if (o.b === 'extractor') ex++;
		else if (o.b === 'mining_drill') dr++;
		else if (o.b === 'coal_powerplant') pl++;
	}
	colony.cx = { ex, dr, pl, xp };
}

export async function getOrLoadRuntime(gameId: string): Promise<GameRuntime> {
	const cached = runtimes.get(gameId);
	if (cached) return cached;
	let p = loading.get(gameId);
	if (!p) {
		p = loadRuntimeFromDb(gameId).then((rt) => {
			runtimes.set(gameId, rt);
			loading.delete(gameId);
			ensureFlushTimer();
			return rt;
		});
		loading.set(gameId, p);
	}
	return p;
}

export function invalidateRuntime(gameId: string): void {
	runtimes.delete(gameId);
}

export async function loadGameForClientFromRuntime(gameId: string): Promise<ClientGameState | null> {
	const game = await prisma.game.findUnique({ where: { id: gameId } });
	if (!game) return null;
	const rt = await getOrLoadRuntime(gameId);
	rt.advanceTicks();
	return rt.toClientGameState();
}

export async function createNewGameInRuntime(
	onProgress?: (p: { percent: number; message: string }) => void | Promise<void>
): Promise<ClientGameState> {
	const prog = async (pct: number, msg: string) => {
		await onProgress?.({ percent: pct, message: msg });
		await new Promise<void>((r) => setImmediate(() => r()));
	};

	await prog(5, 'Creating colony record…');
	const seed = Math.floor(Math.random() * 2_147_000_000);
	const gameRow = await prisma.game.create({
		data: {
			seed,
			credits: STARTING_CREDITS,
			coal: STARTING_COAL,
			ringCap: RING_CAP_DEFAULT,
			creditsPerEp: 10,
			lastTickAt: new Date()
		}
	});
	const gameId = gameRow.id;

	await prog(7, 'Saved — generating terrain…');
	const mapBuf = await encodeMapBlob(seed, gameRow.ringCap, async (p) => {
		await prog(7 + Math.round((p.percent / 100) * 47), p.message);
	});
	const decoded = decodeMapBlob(mapBuf);

	await prog(55, 'Initializing colony state…');
	const centerKey = tileKey(0, 0);
	const colony: ColonyPersistV1 = {
		t: {
			[centerKey]: { x: true, p: 0, e: 0, b: 'primary_hab' }
		},
		cx: { ex: 0, dr: 0, pl: 0, xp: 1 }
	};

	const rt = new GameRuntime(gameId, gameRow, decoded, colony, []);
	rt.ensurePreview();
	rt.advanceTicks();

	await prisma.game.update({
		where: { id: gameId },
		data: {
			mapBlob: bytesForPrisma(mapBuf),
			colonyStateJson: stringifyColonyState(rt.colony),
			mapPatchJson: '[]',
			credits: rt.gameRow.credits,
			stone: rt.gameRow.stone,
			coal: rt.gameRow.coal,
			lastTickAt: rt.gameRow.lastTickAt
		}
	});

	runtimes.set(gameId, rt);
	rt.dirty = false;
	rt.lastFlushMs = Date.now();
	ensureFlushTimer();

	await prog(88, 'Finalizing…');
	await prog(100, 'Ready.');
	return rt.toClientGameState();
}

export async function runtimeSubmitTurn(
	gameId: string,
	coords: { q: number; r: number }[]
): Promise<ClientGameStateDelta> {
	const rt = await getOrLoadRuntime(gameId);
	if (coords.length === 0) {
		const before = rt.clientScalarState();
		rt.advanceTicks();
		const after = rt.clientScalarState();
		const d: ClientGameStateDelta = {};
		if (before.credits !== after.credits) d.credits = after.credits;
		if (before.stone !== after.stone) d.stone = after.stone;
		if (before.coal !== after.coal) d.coal = after.coal;
		if (before.seed !== after.seed) d.seed = after.seed;
		if (before.ringCap !== after.ringCap) d.ringCap = after.ringCap;
		if (before.creditsPerEp !== after.creditsPerEp) d.creditsPerEp = after.creditsPerEp;
		if (before.cityLevel !== after.cityLevel) d.cityLevel = after.cityLevel;
		if (before.cityCreditsPerTick !== after.cityCreditsPerTick) {
			d.cityCreditsPerTick = after.cityCreditsPerTick;
		}
		if (before.generatorCreditsPerTick !== after.generatorCreditsPerTick) {
			d.generatorCreditsPerTick = after.generatorCreditsPerTick;
		}
		if (before.exploredCreditsPerTick !== after.exploredCreditsPerTick) {
			d.exploredCreditsPerTick = after.exploredCreditsPerTick;
		}
		if (before.creditsPerTick !== after.creditsPerTick) d.creditsPerTick = after.creditsPerTick;
		if (before.powerCapacityKw !== after.powerCapacityKw) d.powerCapacityKw = after.powerCapacityKw;
		if (before.powerDemandKw !== after.powerDemandKw) d.powerDemandKw = after.powerDemandKw;
		if (before.hasPower !== after.hasPower) d.hasPower = after.hasPower;
		if (before.nextTickInMs !== after.nextTickInMs) d.nextTickInMs = after.nextTickInMs;
		return d;
	}
	const prev = rt.toClientGameState();
	rt.advanceTicks();
	for (const { q, r } of coords) {
		const k = tileKey(q, r);
		const o = rt.colony.t[k];
		if (!o) throw new GameError('Unknown tile', 'BAD_REQUEST');
		if (o.x) throw new GameError('Tile already explored', 'BAD_REQUEST');
		const cost = rt.gameRow.creditsPerEp * EP_PER_ACTION;
		if (rt.gameRow.credits < cost) throw new GameError('Not enough credits', 'BAD_REQUEST');
		rt.gameRow.credits -= cost;
		o.p += EP_PER_ACTION;
		if (o.p >= o.e) {
			o.x = true;
			rt.colony.cx.xp++;
			rt.ensurePreview();
		}
	}
	rt.markDirty();
	return diffClientGameState(prev, rt.toClientGameState());
}

export async function runtimeExploreTilesBatchInstant(
	gameId: string,
	coords: { q: number; r: number }[]
): Promise<ClientGameState> {
	const rt = await getOrLoadRuntime(gameId);
	rt.advanceTicks();
	for (const { q, r } of coords) {
		const k = tileKey(q, r);
		const o = rt.colony.t[k];
		if (!o) throw new GameError('Unknown tile', 'BAD_REQUEST');
		if (o.x) continue;
		o.x = true;
		o.p = o.e;
		rt.colony.cx.xp++;
		rt.ensurePreview();
	}
	rt.markDirty();
	return rt.toClientGameState();
}

export async function runtimeExploreTilesBatch(
	gameId: string,
	coords: { q: number; r: number }[]
): Promise<ClientGameState> {
	const rt = await getOrLoadRuntime(gameId);
	rt.advanceTicks();
	for (const { q, r } of coords) {
		const k = tileKey(q, r);
		const o = rt.colony.t[k];
		if (!o) throw new GameError('Unknown tile', 'BAD_REQUEST');
		if (o.x) throw new GameError('Tile already explored', 'BAD_REQUEST');
		const cost = rt.gameRow.creditsPerEp * EP_PER_ACTION;
		if (rt.gameRow.credits < cost) throw new GameError('Not enough credits', 'BAD_REQUEST');
		rt.gameRow.credits -= cost;
		o.p += EP_PER_ACTION;
		if (o.p >= o.e) {
			o.x = true;
			rt.colony.cx.xp++;
			rt.ensurePreview();
		}
	}
	rt.markDirty();
	return rt.toClientGameState();
}

export async function runtimeExploreAllGod(
	gameId: string,
	onProgress?: (p: { percent: number; message: string }) => void | Promise<void>
): Promise<ClientGameState> {
	const prog = async (pct: number, msg: string) => {
		await onProgress?.({ percent: pct, message: msg });
		await new Promise<void>((r) => setImmediate(() => r()));
	};

	const rt = await getOrLoadRuntime(gameId);
	await prog(5, 'Catching up simulation…');
	rt.advanceTicks();

	await prog(15, 'Revealing all tiles…');
	const keys = [...rt.decoded.byKey.keys()];
	const n = keys.length;
	const step = Math.max(1, Math.floor(n / 50));
	let i = 0;
	for (const key of keys) {
		const { q, r } = parseAxialKey(key);
		const e = epRequiredForTile(q, r);
		const prev = rt.colony.t[key];
		rt.colony.t[key] = { x: true, p: e, e, b: prev?.b ?? null };
		i++;
		if (i % step === 0 || i === n) {
			await prog(15 + Math.floor(70 * (i / n)), `Revealed ${i} / ${n}`);
		}
	}
	rt.colony.cx.xp = n;
	rt.markDirty();
	await rt.persistColony();
	await prog(95, 'Finalizing reveal…');
	await prog(97, 'Building full client snapshot…');
	const state = rt.toClientGameState();
	await prog(99, 'Sending full map to browser…');
	return state;
}

export async function runtimeUpgradeCity(gameId: string): Promise<ClientGameState> {
	const rt = await getOrLoadRuntime(gameId);
	rt.advanceTicks();
	const habKey = Object.entries(rt.colony.t).find(([, v]) => v.b === 'primary_hab')?.[0];
	if (!habKey) throw new GameError('No primary habitation', 'BAD_REQUEST');
	const level = rt.gameRow.cityLevel ?? 1;
	const cost = cityUpgradeCost(level);
	if (rt.gameRow.credits < cost) throw new GameError('Not enough credits', 'BAD_REQUEST');
	rt.gameRow.credits -= cost;
	rt.gameRow.cityLevel = level + 1;
	rt.markDirty();
	return rt.toClientGameState();
}

export async function appendMapPatch(gameId: string, patch: MapPatchEntry): Promise<void> {
	const rt = await getOrLoadRuntime(gameId);
	rt.patches.push(patch);
	rt.patchMap = patchMapByKey(rt.patches);
	rt.markDirty();
}

export async function runtimeBuildBuilding(
	gameId: string,
	q: number,
	r: number,
	type: 'extractor' | 'mining_drill' | 'coal_powerplant'
): Promise<ClientGameState> {
	const rt = await getOrLoadRuntime(gameId);
	rt.advanceTicks();
	const k = tileKey(q, r);
	const o = rt.colony.t[k];
	if (!o) throw new GameError('Unknown tile', 'BAD_REQUEST');
	if (!o.x) throw new GameError('Tile not explored', 'BAD_REQUEST');
	if (o.b !== null) throw new GameError('Tile already has a building', 'BAD_REQUEST');

	const st = rt.effectiveStatic(k);
	if (!st) throw new GameError('Unknown tile', 'BAD_REQUEST');

	let creditCost = 0;
	let coalCost = 0;
	if (type === 'extractor') {
		creditCost = EXTRACTOR_COST;
	} else if (type === 'mining_drill') {
		if (!isOreTerrain(st.terrain)) {
			throw new GameError('Mining drills require coal/ore terrain', 'BAD_REQUEST');
		}
		creditCost = MINING_DRILL_COST;
	} else {
		creditCost = COAL_POWERPLANT_COST;
		coalCost = COAL_POWERPLANT_BUILD_COAL_COST;
	}

	const gameCoal = rt.gameRow.coal ?? 0;
	if (rt.gameRow.credits < creditCost) throw new GameError('Not enough credits', 'BAD_REQUEST');
	if (gameCoal < coalCost) throw new GameError('Not enough coal', 'BAD_REQUEST');
	rt.gameRow.credits -= creditCost;
	rt.gameRow.coal = gameCoal - coalCost;
	o.b = type;
	if (type === 'extractor') rt.colony.cx.ex++;
	else if (type === 'mining_drill') rt.colony.cx.dr++;
	else rt.colony.cx.pl++;
	rt.markDirty();
	return rt.toClientGameState();
}
