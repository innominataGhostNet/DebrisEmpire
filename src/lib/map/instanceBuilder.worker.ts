import { axialRing, axialToWorld, type Axial } from '$lib/hex/coords.js';

type BuildRequest = {
	jobId: number;
	tiles: Axial[];
	hexSize: number;
	showDebugRings: boolean;
	terrain: Float32Array;
	fog: Float32Array;
	exploreProg: Float32Array;
	pendingExplore: Float32Array;
	building: Float32Array;
	riverKind: Float32Array;
	riverRot: Float32Array;
	lakeDecalKind: Float32Array;
	lakeDecalRot: Float32Array;
};

type BuildResponse = {
	jobId: number;
	interleaved: ArrayBuffer;
	buildMs: number;
};

self.onmessage = (ev: MessageEvent<BuildRequest>) => {
	const t0 = performance.now();
	const {
		jobId,
		tiles,
		hexSize,
		showDebugRings,
		terrain,
		fog,
		exploreProg,
		pendingExplore,
		building,
		riverKind,
		riverRot,
		lakeDecalKind,
		lakeDecalRot
	} = ev.data;
	const n = tiles.length;
	const interleaved = new Float32Array(n * 13);
	for (let i = 0; i < n; i++) {
		const { q, r } = tiles[i]!;
		const { x, y } = axialToWorld(q, r, hexSize);
		const debugRing = showDebugRings && axialRing({ q, r }) > 0 && axialRing({ q, r }) % 2 === 0 ? 1 : 0;
		const o = i * 13;
		interleaved[o] = x;
		interleaved[o + 1] = y;
		interleaved[o + 2] = terrain[i] ?? 0;
		interleaved[o + 3] = fog[i] ?? 0;
		interleaved[o + 4] = i;
		interleaved[o + 5] = building[i] ?? 0;
		interleaved[o + 6] = exploreProg[i] ?? -1;
		interleaved[o + 7] = pendingExplore[i] ?? 0;
		interleaved[o + 8] = riverKind[i] ?? 0;
		interleaved[o + 9] = riverRot[i] ?? 0;
		interleaved[o + 10] = debugRing;
		interleaved[o + 11] = lakeDecalKind[i] ?? 0;
		interleaved[o + 12] = lakeDecalRot[i] ?? 0;
	}
	const msg: BuildResponse = {
		jobId,
		interleaved: interleaved.buffer,
		buildMs: performance.now() - t0
	};
	self.postMessage(msg);
};
