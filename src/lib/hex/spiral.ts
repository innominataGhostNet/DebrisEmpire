import type { Axial } from './coords.js';
import { listDiskAxialSorted } from './disk.js';

/**
 * Spiral / enumeration order for server tile IDs (stub): same order as `listDiskAxialSorted`.
 * Index 0 = center (0,0), then increasing ring with stable sort inside each ring.
 */

export function listSpiralOrder(radius: number): Axial[] {
	return listDiskAxialSorted(radius);
}

export function axialToTileIndex(axial: Axial, radius: number): number {
	const { q, r } = axial;
	const list = listSpiralOrder(radius);
	const i = list.findIndex((c) => c.q === q && c.r === r);
	return i;
}

export function tileIndexToAxial(index: number, radius: number): Axial | null {
	const list = listSpiralOrder(radius);
	if (index < 0 || index >= list.length) return null;
	return list[index]!;
}
