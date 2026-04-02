import { createHash } from 'node:crypto';
import { encodeMapBlob } from '../src/lib/game/mapBlobCodec.js';
import { clearTerrainCache } from '../src/lib/game/ringTerrainGen.js';

function sha256(buf: Buffer): string {
	return createHash('sha256').update(buf).digest('hex');
}

async function run(): Promise<void> {
	const seed = Number(process.env.MAP_BENCH_SEED ?? 424242);
	const ringCap = Number(process.env.MAP_BENCH_RING_CAP ?? 36);

	clearTerrainCache();
	const firstStart = performance.now();
	const first = await encodeMapBlob(seed, ringCap);
	const firstMs = performance.now() - firstStart;

	clearTerrainCache();
	const secondStart = performance.now();
	const second = await encodeMapBlob(seed, ringCap);
	const secondMs = performance.now() - secondStart;

	const same = first.equals(second);
	const hash = sha256(first);

	console.log(`[parity] seed=${seed} ringCap=${ringCap} identical=${same} sha256=${hash}`);
	console.log(`[bench] coldRunMs=${firstMs.toFixed(1)} recomputeMs=${secondMs.toFixed(1)}`);

	if (!same) {
		throw new Error('Map blob parity check failed');
	}
}

await run();
