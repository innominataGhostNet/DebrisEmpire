import type { MapPatchEntry } from '$lib/game/colonyPersist.js';
import { GameError } from '$lib/game/clientTypes.js';
import type { MapGenProgressFn } from '$lib/game/mapGenStreamTypes.js';
import {
	appendMapPatch as runtimeAppendMapPatch,
	createNewGameInRuntime,
	invalidateRuntime,
	loadGameForClientFromRuntime,
	runtimeBuildBuilding,
	runtimeExploreAllGod,
	runtimeExploreTilesBatch,
	runtimeExploreTilesBatchInstant,
	runtimeSubmitTurn,
	runtimeUpgradeCity
} from '$lib/server/gameRuntime.js';
import { allowAction, allowActions } from '$lib/server/rateLimit.js';

export type { ClientGameState, ClientTile } from '$lib/game/clientTypes.js';
export { GameError } from '$lib/game/clientTypes.js';

export async function loadGameForClient(gameId: string) {
	return loadGameForClientFromRuntime(gameId);
}

export async function createNewGame(onProgress?: MapGenProgressFn) {
	return createNewGameInRuntime(onProgress);
}

export async function submitGameTurn(
	gameId: string,
	coords: { q: number; r: number }[]
) {
	if (coords.length === 0) {
		if (!allowAction(gameId)) {
			throw new GameError('Too many actions', 'RATE_LIMIT');
		}
	} else if (!allowActions(gameId, coords.length)) {
		throw new GameError('Too many actions', 'RATE_LIMIT');
	}
	return runtimeSubmitTurn(gameId, coords);
}

export async function exploreTilesBatch(
	gameId: string,
	coords: { q: number; r: number }[]
) {
	if (coords.length === 0) {
		throw new GameError('No survey actions', 'BAD_REQUEST');
	}
	if (!allowActions(gameId, coords.length)) {
		throw new GameError('Too many actions', 'RATE_LIMIT');
	}
	return runtimeExploreTilesBatch(gameId, coords);
}

export async function exploreTilesBatchInstant(
	gameId: string,
	coords: { q: number; r: number }[]
) {
	if (coords.length === 0) {
		throw new GameError('No survey actions', 'BAD_REQUEST');
	}
	return runtimeExploreTilesBatchInstant(gameId, coords);
}

export async function exploreAllTilesInstant(
	gameId: string,
	onProgress?: MapGenProgressFn
) {
	return runtimeExploreAllGod(gameId, onProgress);
}

export async function exploreTile(gameId: string, q: number, r: number) {
	return exploreTilesBatch(gameId, [{ q, r }]);
}

export async function upgradeCity(gameId: string) {
	if (!allowAction(gameId)) {
		throw new GameError('Too many actions', 'RATE_LIMIT');
	}
	return runtimeUpgradeCity(gameId);
}

export async function buildBuilding(
	gameId: string,
	q: number,
	r: number,
	type: 'extractor' | 'mining_drill' | 'coal_powerplant'
) {
	if (!allowAction(gameId)) {
		throw new GameError('Too many actions', 'RATE_LIMIT');
	}
	return runtimeBuildBuilding(gameId, q, r, type);
}

export async function buildExtractor(gameId: string, q: number, r: number) {
	return buildBuilding(gameId, q, r, 'extractor');
}

/** Terraform / map edit: appends to patch blob (does not mutate immutable mapBlob). */
export async function appendMapPatch(gameId: string, patch: MapPatchEntry): Promise<void> {
	await runtimeAppendMapPatch(gameId, patch);
}

export { invalidateRuntime };
