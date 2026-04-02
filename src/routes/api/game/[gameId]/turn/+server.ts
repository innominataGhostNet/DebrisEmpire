import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { GameError, submitGameTurn } from '$lib/game/engine.js';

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

/** Client-driven turn: optional survey `actions`; always advances shuttle in the DB. Returns `{ updates }` delta only. */
export const POST: RequestHandler = async ({ params, request }) => {
	const { gameId } = params;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	let actions: { q: number; r: number }[] = [];
	if (
		body &&
		typeof body === 'object' &&
		'actions' in body &&
		Array.isArray((body as { actions: unknown }).actions)
	) {
		const raw = (body as { actions: unknown[] }).actions;
		if (!raw.every(isAxial)) {
			return json({ error: 'Expected actions: [{ q, r }, ...]' }, { status: 400 });
		}
		actions = raw;
	} else {
		return json({ error: 'Expected { actions: [] }' }, { status: 400 });
	}

	try {
		const updates = await submitGameTurn(gameId, actions);
		return json({ updates });
	} catch (e) {
		if (e instanceof GameError) {
			const status = e.code === 'RATE_LIMIT' ? 429 : 400;
			return json({ error: e.message, code: e.code }, { status });
		}
		throw e;
	}
};
