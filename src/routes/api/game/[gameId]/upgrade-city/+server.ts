import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { GameError, upgradeCity } from '$lib/game/engine.js';

export const POST: RequestHandler = async ({ params }) => {
	const { gameId } = params;
	try {
		const state = await upgradeCity(gameId);
		return json(state);
	} catch (e) {
		if (e instanceof GameError) {
			const status = e.code === 'RATE_LIMIT' ? 429 : 400;
			return json({ error: e.message, code: e.code }, { status });
		}
		throw e;
	}
};
