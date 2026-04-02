import { TERRAIN } from '$lib/game/constants.js';

const ID_TO_KEY = new Map<number, string>(
	Object.entries(TERRAIN).map(([k, v]) => [v as number, k])
);

/** Human-readable terrain name for debug/UI (e.g. `IRON_ORE` → "Iron ore"). */
export function terrainLabel(terrainId: number): string {
	const key = ID_TO_KEY.get(terrainId);
	if (!key) return `unknown (${terrainId})`;
	return key
		.toLowerCase()
		.split('_')
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(' ');
}
