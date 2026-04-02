import { axialRing, type Axial } from '$lib/hex/coords.js';
import { ensureTerrainCacheForRingCap } from '$lib/game/ringTerrainGen.js';
import { TERRAIN } from '$lib/game/constants.js';
import { riverOverlayForTile, terrainForTile } from '$lib/game/tileGen.js';

const MAGIC = Buffer.from('DEMP');
export const MAP_BLOB_VERSION = 1;
const ENABLE_MAP_GEN_TIMING =
	typeof process !== 'undefined' &&
	process.env.NODE_ENV !== 'production' &&
	process.env.MAP_GEN_TIMING === '1';

function nowMs(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Axial hex disk cell count for ring cap `cap` (center included). */
export function hexDiskCellCount(cap: number): number {
	let n = 0;
	for (let q = -cap; q <= cap; q++) {
		for (let r = -cap; r <= cap; r++) {
			if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > cap) continue;
			n++;
		}
	}
	return n;
}

/** Iterate disk in stable order (must match encode/decode/index). */
export function forEachDiskCell(cap: number, fn: (q: number, r: number, index: number) => void): void {
	let i = 0;
	for (let q = -cap; q <= cap; q++) {
		for (let r = -cap; r <= cap; r++) {
			if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > cap) continue;
			fn(q, r, i);
			i++;
		}
	}
}

export type StaticCell = {
	terrain: number;
	riverKind: number;
	riverRot: number;
};

export type MapBlobEncodeProgress = { percent: number; message: string };

/**
 * Build immutable map blob: full procedural pass once (terrain + river decoration).
 * `onProgress` receives 0–100 for the whole encode (terrain cache warm-up, cell write, pack).
 */
export async function encodeMapBlob(
	seed: number,
	ringCap: number,
	onProgress?: (p: MapBlobEncodeProgress) => void | Promise<void>
): Promise<Buffer> {
	const t0 = ENABLE_MAP_GEN_TIMING ? nowMs() : 0;
	const cellCount = hexDiskCellCount(ringCap);

	const cacheWarmStart = ENABLE_MAP_GEN_TIMING ? nowMs() : 0;
	await ensureTerrainCacheForRingCap(seed, ringCap, async (p) => {
		const pct = 5 + (p.step / p.total) * 70;
		await onProgress?.({ percent: Math.min(75, pct), message: p.message });
	});
	const cacheWarmMs = ENABLE_MAP_GEN_TIMING ? nowMs() - cacheWarmStart : 0;

	const header = Buffer.allocUnsafe(4 + 1 + 4 + 4 + 4);
	MAGIC.copy(header, 0);
	header[4] = MAP_BLOB_VERSION;
	header.writeInt32LE(ringCap, 5);
	header.writeInt32LE(seed, 9);
	header.writeUInt32LE(cellCount, 13);

	const body = Buffer.allocUnsafe(cellCount * 3);
	let off = 0;
	let cellIdx = 0;
	const stride = Math.max(1, Math.floor(cellCount / 20));
	const writeStart = ENABLE_MAP_GEN_TIMING ? nowMs() : 0;
	for (let q = -ringCap; q <= ringCap; q++) {
		for (let r = -ringCap; r <= ringCap; r++) {
			if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > ringCap) continue;
			const terrain = terrainForTile(seed, q, r, ringCap);
			const river =
				terrain === TERRAIN.RIVER
					? riverOverlayForTile(seed, q, r, ringCap)
					: { kind: 0, rotSteps: 0 };
			body[off] = terrain & 0xff;
			body[off + 1] = river.kind & 0xff;
			body[off + 2] = river.rotSteps & 0xff;
			off += 3;
			cellIdx++;
			if (cellIdx === 1 || cellIdx % stride === 0 || cellIdx === cellCount) {
				const frac = cellIdx / cellCount;
				await onProgress?.({
					percent: 76 + frac * 22,
					message: 'Writing terrain and river layers…'
				});
				await new Promise<void>((res) => setImmediate(res));
			}
		}
	}
	const writeMs = ENABLE_MAP_GEN_TIMING ? nowMs() - writeStart : 0;

	await onProgress?.({ percent: 100, message: 'Packing map blob…' });
	const packStart = ENABLE_MAP_GEN_TIMING ? nowMs() : 0;
	const out = Buffer.concat([header, body]);
	if (ENABLE_MAP_GEN_TIMING) {
		const packMs = nowMs() - packStart;
		const totalMs = nowMs() - t0;
		console.debug(
			`[map-gen] encodeMapBlob ringCap=${ringCap} cells=${cellCount} cacheWarm=${cacheWarmMs.toFixed(1)}ms write=${writeMs.toFixed(1)}ms pack=${packMs.toFixed(1)}ms total=${totalMs.toFixed(1)}ms`
		);
	}
	return out;
}

export type DecodedMapBlob = {
	ringCap: number;
	seed: number;
	/** key "q,r" -> static cell */
	byKey: Map<string, StaticCell>;
	/** index -> key for patch / debug */
	indexToKey: string[];
};

export function decodeMapBlob(buf: Buffer): DecodedMapBlob {
	if (buf.length < 17) throw new Error('mapBlob too small');
	if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('mapBlob bad magic');
	const version = buf[4];
	if (version !== MAP_BLOB_VERSION) throw new Error(`mapBlob unsupported v${version}`);
	const ringCap = buf.readInt32LE(5);
	const seed = buf.readInt32LE(9);
	const cellCount = buf.readUInt32LE(13);
	const expected = 17 + cellCount * 3;
	if (buf.length !== expected) throw new Error(`mapBlob size mismatch want ${expected} got ${buf.length}`);

	const byKey = new Map<string, StaticCell>();
	const indexToKey: string[] = [];
	let off = 17;
	let seen = 0;
	forEachDiskCell(ringCap, (q, r) => {
		const key = `${q},${r}`;
		byKey.set(key, {
			terrain: buf[off],
			riverKind: buf[off + 1],
			riverRot: buf[off + 2]
		});
		indexToKey.push(key);
		off += 3;
		seen++;
	});
	if (seen !== cellCount) throw new Error('mapBlob cell count mismatch');

	return { ringCap, seed, byKey, indexToKey };
}

export function isAxialOnDisk({ q, r }: Axial, cap: number): boolean {
	return axialRing({ q, r }) <= cap;
}

/** One-time migration: resolve terrain from existing tile rows or procedural fallback; river from recipe. */
export function encodeMapBlobWithTerrainResolver(
	seed: number,
	ringCap: number,
	terrainAt: (q: number, r: number) => number
): Buffer {
	const cellCount = hexDiskCellCount(ringCap);
	const header = Buffer.allocUnsafe(17);
	MAGIC.copy(header, 0);
	header[4] = MAP_BLOB_VERSION;
	header.writeInt32LE(ringCap, 5);
	header.writeInt32LE(seed, 9);
	header.writeUInt32LE(cellCount, 13);

	const body = Buffer.allocUnsafe(cellCount * 3);
	let off = 0;
	forEachDiskCell(ringCap, (q, r) => {
		const terrain = terrainAt(q, r);
		const river =
			terrain === TERRAIN.RIVER ? riverOverlayForTile(seed, q, r, ringCap) : { kind: 0, rotSteps: 0 };
		body[off] = terrain & 0xff;
		body[off + 1] = river.kind & 0xff;
		body[off + 2] = river.rotSteps & 0xff;
		off += 3;
	});

	return Buffer.concat([header, body]);
}
