import type { Axial } from './coords.js';
import { axialRing } from './coords.js';

/**
 * All axial coords in a hex disk of radius N (center + rings 1..N).
 * Condition: max(|q|,|r|,|q+r|) <= N
 */
export function* iterDiskAxial(radius: number): Generator<Axial> {
	const N = radius;
	for (let q = -N; q <= N; q++) {
		const rMin = Math.max(-N, -q - N);
		const rMax = Math.min(N, -q + N);
		for (let r = rMin; r <= rMax; r++) {
			yield { q, r };
		}
	}
}

/** Count of tiles in disk: 1 + 3N(N+1) */
export function diskTileCount(radius: number): number {
	const N = radius;
	return 1 + 3 * N * (N + 1);
}

/**
 * Deterministic order for spiral tile IDs: ascending ring, then by q, then by r.
 */
export function listDiskAxialSorted(radius: number): Axial[] {
	const tiles = [...iterDiskAxial(radius)];
	tiles.sort((a, b) => {
		const ra = axialRing(a);
		const rb = axialRing(b);
		if (ra !== rb) return ra - rb;
		if (a.q !== b.q) return a.q - b.q;
		return a.r - b.r;
	});
	return tiles;
}
