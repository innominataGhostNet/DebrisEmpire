import type { ClientGameState } from '$lib/game/engine.js';
import type { MapGenStreamLine } from '$lib/game/mapGenStreamTypes.js';

export type MapGenProgressHandler = (p: { percent: number; message: string }) => void;

function splitCompleteLines(buffer: string): { lines: string[]; rest: string } {
	const lastNl = buffer.lastIndexOf('\n');
	if (lastNl === -1) return { lines: [], rest: buffer };
	const complete = buffer.slice(0, lastNl);
	const rest = buffer.slice(lastNl + 1);
	const lines = complete.split('\n').filter((s) => s.length > 0);
	return { lines, rest };
}

/**
 * Reads NDJSON from POST /api/game or god explore: `progress` lines then final `done` with state.
 */
export async function consumeMapGenNdjsonStream(
	res: Response,
	onProgress?: MapGenProgressHandler
): Promise<ClientGameState> {
	const ct = res.headers.get('content-type') ?? '';

	if (ct.includes('application/json')) {
		const body = (await res.json()) as { error?: string } & Partial<ClientGameState>;
		if (!res.ok) {
			throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
		}
		return body as ClientGameState;
	}

	if (!res.ok) {
		const t = await res.text();
		try {
			const j = JSON.parse(t) as { error?: string };
			if (typeof j.error === 'string') throw new Error(j.error);
		} catch (e) {
			if (e instanceof Error && e.message !== 'Unexpected end of JSON input') throw e;
		}
		throw new Error(t.slice(0, 200) || `HTTP ${res.status}`);
	}

	if (!res.body) {
		throw new Error('Empty response body');
	}

	const reader = res.body.getReader();
	const dec = new TextDecoder();
	let buf = '';
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (value) {
				buf += dec.decode(value, { stream: true });
			}
			for (;;) {
				const { lines, rest } = splitCompleteLines(buf);
				buf = rest;
				if (lines.length === 0) break;
				for (const line of lines) {
					const msg = JSON.parse(line) as MapGenStreamLine;
					if (msg.type === 'progress') {
						onProgress?.({ percent: msg.percent, message: msg.message });
					} else if (msg.type === 'error') {
						throw new Error(msg.message);
					} else if (msg.type === 'done') {
						return msg.state;
					}
				}
			}
			if (done) break;
		}
	} finally {
		reader.releaseLock();
	}

	if (buf.trim().length > 0) {
		const msg = JSON.parse(buf) as MapGenStreamLine;
		if (msg.type === 'done') return msg.state;
		if (msg.type === 'error') throw new Error(msg.message);
	}
	throw new Error('Stream ended without game state');
}
