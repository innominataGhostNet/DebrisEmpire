import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { GameError, buildBuilding } from '$lib/game/engine.js';

export const POST: RequestHandler = async ({ params, request }) => {
	const { gameId } = params;
	let body: { q?: number; r?: number; type?: string };
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	if (typeof body.q !== 'number' || typeof body.r !== 'number') {
		return json({ error: 'Expected { q, r, type? }' }, { status: 400 });
	}
	const type = body.type ?? 'extractor';
	if (!['extractor', 'mining_drill', 'coal_powerplant'].includes(type)) {
		return json({ error: 'Expected type extractor | mining_drill | coal_powerplant' }, { status: 400 });
	}
	try {
		const state = await buildBuilding(
			gameId,
			body.q,
			body.r,
			type as 'extractor' | 'mining_drill' | 'coal_powerplant'
		);
		return json(state);
	} catch (e) {
		if (e instanceof GameError) {
			const status = e.code === 'RATE_LIMIT' ? 429 : 400;
			return json({ error: e.message, code: e.code }, { status });
		}
		throw e;
	}
};
