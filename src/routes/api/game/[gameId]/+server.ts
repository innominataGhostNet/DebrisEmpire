import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { loadGameForClient } from '$lib/game/engine.js';

export const GET: RequestHandler = async ({ params }) => {
	const state = await loadGameForClient(params.gameId);
	if (!state) error(404, 'Game not found');
	return json(state);
};
