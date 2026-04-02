/**
 * River sprite kind + rotation from sorted axial edge pair (min,max), shared by terrain carve
 * and `riverOverlayForTile` fallback. No imports from ringTerrainGen / tileGen (avoids cycles).
 */

export const RIVER_KIND3_EDGE_PAIR_BY_ROT: readonly (readonly [number, number])[] = [
	[0, 4],
	[1, 5],
	[0, 2],
	[1, 3],
	[2, 4],
	[3, 5]
];

const RIVER_OTHER_SORTED_PAIR_TO_ROT: Record<string, 0 | 1 | 2 | 3 | 4 | 5> = (() => {
	const m: Record<string, 0 | 1 | 2 | 3 | 4 | 5> = {};
	for (let rot = 0; rot < 6; rot++) {
		const [a, b] = RIVER_KIND3_EDGE_PAIR_BY_ROT[rot]!;
		m[`${a},${b}`] = rot as 0 | 1 | 2 | 3 | 4 | 5;
	}
	return m;
})();

function riverOtherRotStepsFromSortedEdges(aa: number, bb: number): number {
	const r = RIVER_OTHER_SORTED_PAIR_TO_ROT[`${aa},${bb}`];
	if (r === undefined) return 0;
	return r;
}

function edgeSep(a: number, b: number): number {
	const d = Math.abs(a - b);
	return Math.min(d, 6 - d);
}

/**
 * `aa`,`bb` sorted axial neighbor indices of the two arms (path in + lake/sea out).
 * sep 1 → kind 1 adjacent, sep 2 → kind 3 (120°), sep 3 → kind 2 opposite.
 */
export function riverDecalFromSortedEdgePair(
	aa: number,
	bb: number
): { kind: number; rotSteps: number } {
	const s = edgeSep(aa, bb);
	if (s === 1) {
		let rot = 0;
		for (let step = 0; step < 6; step++) {
			const a = (0 + step) % 6;
			const b = (1 + step) % 6;
			const x = Math.min(a, b);
			const y = Math.max(a, b);
			if (x === aa && y === bb) {
				rot = step;
				break;
			}
		}
		rot = (rot + 2) % 6;
		return { kind: 1, rotSteps: rot };
	}
	if (s === 2) {
		return { kind: 3, rotSteps: riverOtherRotStepsFromSortedEdges(aa, bb) };
	}
	if (s === 3) {
		let rot = 0;
		for (let step = 0; step < 6; step++) {
			const a = (3 + step) % 6;
			const b = (0 + step) % 6;
			const x = Math.min(a, b);
			const y = Math.max(a, b);
			if (x === aa && y === bb) {
				rot = step;
				break;
			}
		}
		return { kind: 2, rotSteps: rot };
	}
	return { kind: 0, rotSteps: 0 };
}
