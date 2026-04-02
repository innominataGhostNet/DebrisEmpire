import type { ClientGameState } from '$lib/game/engine.js';

export type MapGenProgress = { percent: number; message: string };

/** Optional hook for streaming map generation; may return a Promise to flush I/O. */
export type MapGenProgressFn = (p: MapGenProgress) => void | Promise<void>;

export type MapGenStreamLine =
	| { type: 'progress'; percent: number; message: string }
	| { type: 'done'; state: ClientGameState }
	| { type: 'error'; message: string; code?: string };
