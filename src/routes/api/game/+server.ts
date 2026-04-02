import type { RequestHandler } from './$types';
import { createNewGame } from '$lib/game/engine.js';
import { mapGenNdjsonResponse } from '$lib/server/mapGenNdjsonResponse.js';

export const POST: RequestHandler = async () => {
	return mapGenNdjsonResponse((onProgress) => createNewGame(onProgress));
};
