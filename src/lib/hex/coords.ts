/**
 * Flat-top axial hex layout.
 * `hexSize` = distance from hex center to each vertex (corner radius).
 * Matches https://www.redblobgames.com/grids/hex-grids/#hex-to-pixel
 */
const SQRT3 = Math.sqrt(3);

export type Axial = { q: number; r: number };

export function axialToWorld(q: number, r: number, hexSize: number): { x: number; y: number } {
	return {
		x: hexSize * SQRT3 * (q + r / 2),
		y: hexSize * 1.5 * r
	};
}

/** Fractional axial from world XY (flat-top, inverse of axialToWorld). */
export function worldToAxialFrac(x: number, y: number, hexSize: number): { q: number; r: number } {
	return {
		q: ((SQRT3 / 3) * x - (1 / 3) * y) / hexSize,
		r: ((2 / 3) * y) / hexSize
	};
}

type Cube = { q: number; r: number; s: number };

function cubeRoundFromAxial(q: number, r: number): Axial {
	const o: Cube = {
		q: Math.round(q),
		r: Math.round(r),
		s: Math.round(-q - r)
	};
	const fq = q,
		fr = r,
		fs = -q - r;
	const qDiff = Math.abs(o.q - fq);
	const rDiff = Math.abs(o.r - fr);
	const sDiff = Math.abs(o.s - fs);
	if (qDiff > rDiff && qDiff > sDiff) {
		o.q = -o.r - o.s;
	} else if (rDiff > sDiff) {
		o.r = -o.q - o.s;
	} else {
		o.s = -o.q - o.r;
	}
	return { q: o.q, r: o.r };
}

/** Nearest hex cell to a world point. */
export function worldToAxial(x: number, y: number, hexSize: number): Axial {
	const f = worldToAxialFrac(x, y, hexSize);
	return cubeRoundFromAxial(f.q, f.r);
}

export function axialKey(q: number, r: number): string {
	return `${q},${r}`;
}

export function parseAxialKey(key: string): Axial {
	const [q, r] = key.split(',').map(Number);
	return { q, r };
}

/** Hex ring distance from origin (0 = center tile only). */
export function axialRing({ q, r }: Axial): number {
	return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

const AXIAL_DIRECTIONS: Axial[] = [
	{ q: 1, r: 0 },
	{ q: 1, r: -1 },
	{ q: 0, r: -1 },
	{ q: -1, r: 0 },
	{ q: -1, r: 1 },
	{ q: 0, r: 1 }
];

export function axialNeighbors({ q, r }: Axial): Axial[] {
	return AXIAL_DIRECTIONS.map((d) => ({ q: q + d.q, r: r + d.r }));
}
