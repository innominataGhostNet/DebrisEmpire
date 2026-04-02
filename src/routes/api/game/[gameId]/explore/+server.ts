import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { GameError, exploreAllTilesInstant, exploreTilesBatch } from '$lib/game/engine.js';
import { mapGenNdjsonResponse } from '$lib/server/mapGenNdjsonResponse.js';

function isAxial(v: unknown): v is { q: number; r: number } {
	return (
		typeof v === 'object' &&
		v !== null &&
		'q' in v &&
		'r' in v &&
		typeof (v as { q: unknown }).q === 'number' &&
		typeof (v as { r: unknown }).r === 'number'
	);
}

export const POST: RequestHandler = async ({ params, request }) => {
	const { gameId } = params;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const godMode =
		typeof body === 'object' &&
		body !== null &&
		'godMode' in body &&
		(body as { godMode: unknown }).godMode === true;

	let actions: { q: number; r: number }[] = [];
	if (!godMode) {
		if (
			typeof body === 'object' &&
			body !== null &&
			'actions' in body &&
			Array.isArray((body as { actions: unknown }).actions)
		) {
			const raw = (body as { actions: unknown[] }).actions;
			if (!raw.every(isAxial)) {
				return json({ error: 'Expected actions: [{ q, r }, ...]' }, { status: 400 });
			}
			actions = raw;
		} else if (
			typeof body === 'object' &&
			body !== null &&
			typeof (body as { q: unknown }).q === 'number' &&
			typeof (body as { r: unknown }).r === 'number'
		) {
			actions = [{ q: (body as { q: number }).q, r: (body as { r: number }).r }];
		} else {
			return json({ error: 'Expected { q, r } or { actions: [{ q, r }, ...] }' }, { status: 400 });
		}
	}

	try {
		if (godMode) {
			return mapGenNdjsonResponse((onProgress) => exploreAllTilesInstant(gameId, onProgress));
		}
		const state = await exploreTilesBatch(gameId, actions);
		return json(state);
	} catch (e) {
		if (e instanceof GameError) {
			const status = e.code === 'RATE_LIMIT' ? 429 : 400;
			return json({ error: e.message, code: e.code }, { status });
		}
		throw e;
	}
};
