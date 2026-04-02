import type { ClientGameState } from '$lib/game/engine.js';
import type { MapGenProgressFn, MapGenStreamLine } from '$lib/game/mapGenStreamTypes.js';

/**
 * Streams NDJSON progress lines, then `{ type: 'done', state }` or `{ type: 'error', message }`.
 */
export function mapGenNdjsonResponse(
	run: (onProgress: MapGenProgressFn) => Promise<ClientGameState>
): Response {
	const enc = new TextEncoder();
	const stream = new ReadableStream({
		async start(controller) {
			/** Yield so the runtime can flush TCP / ReadableStream chunks before more CPU work. */
			const emit = async (line: MapGenStreamLine) => {
				controller.enqueue(enc.encode(`${JSON.stringify(line)}\n`));
				await new Promise<void>((r) => setTimeout(() => r(), 0));
			};
			try {
				const state = await run(async (p) => {
					await emit({ type: 'progress', percent: p.percent, message: p.message });
				});
				await emit({ type: 'done', state });
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				await emit({ type: 'error', message });
			} finally {
				controller.close();
			}
		}
	});
	return new Response(stream, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'no-store'
		}
	});
}
