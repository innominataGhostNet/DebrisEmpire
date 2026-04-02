import type { Server as HttpServer } from 'node:http';
import { Server as IOServer } from 'socket.io';
import type { ClientGameState } from '../game/engine.js';
import type { ClientGameStateDelta } from '../game/stateDelta.js';

const ROOM_PREFIX = 'game:';
const attached = Symbol.for('debris-empire:game-socket');

type HttpWithIo = HttpServer & { [attached]?: IOServer };
type JoinPayload = { gameId: string; requestFull?: boolean };

function parseExploreActions(msg: unknown): { q: number; r: number }[] {
	if (!msg || typeof msg !== 'object' || !('actions' in msg)) return [];
	const raw = (msg as { actions: unknown }).actions;
	if (!Array.isArray(raw)) return [];
	const out: { q: number; r: number }[] = [];
	for (const row of raw) {
		if (
			row &&
			typeof row === 'object' &&
			'q' in row &&
			'r' in row &&
			typeof (row as { q: unknown }).q === 'number' &&
			typeof (row as { r: unknown }).r === 'number'
		) {
			out.push({ q: (row as { q: number }).q, r: (row as { r: number }).r });
		}
	}
	return out;
}

function asGameState(data: unknown): ClientGameState | null {
	if (!data || typeof data !== 'object' || !('id' in data) || !('tiles' in data)) {
		return null;
	}
	return data as ClientGameState;
}

async function loadGameJson(baseUrl: string, gameId: string): Promise<unknown | null> {
	const origin = baseUrl.replace(/\/$/, '');
	try {
		const res = await fetch(`${origin}/api/game/${gameId}`);
		if (!res.ok) return null;
		return await res.json();
	} catch (e) {
		console.error('[gameSocket] fetch game', e);
		return null;
	}
}

async function gameExists(baseUrl: string, gameId: string): Promise<boolean> {
	return (await loadGameJson(baseUrl, gameId)) != null;
}

/**
 * Dev-only: Socket.IO for client-driven turns only (no server timer push).
 * Initial `game:full` on join; `submitTurn` ack returns `{ updates }`.
 *
 * **Single session:** If the game room already has a socket, every occupant plus the
 * new connection receive `session:kick` and are disconnected (intentional dual-client desync policy).
 */
export function attachGameSocket(httpServer: HttpServer, baseUrl: string): void {
	const h = httpServer as HttpWithIo;
	if (h[attached]) return;

	const io = new IOServer(httpServer, {
		path: '/socket.io/',
		cors: { origin: true }
	});
	h[attached] = io;

	io.on('connection', (socket) => {
		socket.on('join', async (msg: unknown) => {
			const join =
				msg &&
				typeof msg === 'object' &&
				'gameId' in msg &&
				typeof (msg as { gameId: unknown }).gameId === 'string'
					? (msg as JoinPayload)
					: null;
			const gameId = join?.gameId ?? null;
			if (!gameId) return;
			if (!(await gameExists(baseUrl, gameId))) return;

			const roomName = `${ROOM_PREFIX}${gameId}`;
			const existing = io.sockets.adapter.rooms.get(roomName);
			if (existing && existing.size > 0) {
				for (const sid of existing) {
					const s = io.sockets.sockets.get(sid);
					s?.emit('session:kick', { reason: 'dual_client' });
					s?.disconnect(true);
				}
				socket.emit('session:kick', { reason: 'dual_client' });
				socket.disconnect(true);
				return;
			}

			await socket.join(roomName);
			(socket.data as { gameId?: string }).gameId = gameId;
			// Full snapshots can be very large for fully explored maps; only send when explicitly requested.
			if (join?.requestFull === true) {
				const raw = await loadGameJson(baseUrl, gameId);
				const full = asGameState(raw);
				if (full) socket.emit('game:full', full);
			}
		});

		socket.on('submitTurn', async (msg: unknown, ack?: (result: unknown) => void) => {
			const gameId = (socket.data as { gameId?: string }).gameId;
			const safeAck =
				typeof ack === 'function'
					? ack
					: () => {
							/* no-op */
						};

			if (!gameId) {
				safeAck({ ok: false, error: 'Join a game first' });
				return;
			}

			const actions = parseExploreActions(msg);
			const origin = baseUrl.replace(/\/$/, '');
			try {
				const res = await fetch(`${origin}/api/game/${gameId}/turn`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ actions })
				});
				const data = (await res.json().catch(() => ({}))) as {
					updates?: ClientGameStateDelta;
					error?: string;
				};
				if (!res.ok) {
					safeAck({
						ok: false,
						error: typeof data.error === 'string' ? data.error : 'Turn rejected'
					});
					return;
				}
				if (!data.updates) {
					safeAck({ ok: false, error: 'Missing updates' });
					return;
				}
				safeAck({ ok: true, updates: data.updates });
			} catch (e) {
				console.error('[gameSocket] submitTurn', e);
				safeAck({ ok: false, error: 'Submit failed' });
			}
		});
	});
}
