<script lang="ts">
	import { onMount } from 'svelte';
	import { axialKey, axialNeighbors, axialRing, axialToWorld, type Axial } from '$lib/hex/coords.js';
	import { listDiskAxialSorted } from '$lib/hex/disk.js';
	import {
		compileProgram,
		createUnitHexMesh,
		FRAG_SRC,
		VERT_SRC
	} from '$lib/map/webglHex.js';
	import {
		pickAxialFromEvent,
		type Camera2D,
		worldToNdcMatrix
	} from '$lib/map/camera.js';
	import { createSpriteTexture2D, createTexture2DFromImage, loadImage } from '$lib/map/loadTexture.js';
	import {
		extractorTextureUrl as defaultExtractorTextureUrl,
		primaryHabTextureUrl
	} from '$lib/textures/buildingUrls.js';
	import { RING_CAP_DEFAULT, RING_VIEW_DEFAULT, TERRAIN } from '$lib/game/constants.js';
	import { riverOverlayForTile } from '$lib/game/tileGen.js';
	import { poliigonGrass4585 } from '$lib/textures/poliigonGrassUrls.js';
	import { riverTextureUrls } from '$lib/textures/riverUrls.js';
	import { oceanTextureUrl as defaultOceanTextureUrl } from '$lib/textures/oceanUrls.js';
	import { hillOverlayTextureUrl as defaultHillOverlayTextureUrl } from '$lib/textures/hillOverlayUrl.js';
	import { stoneTextureUrl as defaultStoneTextureUrl } from '$lib/textures/stoneUrl.js';
	import { mountainOverlayTextureUrl as defaultMountainOverlayTextureUrl } from '$lib/textures/mountainOverlayUrl.js';
	import { lake0TextureUrl as defaultLake0TextureUrl } from '$lib/textures/lake0Url.js';
	import { lake1TextureUrl as defaultLake1TextureUrl } from '$lib/textures/lake1Url.js';

	const vertSrc = VERT_SRC;
	const fragSrc = FRAG_SRC;

	/**
	 * `lake-1.png` channel points toward `axialNeighbors` index 0
	 * (`RIVER_AXIAL_EDGE_LABELS[0]` in tileGen — right / +world X).
	 */
	const LAKE1_DECAL_REF_NEIGHBOR_DIR = 0;

	type Props = {
		ringCount: number;
		seed: number;
		/** Must match game `ringCap` so procedural river/terrain matches server tiles. */
		terrainRecipeRingCap?: number;
		/** Local POC: fog derived from this set. Ignored when `serverTiles` is set. */
		explored?: Set<string>;
		/** Server game: tile payload only for explored + preview; others are void. */
		serverTiles?: Record<
			string,
			{
				explored: boolean;
				terrain: number;
				building?: string | null;
				epProgress?: number;
				epRequired?: number;
				riverKind?: number;
				riverRot?: number;
			}
		>;
		hexSize?: number;
		pixelsPerWorld?: number;
		/** Absolute or Vite-resolved image URL. Empty = shader palette only. */
		textureUrl?: string;
		/** PNG overlay on tiles with `building === 'primary_hab'` (game) or POC center when explored. */
		buildingTextureUrl?: string;
		/** PNG overlay for `building === 'extractor'`. */
		extractorTextureUrl?: string;
		/** River edge pair overlay texture: adjacent edges. */
		riverTextureAdjacentUrl?: string;
		/** River edge pair overlay texture: opposite-style pair. */
		riverTextureOppositeUrl?: string;
		/** River edge pair overlay texture: left-right style pair. */
		riverTextureOtherUrl?: string;
		/** Base texture used for SEA terrain tiles. */
		oceanTextureUrl?: string;
		/** Alpha decal on HILLS tiles (grass base from `textureUrl`). */
		hillOverlayTextureUrl?: string;
		/** Tiled albedo for ROCK (mountain) tiles. */
		stoneTextureUrl?: string;
		/** Alpha decal on ROCK tiles (base from `stoneTextureUrl`). */
		mountainOverlayTextureUrl?: string;
		/** Isolated-lake decal (`lakeDecalKind` 1–2). */
		lake0TextureUrl?: string;
		/** Single-lake-neighbor decal (`lakeDecalKind` 3–4), rotated toward that neighbor. */
		lake1TextureUrl?: string;
		/** World units per UV repeat (higher = denser tiling). */
		textureScale?: number;
		/** Axial keys for tiles explored locally but not yet on the server — yellow tint. */
		pendingExploredKeys?: ReadonlySet<string> | string[];
		/** Draw debug outlines around every second ring (2,4,6...) when enabled. */
		showDebugRings?: boolean;
		onPick?: (axial: Axial | null) => void;
		onPerf?: (p: { buildMs: number; uploadMs: number; totalMs: number; instances: number }) => void;
	};
	type WorkerBuildResponse = {
		jobId: number;
		interleaved: ArrayBuffer;
		buildMs: number;
	};

	let {
		ringCount,
		seed,
		terrainRecipeRingCap = RING_CAP_DEFAULT,
		explored = new Set<string>(),
		serverTiles = undefined,
		hexSize = 1,
		pixelsPerWorld = 28,
		textureUrl = poliigonGrass4585.baseColor,
		textureScale = 0.14,
		buildingTextureUrl = primaryHabTextureUrl,
		extractorTextureUrl = defaultExtractorTextureUrl,
		riverTextureAdjacentUrl = riverTextureUrls.adjacent,
		riverTextureOppositeUrl = riverTextureUrls.opposite,
		riverTextureOtherUrl = riverTextureUrls.other,
		oceanTextureUrl = defaultOceanTextureUrl,
		hillOverlayTextureUrl = defaultHillOverlayTextureUrl,
		stoneTextureUrl = defaultStoneTextureUrl,
		mountainOverlayTextureUrl = defaultMountainOverlayTextureUrl,
		lake0TextureUrl = defaultLake0TextureUrl,
		lake1TextureUrl = defaultLake1TextureUrl,
		pendingExploredKeys = undefined,
		showDebugRings = false,
		onPick,
		onPerf
	}: Props = $props();

	let canvas: HTMLCanvasElement | undefined = $state();
	let host: HTMLDivElement | undefined = $state();

	let err = $state<string | null>(null);

	type GlCtx = {
		gl: WebGL2RenderingContext;
		program: WebGLProgram;
		vao: WebGLVertexArrayObject;
		vbo: WebGLBuffer;
		ebo: WebGLBuffer;
		instBuf: WebGLBuffer;
		terrainTex: WebGLTexture | null;
		cityTex: WebGLTexture | null;
		extractorTex: WebGLTexture | null;
		riverAdjTex: WebGLTexture | null;
		riverOppTex: WebGLTexture | null;
		riverOtherTex: WebGLTexture | null;
		oceanTex: WebGLTexture | null;
		hillOverlayTex: WebGLTexture | null;
		stoneTex: WebGLTexture | null;
		mountainOverlayTex: WebGLTexture | null;
		lake0Tex: WebGLTexture | null;
		lake1Tex: WebGLTexture | null;
		uniforms: {
			worldToNdc: WebGLUniformLocation | null;
			hexSize: WebGLUniformLocation | null;
			pickId: WebGLUniformLocation | null;
			showDebugRings: WebGLUniformLocation | null;
			hasTexture: WebGLUniformLocation | null;
			texScale: WebGLUniformLocation | null;
			tex: WebGLUniformLocation | null;
			hasCityTex: WebGLUniformLocation | null;
			city: WebGLUniformLocation | null;
			hasExtractorTex: WebGLUniformLocation | null;
			extractor: WebGLUniformLocation | null;
			hasRiverAdjTex: WebGLUniformLocation | null;
			hasRiverOppTex: WebGLUniformLocation | null;
			hasRiverOtherTex: WebGLUniformLocation | null;
			riverAdj: WebGLUniformLocation | null;
			riverOpp: WebGLUniformLocation | null;
			riverOther: WebGLUniformLocation | null;
			hasOceanTex: WebGLUniformLocation | null;
			ocean: WebGLUniformLocation | null;
			hasHillOverlayTex: WebGLUniformLocation | null;
			hillOverlay: WebGLUniformLocation | null;
			hasStoneTex: WebGLUniformLocation | null;
			stone: WebGLUniformLocation | null;
			hasMountainOverlayTex: WebGLUniformLocation | null;
			mountainOverlay: WebGLUniformLocation | null;
			hasLake0Tex: WebGLUniformLocation | null;
			lake0: WebGLUniformLocation | null;
			hasLake1Tex: WebGLUniformLocation | null;
			lake1: WebGLUniformLocation | null;
		};
	};

	/** WebGL handles are not reactive; keep out of `$state` so prop updates never disturb the context. */
	let ctx: GlCtx | null = null;

	let panX = $state(0);
	let panY = $state(0);
	let zoom = $state(1);

	let pickId = $state(-1);
	let pickedAxial = $state<Axial | null>(null);

	const drag = { active: false, px: 0, py: 0, panStartX: 0, panStartY: 0 };

	let raf = 0;
	let indexCount = 0;
	let instanceCount = 0;
	let keyToInstance: Record<string, number> = {};
	let cssW = 1;
	let cssH = 1;
	let tilesCacheRadius = -1;
	let tilesCache: Axial[] = [];
	let keyMapCacheRadius = -1;
	let keyMapCache: Record<string, number> = {};
	let uploadJobId = 0;
	const INSTANCE_BUILD_CHUNK = 4000;
	let lastUploadServerTiles: Props['serverTiles'] = undefined;
	let lastUploadExplored: Props['explored'] = undefined;
	let lastUploadPending: Props['pendingExploredKeys'] = undefined;
	let lastUploadRing = -1;
	let lastUploadSeed = Number.NaN;
	let lastUploadShowDebug = false;
	let instanceWorker: Worker | null = null;
	const workerResolvers = new Map<
		number,
		(v: { interleaved: Float32Array; buildMs: number }) => void
	>();

	function tilesForRadius(radius: number): Axial[] {
		if (tilesCacheRadius !== radius) {
			tilesCache = listDiskAxialSorted(radius);
			tilesCacheRadius = radius;
		}
		return tilesCache;
	}

	function keyMapForRadius(radius: number): Record<string, number> {
		if (keyMapCacheRadius !== radius) {
			const tiles = tilesForRadius(radius);
			const next: Record<string, number> = {};
			for (let i = 0; i < tiles.length; i++) {
				const { q, r } = tiles[i]!;
				next[axialKey(q, r)] = i;
			}
			keyMapCache = next;
			keyMapCacheRadius = radius;
		}
		return keyMapCache;
	}

	function terrainAt(q: number, r: number, s: number): number {
		let h = s ^ (Math.imul(q, 374761393) | 0) ^ (Math.imul(r, 668265263) | 0);
		h = Math.imul(h ^ (h >>> 13), 1274126177);
		return Math.abs(h | 0) % 8;
	}

	function inDisk(a: Axial, n: number): boolean {
		return axialRing(a) <= n;
	}

	/** Land neighbors that use the grass albedo (not rock / not water). */
	function isLandGrassNeighborVote(terrainId: number): boolean {
		if (terrainId === TERRAIN.ROCK) return false;
		if (
			terrainId === TERRAIN.SEA ||
			terrainId === TERRAIN.RIVER ||
			terrainId === TERRAIN.LAKE ||
			terrainId === TERRAIN.DEEP_SEA
		) {
			return false;
		}
		return true;
	}

	function safeRingRadius(): number {
		const rN = Number(ringCount);
		return !Number.isFinite(rN) || rN < 0 ? RING_VIEW_DEFAULT : Math.min(127, Math.floor(rN));
	}

	function buildPreview(radius: number): Record<string, true> {
		const p: Record<string, true> = {};
		for (const key of explored) {
			const parts = key.split(',');
			const q = Number(parts[0]);
			const r = Number(parts[1]);
			const o: Axial = { q, r };
			for (const n of axialNeighbors(o)) {
				const nk = axialKey(n.q, n.r);
				if (inDisk(n, radius) && !explored.has(nk)) p[nk] = true;
			}
		}
		return p;
	}

	function riverOverlayFor(
		q: number,
		r: number
	): { kind: number; rotSteps: number } {
		if (!serverTiles) return { kind: 0, rotSteps: 0 };
		const row = serverTiles[axialKey(q, r)];
		if (!row || row.terrain !== TERRAIN.RIVER) return { kind: 0, rotSteps: 0 };
		const k = row.riverKind ?? 0;
		const rts = row.riverRot ?? 0;
		if (k > 0) return { kind: k, rotSteps: rts };
		/* Tile payloads from optimistic explore sometimes omit riverKind; match server/shader. */
		return riverOverlayForTile(seed, q, r, terrainRecipeRingCap);
	}

	async function scheduleUploadInstances(
		gl: WebGL2RenderingContext,
		instBuf: WebGLBuffer
	): Promise<void> {
		const t0 = performance.now();
		const jobId = ++uploadJobId;
		const rSafe = safeRingRadius();
		const usingServerTiles = serverTiles != null;
		const exploredStable = usingServerTiles || lastUploadExplored === explored;
		if (
			lastUploadServerTiles === serverTiles &&
			exploredStable &&
			lastUploadPending === pendingExploredKeys &&
			lastUploadRing === rSafe &&
			lastUploadSeed === seed &&
			lastUploadShowDebug === showDebugRings
		) {
			return;
		}
		lastUploadServerTiles = serverTiles;
		// `explored` is only relevant in local-preview mode (when `serverTiles` is absent).
		lastUploadExplored = usingServerTiles ? lastUploadExplored : explored;
		lastUploadPending = pendingExploredKeys;
		lastUploadRing = rSafe;
		lastUploadSeed = seed;
		lastUploadShowDebug = showDebugRings;
		const tiles = tilesForRadius(rSafe);
		const preview = serverTiles ? null : buildPreview(rSafe);
		const pendingSet =
			pendingExploredKeys instanceof Set
				? pendingExploredKeys
				: Array.isArray(pendingExploredKeys)
					? new Set(pendingExploredKeys)
					: null;

		const nextInstanceCount = tiles.length;
		const terrain = new Float32Array(nextInstanceCount);
		const fog = new Float32Array(nextInstanceCount);
		const exploreProg = new Float32Array(nextInstanceCount);
		const pendingExplore = new Float32Array(nextInstanceCount);
		const building = new Float32Array(nextInstanceCount);
		const riverKind = new Float32Array(nextInstanceCount);
		const riverRot = new Float32Array(nextInstanceCount);
		const lakeDecalKind = new Float32Array(nextInstanceCount);
		const lakeDecalRot = new Float32Array(nextInstanceCount);
		exploreProg.fill(-1);

		for (let i = 0; i < tiles.length; i++) {
			if (jobId !== uploadJobId) return;
			if (i > 0 && i % INSTANCE_BUILD_CHUNK === 0) {
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
				if (jobId !== uploadJobId) return;
			}
			const { q, r } = tiles[i]!;
			const k = axialKey(q, r);
			let t: number;
			let fogVal: number;
			let exploreProgVal = -1;
			let pendingExploreVal = 0;
			if (serverTiles) {
				const row = serverTiles[k];
				if (!row) {
					fogVal = 0;
					t = 0;
				} else if (row.explored) {
					fogVal = 2;
					t = row.terrain;
				} else {
					fogVal = 1;
					t = row.terrain;
					const req = row.epRequired ?? 0;
					const progress = row.epProgress ?? 0;
					if (req > 0) {
						const ratio = progress / req;
						exploreProgVal = Number.isFinite(ratio)
							? Math.min(1, Math.max(0, ratio))
							: 0;
					}
				}
				if (pendingSet?.has(k)) pendingExploreVal = 1;
			} else {
				t = terrainAt(q, r, seed);
				fogVal = 0;
				if (explored.has(k)) fogVal = 2;
				else if (preview && k in preview) fogVal = 1;
			}
			let buildingVal = 0;
			if (serverTiles) {
				const row = serverTiles[k];
				if (row?.building === 'primary_hab') buildingVal = 1;
				else if (row?.building === 'extractor') buildingVal = 2;
				else if (row?.building === 'mining_drill') buildingVal = 2;
				else if (row?.building === 'coal_powerplant') buildingVal = 1;
			} else if (k === '0,0' && explored.has(k)) {
				buildingVal = 1;
			}
			const river = riverOverlayFor(q, r);
			terrain[i] = t;
			fog[i] = fogVal;
			exploreProg[i] = exploreProgVal;
			pendingExplore[i] = pendingExploreVal;
			building[i] = buildingVal;
			riverKind[i] = river.kind;
			riverRot[i] = river.rotSteps;
		}

		if (serverTiles) {
			for (let i = 0; i < nextInstanceCount; i++) {
				if (terrain[i] !== TERRAIN.LAKE) continue;
				const { q, r } = tiles[i]!;
				let lakeN = 0;
				let riverN = 0;
				let rockN = 0;
				let grassN = 0;
				for (const n of axialNeighbors({ q, r })) {
					const nk = axialKey(n.q, n.r);
					const row = serverTiles[nk];
					if (!row) continue;
					const nt = row.terrain;
					if (nt === TERRAIN.LAKE) lakeN++;
					else if (nt === TERRAIN.RIVER) riverN++;
					else if (nt === TERRAIN.ROCK) rockN++;
					else if (isLandGrassNeighborVote(nt)) grassN++;
				}
				if (riverN !== 0) continue;
				const stone = rockN > grassN;
				if (lakeN === 0) {
					lakeDecalKind[i] = stone ? 2 : 1;
					lakeDecalRot[i] = 0;
				} else if (lakeN === 1) {
					let lakeDir = -1;
					for (let di = 0; di < 6; di++) {
						const n = axialNeighbors({ q, r })[di]!;
						const row = serverTiles[axialKey(n.q, n.r)];
						if (row?.terrain === TERRAIN.LAKE) {
							lakeDir = di;
							break;
						}
					}
					if (lakeDir >= 0) {
						lakeDecalKind[i] = stone ? 4 : 3;
						lakeDecalRot[i] = (lakeDir - LAKE1_DECAL_REF_NEIGHBOR_DIR + 6) % 6;
					}
				}
			}
		}

		if (jobId !== uploadJobId) return;
		instanceCount = nextInstanceCount;
		keyToInstance = keyMapForRadius(rSafe);
		const prepareMs = performance.now() - t0;
		let workerBuildMs = prepareMs;
		let interleaved: Float32Array = new Float32Array(nextInstanceCount * 13);
		if (instanceWorker) {
			const workerResult = await new Promise<{
				interleaved: Float32Array;
				buildMs: number;
			}>((resolve) => {
				workerResolvers.set(jobId, resolve);
				instanceWorker!.postMessage(
					{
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
					},
					[
						terrain.buffer,
						fog.buffer,
						exploreProg.buffer,
						pendingExplore.buffer,
						building.buffer,
						riverKind.buffer,
						riverRot.buffer,
						lakeDecalKind.buffer,
						lakeDecalRot.buffer
					]
				);
			});
			if (jobId !== uploadJobId) return;
			interleaved = workerResult.interleaved;
			workerBuildMs = workerResult.buildMs;
		} else {
			const n = tiles.length;
			const tBuild = performance.now();
			for (let i = 0; i < n; i++) {
				const { q, r } = tiles[i]!;
				const { x, y } = axialToWorld(q, r, hexSize);
				const debugRing =
					showDebugRings && axialRing({ q, r }) > 0 && axialRing({ q, r }) % 2 === 0
						? 1
						: 0;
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
			workerBuildMs = performance.now() - tBuild;
		}

		gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
		const uploadStart = performance.now();
		gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.DYNAMIC_DRAW);
		const uploadMs = performance.now() - uploadStart;
		onPerf?.({
			buildMs: workerBuildMs,
			uploadMs,
			totalMs: prepareMs + workerBuildMs + uploadMs,
			instances: nextInstanceCount
		});
	}

	function camera(): Camera2D {
		return {
			panX,
			panY,
			zoom,
			pixelsPerWorld,
			cssWidth: cssW,
			cssHeight: cssH
		};
	}

	function resizeCanvas(): void {
		if (!canvas || !host) return;
		const dpr = Math.min(window.devicePixelRatio ?? 1, 2);
		cssW = host.clientWidth;
		cssH = host.clientHeight;
		const w = Math.max(1, Math.floor(cssW * dpr));
		const h = Math.max(1, Math.floor(cssH * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
	}

	function drawFrame(): void {
		const c = ctx;
		if (!c || !canvas) return;

		resizeCanvas();
		const cam = camera();
		const mat = worldToNdcMatrix(cam);
		c.gl.viewport(0, 0, canvas.width, canvas.height);
		c.gl.clearColor(0.06, 0.06, 0.08, 1);
		c.gl.clear(c.gl.COLOR_BUFFER_BIT);

		c.gl.useProgram(c.program);
		const u = c.uniforms;
		c.gl.uniformMatrix3fv(u.worldToNdc, false, mat);
		c.gl.uniform1f(u.hexSize, hexSize);
		c.gl.uniform1i(u.pickId, pickId);
		c.gl.uniform1i(u.showDebugRings, showDebugRings ? 1 : 0);
		const hasTex = c.terrainTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasTexture, hasTex);
		c.gl.uniform1f(u.texScale, textureScale);
		if (c.terrainTex) {
			c.gl.activeTexture(c.gl.TEXTURE0);
			c.gl.bindTexture(c.gl.TEXTURE_2D, c.terrainTex);
		} else {
			c.gl.activeTexture(c.gl.TEXTURE0);
			c.gl.bindTexture(c.gl.TEXTURE_2D, null);
		}
		const hasCity = c.cityTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasCityTex, hasCity);
		if (c.cityTex) {
			c.gl.activeTexture(c.gl.TEXTURE1);
			c.gl.bindTexture(c.gl.TEXTURE_2D, c.cityTex);
		} else {
			c.gl.activeTexture(c.gl.TEXTURE1);
			c.gl.bindTexture(c.gl.TEXTURE_2D, null);
		}
		const hasExtractorTex = c.extractorTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasExtractorTex, hasExtractorTex);
		if (c.extractorTex) {
			c.gl.activeTexture(c.gl.TEXTURE2);
			c.gl.bindTexture(c.gl.TEXTURE_2D, c.extractorTex);
		} else {
			c.gl.activeTexture(c.gl.TEXTURE2);
			c.gl.bindTexture(c.gl.TEXTURE_2D, null);
		}
		const hasRiverAdj = c.riverAdjTex !== null ? 1 : 0;
		const hasRiverOpp = c.riverOppTex !== null ? 1 : 0;
		const hasRiverOther = c.riverOtherTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasRiverAdjTex, hasRiverAdj);
		c.gl.uniform1i(u.hasRiverOppTex, hasRiverOpp);
		c.gl.uniform1i(u.hasRiverOtherTex, hasRiverOther);
		c.gl.activeTexture(c.gl.TEXTURE3);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.riverAdjTex);
		c.gl.activeTexture(c.gl.TEXTURE4);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.riverOppTex);
		c.gl.activeTexture(c.gl.TEXTURE5);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.riverOtherTex);
		const hasOcean = c.oceanTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasOceanTex, hasOcean);
		c.gl.activeTexture(c.gl.TEXTURE6);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.oceanTex);
		const hasHillOverlay = c.hillOverlayTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasHillOverlayTex, hasHillOverlay);
		c.gl.activeTexture(c.gl.TEXTURE7);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.hillOverlayTex);
		const hasStone = c.stoneTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasStoneTex, hasStone);
		c.gl.activeTexture(c.gl.TEXTURE8);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.stoneTex);
		const hasMountainOverlay = c.mountainOverlayTex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasMountainOverlayTex, hasMountainOverlay);
		c.gl.activeTexture(c.gl.TEXTURE9);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.mountainOverlayTex);
		const hasLake0 = c.lake0Tex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasLake0Tex, hasLake0);
		c.gl.activeTexture(c.gl.TEXTURE10);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.lake0Tex);
		const hasLake1 = c.lake1Tex !== null ? 1 : 0;
		c.gl.uniform1i(u.hasLake1Tex, hasLake1);
		c.gl.activeTexture(c.gl.TEXTURE11);
		c.gl.bindTexture(c.gl.TEXTURE_2D, c.lake1Tex);
		c.gl.activeTexture(c.gl.TEXTURE0);

		c.gl.bindVertexArray(c.vao);
		c.gl.drawElementsInstanced(
			c.gl.TRIANGLES,
			indexCount,
			c.gl.UNSIGNED_SHORT,
			0,
			instanceCount
		);
		c.gl.bindVertexArray(null);
	}

	function loop(): void {
		drawFrame();
		raf = requestAnimationFrame(loop);
	}

	function tryPick(ev: PointerEvent): void {
		if (!canvas) return;
		const a = pickAxialFromEvent(ev, canvas, camera(), hexSize);
		if (!a || !inDisk(a, safeRingRadius())) {
			pickId = -1;
			pickedAxial = null;
			onPick?.(null);
			return;
		}
		const idx = keyToInstance[axialKey(a.q, a.r)];
		if (idx === undefined) {
			pickId = -1;
			pickedAxial = null;
			onPick?.(null);
			return;
		}
		pickId = idx;
		pickedAxial = a;
		onPick?.(a);
	}

	function onPointerDown(ev: PointerEvent): void {
		if (!canvas) return;
		ev.preventDefault();
		drag.active = true;
		drag.px = ev.clientX;
		drag.py = ev.clientY;
		drag.panStartX = panX;
		drag.panStartY = panY;
		canvas.setPointerCapture(ev.pointerId);
	}

	function onPointerMove(ev: PointerEvent): void {
		if (!drag.active) return;
		const dx = ev.clientX - drag.px;
		const dy = ev.clientY - drag.py;
		const P = zoom * pixelsPerWorld;
		panX = drag.panStartX - dx / P;
		panY = drag.panStartY + dy / P;
	}

	function onPointerUp(ev: PointerEvent): void {
		if (!canvas) return;
		ev.preventDefault();
		const moved =
			Math.abs(ev.clientX - drag.px) + Math.abs(ev.clientY - drag.py) > 6;
		drag.active = false;
		try {
			canvas.releasePointerCapture(ev.pointerId);
		} catch {
			/* ignore */
		}
		if (!moved) tryPick(ev);
	}

	function onWheel(ev: WheelEvent): void {
		ev.preventDefault();
		const z = Math.exp(-ev.deltaY * 0.001);
		const next = zoom * z;
		zoom = Math.min(8, Math.max(0.025, next));
		console.log('[HexMap zoom]', zoom);
	}

	$effect(() => {
		void ringCount;
		void seed;
		void explored;
		void serverTiles;
		void pendingExploredKeys;
		const c = ctx;
		if (!c) return;
		void scheduleUploadInstances(c.gl, c.instBuf);
	});

	let resizeObs: ResizeObserver | null = null;

	onMount(() => {
		if (!canvas || !host) return;
		let loadCancelled = false;
		instanceWorker = new Worker(new URL('./instanceBuilder.worker.ts', import.meta.url), {
			type: 'module'
		});
		instanceWorker.onmessage = (ev: MessageEvent<WorkerBuildResponse>) => {
			const msg = ev.data;
			const resolve = workerResolvers.get(msg.jobId);
			if (!resolve) return;
			workerResolvers.delete(msg.jobId);
			resolve({
				interleaved: new Float32Array(msg.interleaved as ArrayBuffer),
				buildMs: msg.buildMs
			});
		};

		const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
		if (!gl) {
			err = 'WebGL2 is not available.';
			return;
		}

		let program: WebGLProgram;
		try {
			program = compileProgram(gl, vertSrc, fragSrc);
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
			return;
		}

		const mesh = createUnitHexMesh();
		const vbo = gl.createBuffer()!;
		const ebo = gl.createBuffer()!;
		const instBuf = gl.createBuffer()!;
		const vao = gl.createVertexArray()!;

		gl.bindVertexArray(vao);

		gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
		gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
		const locLocal = gl.getAttribLocation(program, 'a_local');
		gl.enableVertexAttribArray(locLocal);
		gl.vertexAttribPointer(locLocal, 2, gl.FLOAT, false, 0, 0);
		gl.vertexAttribDivisor(locLocal, 0);

		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
		indexCount = mesh.indices.length;

		const stride = 13 * 4;
		gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
		const locCenter = gl.getAttribLocation(program, 'a_center');
		const locTerrain = gl.getAttribLocation(program, 'a_terrain');
		const locFog = gl.getAttribLocation(program, 'a_fog');
		const locInst = gl.getAttribLocation(program, 'a_instanceId');
		const locBuilding = gl.getAttribLocation(program, 'a_building');
		const locExplore = gl.getAttribLocation(program, 'a_exploreProg');
		const locPending = gl.getAttribLocation(program, 'a_pendingExplore');
		const locRiverKind = gl.getAttribLocation(program, 'a_riverKind');
		const locRiverRot = gl.getAttribLocation(program, 'a_riverRot');
		const locDebugRing = gl.getAttribLocation(program, 'a_debugRing');
		const locLakeDecalKind = gl.getAttribLocation(program, 'a_lakeDecalKind');
		const locLakeDecalRot = gl.getAttribLocation(program, 'a_lakeDecalRot');
		const uniforms = {
			worldToNdc: gl.getUniformLocation(program, 'u_worldToNdc'),
			hexSize: gl.getUniformLocation(program, 'u_hexSize'),
			pickId: gl.getUniformLocation(program, 'u_pickId'),
			showDebugRings: gl.getUniformLocation(program, 'u_showDebugRings'),
			hasTexture: gl.getUniformLocation(program, 'u_hasTexture'),
			texScale: gl.getUniformLocation(program, 'u_texScale'),
			tex: gl.getUniformLocation(program, 'u_tex'),
			hasCityTex: gl.getUniformLocation(program, 'u_hasCityTex'),
			city: gl.getUniformLocation(program, 'u_city'),
			hasExtractorTex: gl.getUniformLocation(program, 'u_hasExtractorTex'),
			extractor: gl.getUniformLocation(program, 'u_extractor'),
			hasRiverAdjTex: gl.getUniformLocation(program, 'u_hasRiverAdjTex'),
			hasRiverOppTex: gl.getUniformLocation(program, 'u_hasRiverOppTex'),
			hasRiverOtherTex: gl.getUniformLocation(program, 'u_hasRiverOtherTex'),
			riverAdj: gl.getUniformLocation(program, 'u_riverAdj'),
			riverOpp: gl.getUniformLocation(program, 'u_riverOpp'),
			riverOther: gl.getUniformLocation(program, 'u_riverOther'),
			hasOceanTex: gl.getUniformLocation(program, 'u_hasOceanTex'),
			ocean: gl.getUniformLocation(program, 'u_ocean'),
			hasHillOverlayTex: gl.getUniformLocation(program, 'u_hasHillOverlayTex'),
			hillOverlay: gl.getUniformLocation(program, 'u_hillOverlay'),
			hasStoneTex: gl.getUniformLocation(program, 'u_hasStoneTex'),
			stone: gl.getUniformLocation(program, 'u_stone'),
			hasMountainOverlayTex: gl.getUniformLocation(program, 'u_hasMountainOverlayTex'),
			mountainOverlay: gl.getUniformLocation(program, 'u_mountainOverlay'),
			hasLake0Tex: gl.getUniformLocation(program, 'u_hasLake0Tex'),
			lake0: gl.getUniformLocation(program, 'u_lake0'),
			hasLake1Tex: gl.getUniformLocation(program, 'u_hasLake1Tex'),
			lake1: gl.getUniformLocation(program, 'u_lake1')
		};

		gl.enableVertexAttribArray(locCenter);
		gl.vertexAttribPointer(locCenter, 2, gl.FLOAT, false, stride, 0);
		gl.vertexAttribDivisor(locCenter, 1);

		gl.enableVertexAttribArray(locTerrain);
		gl.vertexAttribPointer(locTerrain, 1, gl.FLOAT, false, stride, 8);
		gl.vertexAttribDivisor(locTerrain, 1);

		gl.enableVertexAttribArray(locFog);
		gl.vertexAttribPointer(locFog, 1, gl.FLOAT, false, stride, 12);
		gl.vertexAttribDivisor(locFog, 1);

		gl.enableVertexAttribArray(locInst);
		gl.vertexAttribPointer(locInst, 1, gl.FLOAT, false, stride, 16);
		gl.vertexAttribDivisor(locInst, 1);

		gl.enableVertexAttribArray(locBuilding);
		gl.vertexAttribPointer(locBuilding, 1, gl.FLOAT, false, stride, 20);
		gl.vertexAttribDivisor(locBuilding, 1);

		gl.enableVertexAttribArray(locExplore);
		gl.vertexAttribPointer(locExplore, 1, gl.FLOAT, false, stride, 24);
		gl.vertexAttribDivisor(locExplore, 1);

		gl.enableVertexAttribArray(locPending);
		gl.vertexAttribPointer(locPending, 1, gl.FLOAT, false, stride, 28);
		gl.vertexAttribDivisor(locPending, 1);
		gl.enableVertexAttribArray(locRiverKind);
		gl.vertexAttribPointer(locRiverKind, 1, gl.FLOAT, false, stride, 32);
		gl.vertexAttribDivisor(locRiverKind, 1);
		gl.enableVertexAttribArray(locRiverRot);
		gl.vertexAttribPointer(locRiverRot, 1, gl.FLOAT, false, stride, 36);
		gl.vertexAttribDivisor(locRiverRot, 1);
		gl.enableVertexAttribArray(locDebugRing);
		gl.vertexAttribPointer(locDebugRing, 1, gl.FLOAT, false, stride, 40);
		gl.vertexAttribDivisor(locDebugRing, 1);
		gl.enableVertexAttribArray(locLakeDecalKind);
		gl.vertexAttribPointer(locLakeDecalKind, 1, gl.FLOAT, false, stride, 44);
		gl.vertexAttribDivisor(locLakeDecalKind, 1);
		gl.enableVertexAttribArray(locLakeDecalRot);
		gl.vertexAttribPointer(locLakeDecalRot, 1, gl.FLOAT, false, stride, 48);
		gl.vertexAttribDivisor(locLakeDecalRot, 1);

		gl.bindVertexArray(null);

		ctx = {
			gl,
			program,
			vao,
			vbo,
			ebo,
			instBuf,
			terrainTex: null,
			cityTex: null,
			extractorTex: null,
			riverAdjTex: null,
			riverOppTex: null,
			riverOtherTex: null,
			oceanTex: null,
			hillOverlayTex: null,
			stoneTex: null,
			mountainOverlayTex: null,
			lake0Tex: null,
			lake1Tex: null,
			uniforms
		};
		gl.useProgram(program);
		gl.uniform1i(uniforms.tex, 0);
		gl.uniform1i(uniforms.city, 1);
		gl.uniform1i(uniforms.extractor, 2);
		gl.uniform1i(uniforms.riverAdj, 3);
		gl.uniform1i(uniforms.riverOpp, 4);
		gl.uniform1i(uniforms.riverOther, 5);
		gl.uniform1i(uniforms.ocean, 6);
		gl.uniform1i(uniforms.hillOverlay, 7);
		gl.uniform1i(uniforms.stone, 8);
		gl.uniform1i(uniforms.mountainOverlay, 9);
		gl.uniform1i(uniforms.lake0, 10);
		gl.uniform1i(uniforms.lake1, 11);
		void scheduleUploadInstances(gl, instBuf);

		if (textureUrl) {
			void loadImage(textureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.terrainTex) c.gl.deleteTexture(c.terrainTex);
						c.terrainTex = createTexture2DFromImage(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] texture upload failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] texture load failed', e);
				});
		}

		if (buildingTextureUrl) {
			void loadImage(buildingTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.cityTex) c.gl.deleteTexture(c.cityTex);
						c.cityTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] building texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] building load failed', e);
				});
		}

		if (extractorTextureUrl) {
			void loadImage(extractorTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.extractorTex) c.gl.deleteTexture(c.extractorTex);
						c.extractorTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] extractor texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] extractor load failed', e);
				});
		}

		if (riverTextureAdjacentUrl) {
			void loadImage(riverTextureAdjacentUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.riverAdjTex) c.gl.deleteTexture(c.riverAdjTex);
						c.riverAdjTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] river adjacent texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] river adjacent load failed', e);
				});
		}

		if (riverTextureOppositeUrl) {
			void loadImage(riverTextureOppositeUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.riverOppTex) c.gl.deleteTexture(c.riverOppTex);
						c.riverOppTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] river opposite texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] river opposite load failed', e);
				});
		}

		if (riverTextureOtherUrl) {
			void loadImage(riverTextureOtherUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.riverOtherTex) c.gl.deleteTexture(c.riverOtherTex);
						c.riverOtherTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] river other texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] river other load failed', e);
				});
		}
		if (oceanTextureUrl) {
			void loadImage(oceanTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.oceanTex) c.gl.deleteTexture(c.oceanTex);
						c.oceanTex = createTexture2DFromImage(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] ocean texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] ocean load failed', e);
				});
		}

		if (hillOverlayTextureUrl) {
			void loadImage(hillOverlayTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.hillOverlayTex) c.gl.deleteTexture(c.hillOverlayTex);
						c.hillOverlayTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] hill overlay texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] hill overlay load failed', e);
				});
		}

		if (stoneTextureUrl) {
			void loadImage(stoneTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.stoneTex) c.gl.deleteTexture(c.stoneTex);
						c.stoneTex = createTexture2DFromImage(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] stone texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] stone load failed', e);
				});
		}

		if (mountainOverlayTextureUrl) {
			void loadImage(mountainOverlayTextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.mountainOverlayTex) c.gl.deleteTexture(c.mountainOverlayTex);
						c.mountainOverlayTex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] mountain overlay texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] mountain overlay load failed', e);
				});
		}

		if (lake0TextureUrl) {
			void loadImage(lake0TextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.lake0Tex) c.gl.deleteTexture(c.lake0Tex);
						c.lake0Tex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] lake-0 texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] lake-0 load failed', e);
				});
		}

		if (lake1TextureUrl) {
			void loadImage(lake1TextureUrl)
				.then((img) => {
					if (loadCancelled) return;
					const c = ctx;
					if (!c?.gl) return;
					try {
						if (c.lake1Tex) c.gl.deleteTexture(c.lake1Tex);
						c.lake1Tex = createSpriteTexture2D(c.gl, img);
					} catch (e) {
						console.warn('[HexMapCanvas] lake-1 texture failed', e);
					}
				})
				.catch((e) => {
					console.warn('[HexMapCanvas] lake-1 load failed', e);
				});
		}

		resizeObs = new ResizeObserver(() => resizeCanvas());
		resizeObs.observe(host);
		resizeCanvas();

		raf = requestAnimationFrame(loop);

		return () => {
			uploadJobId++;
			workerResolvers.clear();
			instanceWorker?.terminate();
			instanceWorker = null;
			loadCancelled = true;
			cancelAnimationFrame(raf);
			resizeObs?.disconnect();
			const c = ctx;
			ctx = null;
			if (!c) return;
			if (c.terrainTex) c.gl.deleteTexture(c.terrainTex);
			if (c.cityTex) c.gl.deleteTexture(c.cityTex);
			if (c.extractorTex) c.gl.deleteTexture(c.extractorTex);
			if (c.riverAdjTex) c.gl.deleteTexture(c.riverAdjTex);
			if (c.riverOppTex) c.gl.deleteTexture(c.riverOppTex);
			if (c.riverOtherTex) c.gl.deleteTexture(c.riverOtherTex);
			if (c.oceanTex) c.gl.deleteTexture(c.oceanTex);
			if (c.hillOverlayTex) c.gl.deleteTexture(c.hillOverlayTex);
			if (c.stoneTex) c.gl.deleteTexture(c.stoneTex);
			if (c.mountainOverlayTex) c.gl.deleteTexture(c.mountainOverlayTex);
			if (c.lake0Tex) c.gl.deleteTexture(c.lake0Tex);
			if (c.lake1Tex) c.gl.deleteTexture(c.lake1Tex);
			c.gl.deleteProgram(c.program);
			c.gl.deleteVertexArray(c.vao);
			c.gl.deleteBuffer(c.vbo);
			c.gl.deleteBuffer(c.ebo);
			c.gl.deleteBuffer(c.instBuf);
		};
	});

	/** Reset view to center on origin. */
	export function recenter(): void {
		panX = 0;
		panY = 0;
	}

	export function getPicked(): Axial | null {
		return pickedAxial;
	}
</script>

<div bind:this={host} class="hex-host h-full min-h-[420px] w-full rounded-lg bg-zinc-900">
	{#if err}
		<p class="p-4 text-sm text-red-300">{err}</p>
	{:else}
		<canvas
			bind:this={canvas}
			class="block h-full w-full cursor-grab touch-none active:cursor-grabbing"
			onpointerdown={onPointerDown}
			onpointermove={onPointerMove}
			onpointerup={onPointerUp}
			onpointercancel={onPointerUp}
			onwheel={onWheel}
		></canvas>
	{/if}
</div>
