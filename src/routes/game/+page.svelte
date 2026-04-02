<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { io, type Socket } from 'socket.io-client';
	import HexMapCanvas from '$lib/map/HexMapCanvas.svelte';
	import {
		cityCreditsPerTick,
		cityUpgradeCost,
		generatorCreditsPerTick
	} from '$lib/game/cityEconomy.js';
	import {
		CREDITS_PER_EXPLORED_TILE_PER_TICK,
		COAL_POWERPLANT_BUILD_COAL_COST,
		COAL_POWERPLANT_COST,
		EXTRACTOR_COST,
		MINING_DRILL_COST,
		RING_CAP_DEFAULT,
		RING_VIEW_DEFAULT,
		TERRAIN,
		TICK_INTERVAL_SEC
	} from '$lib/game/constants.js';
	import { consumeMapGenNdjsonStream } from '$lib/client/mapGenStream.js';
	import { applyExploreTap, replayExploreQueue } from '$lib/game/clientExplore.js';
	import type { ClientGameState } from '$lib/game/engine.js';
	import { applyClientGameStateDelta, type ClientGameStateDelta } from '$lib/game/stateDelta.js';
	import { axialKey, type Axial } from '$lib/hex/coords.js';
	import { terrainLabel } from '$lib/game/terrainLabels.js';
	import { terrainNoiseSample } from '$lib/game/ringTerrainGen.js';
	import {
		RIVER_KIND3_EDGE_PAIR_BY_ROT,
		riverNeighborDebugForTile,
		riverOverlayForTile,
		riverOverlayTextureLabel,
		terrainForTile
	} from '$lib/game/tileGen.js';

	const LS_KEY = 'xenotycoon_game_id';
	const SNAP_KEY = 'xenotycoon_game_snap';
const SNAP_MAX_TILES = 10_000;
const SNAP_MAX_RAW_BYTES = 2_000_000;
const SNAP_DISABLE_RING_CAP = 58; // 1 + 3*r*(r+1) > 10k from r=58
let snapshotsDisabledForSession = false;

	/** Survey taps not yet confirmed by the server (sent on shuttle tick). */
	const unsentExploreQueue: Axial[] = [];
	let turnSubmitInFlight = $state(false);
	/** Wall clock when the current shuttle countdown hits 0; advances on schedule even while a turn is in flight. */
	let nextShuttleAtWallMs = $state(0);
	/** `nextShuttleAtWallMs` value we already opened a turn submit for (≤1s before that boundary). */
	let turnLeadSentForPeriodEnd = $state<number | null>(null);
	let nowMs = $state(Date.now());

	const TICK_INTERVAL_MS = TICK_INTERVAL_SEC * 1000;
	/** Fire turn this many ms before `nextShuttleAtWallMs` so the request overlaps the last second of the countdown. */
	const TURN_SUBMIT_LEAD_MS = 1000;
const EMPTY_PENDING_KEYS = new Set<string>();

	/** Normalizes numeric fields without assuming `raw` is a full `ClientGameState` (e.g. session copy). */
	function normalizeGameStateShape(raw: ClientGameState): ClientGameState {
		const level =
			typeof raw.cityLevel === 'number' && Number.isFinite(raw.cityLevel) && raw.cityLevel >= 1
				? Math.floor(raw.cityLevel)
				: 1;
		const cityTick =
			typeof raw.cityCreditsPerTick === 'number' && Number.isFinite(raw.cityCreditsPerTick)
				? raw.cityCreditsPerTick
				: cityCreditsPerTick(level);
		let genTick =
			typeof raw.generatorCreditsPerTick === 'number' &&
			Number.isFinite(raw.generatorCreditsPerTick)
				? Math.floor(raw.generatorCreditsPerTick)
				: NaN;
		if (!Number.isFinite(genTick) && raw.tiles) {
			const nEx = Object.values(raw.tiles).filter((t) => t?.building === 'extractor').length;
			genTick = generatorCreditsPerTick(nEx);
		} else if (!Number.isFinite(genTick)) {
			genTick = 0;
		}
		let exploredTick =
			typeof raw.exploredCreditsPerTick === 'number' && Number.isFinite(raw.exploredCreditsPerTick)
				? Math.floor(raw.exploredCreditsPerTick)
				: NaN;
		if (!Number.isFinite(exploredTick) && raw.tiles) {
			const nExplored = Object.values(raw.tiles).filter((t) => t?.explored).length;
			exploredTick = nExplored * CREDITS_PER_EXPLORED_TILE_PER_TICK;
		} else if (!Number.isFinite(exploredTick)) {
			exploredTick = 0;
		}
		let totalTick =
			typeof raw.creditsPerTick === 'number' && Number.isFinite(raw.creditsPerTick)
				? Math.floor(raw.creditsPerTick)
				: NaN;
		if (!Number.isFinite(totalTick)) totalTick = cityTick + genTick + exploredTick;
		const coal =
			typeof raw.coal === 'number' && Number.isFinite(raw.coal) ? Math.floor(raw.coal) : 0;
		const powerCapacityKw =
			typeof raw.powerCapacityKw === 'number' && Number.isFinite(raw.powerCapacityKw)
				? Math.floor(raw.powerCapacityKw)
				: 0;
		const powerDemandKw =
			typeof raw.powerDemandKw === 'number' && Number.isFinite(raw.powerDemandKw)
				? Math.floor(raw.powerDemandKw)
				: 0;
		const hasPower =
			typeof raw.hasPower === 'boolean' ? raw.hasPower : powerDemandKw <= powerCapacityKw;
		const ringCap =
			typeof raw.ringCap === 'number' && Number.isFinite(raw.ringCap)
				? Math.floor(raw.ringCap)
				: RING_CAP_DEFAULT;
		return {
			...raw,
			cityLevel: level,
			cityCreditsPerTick: cityTick,
			generatorCreditsPerTick: genTick,
			exploredCreditsPerTick: exploredTick,
			creditsPerTick: totalTick,
			coal,
			powerCapacityKw,
			powerDemandKw,
			hasPower,
			ringCap
		};
	}

	function normalizeGameState(raw: ClientGameState): ClientGameState {
		return normalizeGameStateShape(raw);
	}

	function bumpMapGenProgress(p: { percent: number; message: string }): void {
		mapGenOpen = true;
		mapGenPeak = Math.max(mapGenPeak, Math.min(100, p.percent));
		mapGenPercent = mapGenPeak;
		mapGenMessage = p.message;
	}

	function resetMapGenUi(): void {
		mapGenOpen = false;
		mapGenPercent = 0;
		mapGenMessage = '';
		mapGenPeak = 0;
	}

	function initialSessionSnap(): ClientGameState | null {
		if (typeof window === 'undefined') return null;
		return readStoredSnap();
	}

	function readStoredSnap(): ClientGameState | null {
		if (typeof window === 'undefined') return null;
		try {
			const id = localStorage.getItem(LS_KEY);
			const raw = sessionStorage.getItem(SNAP_KEY);
			if (!id || !raw) return null;
		if (raw.length > SNAP_MAX_RAW_BYTES) {
			sessionStorage.removeItem(SNAP_KEY);
			return null;
		}
			const s = JSON.parse(raw) as ClientGameState;
			if (s.id !== id) return null;
		// Avoid expensive key-count scans for large-ring maps.
		if ((s.ringCap ?? 0) >= SNAP_DISABLE_RING_CAP) {
			snapshotsDisabledForSession = true;
			sessionStorage.removeItem(SNAP_KEY);
			return null;
		}
		if (Object.keys(s.tiles ?? {}).length > SNAP_MAX_TILES) {
			snapshotsDisabledForSession = true;
			sessionStorage.removeItem(SNAP_KEY);
			return null;
		}
			return normalizeGameStateShape(s);
		} catch {
			return null;
		}
	}

	function writeStoredSnap(s: ClientGameState): void {
		try {
		if (snapshotsDisabledForSession) return;
		if ((s.ringCap ?? 0) >= SNAP_DISABLE_RING_CAP) {
			snapshotsDisabledForSession = true;
			sessionStorage.removeItem(SNAP_KEY);
			return;
		}
		// Large full-map states can be hundreds of MB as JSON and may freeze/OOM the tab.
		if (Object.keys(s.tiles ?? {}).length > SNAP_MAX_TILES) {
			snapshotsDisabledForSession = true;
			sessionStorage.removeItem(SNAP_KEY);
			return;
		}
			sessionStorage.setItem(SNAP_KEY, JSON.stringify(s));
		} catch {
			/* ignore quota / private mode */
		}
	}

	let gameState: ClientGameState | null = $state(null);
	/** Survives brief nulls on `gameState` (remounts / glitches) so the map never unmounts mid-session. */
	let lastSnapshot: ClientGameState | null = $state(initialSessionSnap());
	/** Last server-authoritative snapshot (map keys = server preview + explored only). */
	let serverView: ClientGameState | null = $state(initialSessionSnap());
	let loadError: string | null = $state(null);
	let mapGenOpen = $state(false);
	let mapGenPercent = $state(0);
	let mapGenMessage = $state('');
	let mapGenPeak = $state(0);
	let busy = $state(false);
	let godMode = $state(false);
	let godModeWasOn = false;
	let picked: Axial | null = $state(null);
	let mapRef: { recenter: () => void } | undefined = $state();
	let noiseMapCanvas: HTMLCanvasElement | undefined = $state();
	let canvasTiles: ClientGameState['tiles'] | undefined = $state(undefined);
	let perfTurnAckMs = $state(0);
	let perfTurnApplyMs = $state(0);
	let perfCanvasBuildMs = $state(0);
	let perfCanvasUploadMs = $state(0);
	let perfCanvasInstances = $state(0);
	let perfFrameMs = $state(0);
	let lastNoiseSeed = Number.NaN;
	let lastNoiseRings = -1;

	function smoothPerf(prev: number, next: number): number {
		return prev <= 0 ? next : prev * 0.75 + next * 0.25;
	}

	function onCanvasPerf(p: {
		buildMs: number;
		uploadMs: number;
		totalMs: number;
		instances: number;
	}): void {
		perfCanvasBuildMs = smoothPerf(perfCanvasBuildMs, p.buildMs);
		perfCanvasUploadMs = smoothPerf(perfCanvasUploadMs, p.uploadMs);
		perfCanvasInstances = p.instances;
	}

	const panelState = $derived(gameState ?? lastSnapshot);
	const liveGameId = $derived(panelState?.id ?? null);

	const mapForCanvas = $derived(panelState?.tiles);
	$effect(() => {
		if (canvasTiles !== mapForCanvas) {
			canvasTiles = mapForCanvas;
		}
	});

	const pendingExploredOverlayKeys = $derived.by(() => {
		if (unsentExploreQueue.length === 0) return EMPTY_PENDING_KEYS;
		const sv = serverView;
		const gv = gameState ?? lastSnapshot;
		if (!sv?.tiles || !gv?.tiles) return EMPTY_PENDING_KEYS;
		const keys = new Set<string>();
		for (const a of unsentExploreQueue) {
			const k = axialKey(a.q, a.r);
			const s = sv.tiles[k];
			const g = gv.tiles[k];
			if (s && g && g.explored && !s.explored) keys.add(k);
		}
		return keys.size > 0 ? keys : EMPTY_PENDING_KEYS;
	});
	const shuttleSeconds = $derived.by(() => {
		if (nextShuttleAtWallMs <= 0) return 0;
		return Math.max(0, Math.ceil((nextShuttleAtWallMs - nowMs) / 1000));
	});
	const shuttleProgress = $derived.by(() => {
		if (nextShuttleAtWallMs <= 0) return 0;
		const remaining = Math.max(0, Math.min(1, (nextShuttleAtWallMs - nowMs) / TICK_INTERVAL_MS));
		return 1 - remaining;
	});

	function ringView(): number {
		const g = panelState;
		if (!g) return RING_VIEW_DEFAULT;
		const cap = g.ringCap;
		const c = typeof cap === 'number' && Number.isFinite(cap) ? cap : RING_CAP_DEFAULT;
		return Math.min(Math.max(0, c), RING_VIEW_DEFAULT);
	}

	function drawNoiseMinimap(seed: number, rings: number): void {
		const canvas = noiseMapCanvas;
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const w = canvas.width;
		const h = canvas.height;
		const img = ctx.createImageData(w, h);
		const span = Math.max(1, rings) * 2;
		const samples = new Float32Array(w * h);
		let min = Infinity;
		let max = -Infinity;
		let si = 0;
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const q = ((x + 0.5) / w - 0.5) * span;
				const r = ((y + 0.5) / h - 0.5) * span;
				const n = terrainNoiseSample(seed, q, r);
				samples[si++] = n;
				if (n < min) min = n;
				if (n > max) max = n;
			}
		}
		const range = Math.max(1e-6, max - min);
		let p = 0;
		si = 0;
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const n = samples[si++]!;
				const t = (n - min) / range;
				const sea = t < 0.5;
				const rr = sea ? Math.floor(28 + t * 50) : Math.floor(45 + t * 30);
				const gg = sea ? Math.floor(90 + t * 80) : Math.floor(95 + t * 90);
				const bb = sea ? Math.floor(155 + t * 90) : Math.floor(35 + t * 45);
				img.data[p++] = rr;
				img.data[p++] = gg;
				img.data[p++] = bb;
				img.data[p++] = 255;
			}
		}
		ctx.putImageData(img, 0, 0);
	}

	$effect(() => {
		const g = panelState;
		if (!g || !noiseMapCanvas) return;
		const rings = ringView();
		if (lastNoiseSeed === g.seed && lastNoiseRings === rings) return;
		lastNoiseSeed = g.seed;
		lastNoiseRings = rings;
		drawNoiseMinimap(g.seed, rings);
	});

	$effect(() => {
		const enabled = godMode;
		const live = gameState ?? lastSnapshot;
		if (enabled && !godModeWasOn && live?.id) {
			void godExploreAt();
		}
		godModeWasOn = enabled;
	});

	$effect(() => {
		if (gameState) {
			lastSnapshot = gameState;
			writeStoredSnap(gameState);
		}
	});

	function armClientTurnCycle(): void {
		nextShuttleAtWallMs = Date.now() + TICK_INTERVAL_MS;
		turnLeadSentForPeriodEnd = null;
	}

	let gameSocket: Socket | null = null;

	async function waitTurnIdle(): Promise<void> {
		while (turnSubmitInFlight) {
			await new Promise<void>((r) => setTimeout(r, 40));
		}
	}

	/** Sends one turn (`actions` may be empty). Socket ack / HTTP return `{ updates }` only. */
	async function commitTurn(
		gameId: string,
		actions: Axial[]
	): Promise<{ ok: true; updates: ClientGameStateDelta } | { ok: false }> {
		const sock = gameSocket;
		if (sock?.connected) {
			try {
				const response = await sock.timeout(20_000).emitWithAck('submitTurn', { actions });
				const r = response as {
					ok?: boolean;
					updates?: ClientGameStateDelta;
					error?: string;
				};
				if (r?.ok && r.updates) {
					return { ok: true, updates: r.updates };
				}
				loadError = typeof r?.error === 'string' ? r.error : 'Turn rejected';
				return { ok: false };
			} catch {
				loadError = 'Socket turn failed — using HTTP';
			}
		}

		const res = await fetch(`/api/game/${gameId}/turn`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ actions })
		});
		let data: unknown;
		try {
			data = await res.json();
		} catch {
			loadError = 'Invalid server response';
			return { ok: false };
		}
		if (!res.ok) {
			const errBody = data as { error?: unknown };
			loadError = typeof errBody?.error === 'string' ? errBody.error : 'Turn failed';
			return { ok: false };
		}
		const updates = (data as { updates?: ClientGameStateDelta }).updates;
		if (!updates) {
			loadError = 'Missing updates from server';
			return { ok: false };
		}
		loadError = null;
		return { ok: true, updates };
	}

	function applyTurnUpdates(updates: ClientGameStateDelta): void {
		if (!serverView) return;
		const t0 = performance.now();
		const nextSv = applyClientGameStateDelta(serverView, updates);
		serverView = nextSv;
		gameState =
			unsentExploreQueue.length > 0 ? replayExploreQueue(nextSv, unsentExploreQueue) : nextSv;
		perfTurnApplyMs = smoothPerf(perfTurnApplyMs, performance.now() - t0);
	}

	async function flushUnsentExploresForServer(): Promise<boolean> {
		await waitTurnIdle();
		if (unsentExploreQueue.length === 0) return true;
		const live = gameState ?? lastSnapshot;
		if (!live?.id) return false;
		const batch = unsentExploreQueue.splice(0, unsentExploreQueue.length);
		turnSubmitInFlight = true;
		try {
			const result = await commitTurn(live.id, batch);
			if (!result.ok) {
				await pullGame(live.id);
				return false;
			}
			if (!serverView) {
				await pullGame(live.id);
				return false;
			}
			applyTurnUpdates(result.updates);
			return loadError == null;
		} finally {
			turnSubmitInFlight = false;
		}
	}

	let pullGameInFlight = false;

	async function pullGame(id: string): Promise<boolean> {
		if (pullGameInFlight) return false;
		pullGameInFlight = true;
		try {
			const res = await fetch(`/api/game/${id}`);
			if (!res.ok) return false;
			const raw = (await res.json()) as ClientGameState;
			const normalized = normalizeGameState(raw);
			unsentExploreQueue.length = 0;
			serverView = normalized;
			gameState = normalized;
			armClientTurnCycle();
			return true;
		} catch {
			return false;
		} finally {
			pullGameInFlight = false;
		}
	}

	$effect(() => {
		const id = liveGameId;
		if (!id || typeof window === 'undefined') return;
		const gameId = id;

		const sock = io({
			path: '/socket.io/',
			autoConnect: true,
			reconnection: true,
			reconnectionDelay: 2000
		});
		gameSocket = sock;

		function onGameFull(payload: ClientGameState) {
			const base = normalizeGameState(payload);
			serverView = base;
			gameState = replayExploreQueue(base, unsentExploreQueue);
			armClientTurnCycle();
		}

		sock.on('game:full', onGameFull);

		function onSessionKick() {
			loadError =
				'Session ended: another client joined this colony (single-session policy). Refresh to reconnect.';
			sock.disconnect();
		}
		sock.on('session:kick', onSessionKick);

		sock.on('connect', () => {
			sock.emit('join', { gameId: gameId, requestFull: false });
		});

		return () => {
			gameSocket = null;
			sock.off('game:full', onGameFull);
			sock.off('session:kick', onSessionKick);
			sock.disconnect();
		};
	});

	$effect(() => {
		if (typeof window === 'undefined') return;
		const iv = setInterval(() => {
			nowMs = Date.now();
		}, 250);
		return () => clearInterval(iv);
	});

	$effect(() => {
		if (typeof window === 'undefined') return;
		let raf = 0;
		let last = performance.now();
		let accMs = 0;
		let accFrames = 0;
		let lastCommit = last;
		const loop = (t: number) => {
			const dt = t - last;
			last = t;
			accMs += dt;
			accFrames++;
			// Commit at 4Hz to avoid forcing full-page reactive updates every frame.
			if (t - lastCommit >= 250 && accFrames > 0) {
				perfFrameMs = smoothPerf(perfFrameMs, accMs / accFrames);
				accMs = 0;
				accFrames = 0;
				lastCommit = t;
			}
			raf = requestAnimationFrame(loop);
		};
		raf = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(raf);
	});

	$effect(() => {
		const id = liveGameId;
		if (!id || typeof window === 'undefined') return;
		const iv = setInterval(() => {
			if (nextShuttleAtWallMs <= 0) return;
			const now = Date.now();
			const msLeft = nextShuttleAtWallMs - now;

			if (
				msLeft <= TURN_SUBMIT_LEAD_MS &&
				turnLeadSentForPeriodEnd !== nextShuttleAtWallMs &&
				!turnSubmitInFlight
			) {
				turnLeadSentForPeriodEnd = nextShuttleAtWallMs;
				void runTurnCycle();
			}

			if (now >= nextShuttleAtWallMs) {
				while (now >= nextShuttleAtWallMs) {
					nextShuttleAtWallMs += TICK_INTERVAL_MS;
				}
				turnLeadSentForPeriodEnd = null;
			}
		}, 200);
		return () => clearInterval(iv);
	});

	$effect(() => {
		const g = panelState;
		if (!g?.id || typeof window === 'undefined') return;
		if (nextShuttleAtWallMs <= 0) {
			armClientTurnCycle();
		}
	});

	onMount(() => {
		let cancelled = false;
		void (async () => {
			try {
				let id = localStorage.getItem(LS_KEY);
				if (id) {
					const ok = await pullGame(id);
					if (!ok) id = null;
				}
				if (!id) {
					mapGenOpen = true;
					mapGenPeak = 0;
					mapGenPercent = 0;
					mapGenMessage = 'Starting new colony…';
					const res = await fetch('/api/game', { method: 'POST' });
					const data = normalizeGameState(await consumeMapGenNdjsonStream(res, bumpMapGenProgress));
					if (cancelled) {
						resetMapGenUi();
						return;
					}
					resetMapGenUi();
					serverView = data;
					gameState = data;
					unsentExploreQueue.length = 0;
					armClientTurnCycle();
					localStorage.setItem(LS_KEY, data.id);
				}
			} catch (e) {
				resetMapGenUi();
				loadError = e instanceof Error ? e.message : String(e);
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	/** Client cadence: drain queued survey actions (may be empty), send turn, apply `updates`. Timer advances on its own. */
	async function runTurnCycle(): Promise<void> {
		if (turnSubmitInFlight) return;
		const live = gameState ?? lastSnapshot;
		if (!live?.id) {
			turnLeadSentForPeriodEnd = null;
			return;
		}

		const batch = unsentExploreQueue.splice(0, unsentExploreQueue.length);
		const gameId = live.id;
		turnSubmitInFlight = true;
		try {
			const ackStart = performance.now();
			const result = await commitTurn(gameId, batch);
			perfTurnAckMs = smoothPerf(perfTurnAckMs, performance.now() - ackStart);
			if (!result.ok) {
				unsentExploreQueue.length = 0;
				await pullGame(gameId);
				return;
			}
			if (!serverView) {
				await pullGame(gameId);
				return;
			}
			loadError = null;
			applyTurnUpdates(result.updates);
		} finally {
			turnSubmitInFlight = false;
		}
	}

	async function godExploreAt(): Promise<void> {
		const live = gameState ?? lastSnapshot;
		if (!live?.id || busy || turnSubmitInFlight) return;
		if (!(await flushUnsentExploresForServer())) return;
		busy = true;
		mapGenOpen = true;
		mapGenPeak = 0;
		mapGenPercent = 0;
		mapGenMessage = 'Preparing full map reveal…';
		try {
			const res = await fetch(`/api/game/${live.id}/explore`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ godMode: true })
			});
			const next = normalizeGameState(await consumeMapGenNdjsonStream(res, bumpMapGenProgress));
			loadError = null;
			serverView = next;
			gameState = next;
			armClientTurnCycle();
		} catch (e) {
			loadError = e instanceof Error ? e.message : String(e);
		} finally {
			resetMapGenUi();
			busy = false;
		}
	}

	function onPick(a: Axial | null): void {
		picked = a;
		if (!a) return;
		const live = gameState ?? lastSnapshot;
		if (!live) return;
		const k = axialKey(a.q, a.r);
		const t = live.tiles[k];
		if (!t || t.explored) return;
		if (godMode) {
			void godExploreAt();
			return;
		}

		const next = applyExploreTap(live, a.q, a.r);
		if (!next) {
			loadError = 'Not enough credits to survey';
			return;
		}
		loadError = null;
		gameState = next;
		unsentExploreQueue.push({ q: a.q, r: a.r });
	}

	async function upgradeCityAction(): Promise<void> {
		const live = gameState ?? lastSnapshot;
		if (!live || busy || turnSubmitInFlight) return;
		if (!(await flushUnsentExploresForServer())) return;
		busy = true;
		try {
			const res = await fetch(`/api/game/${live.id}/upgrade-city`, { method: 'POST' });
			const data = await res.json();
			if (!res.ok) {
				loadError = data.error ?? 'Upgrade failed';
				return;
			}
			loadError = null;
			const next = normalizeGameState(data as ClientGameState);
			serverView = next;
			gameState = next;
			armClientTurnCycle();
		} finally {
			busy = false;
		}
	}

	async function buildAtPicked(
		type: 'extractor' | 'mining_drill' | 'coal_powerplant'
	): Promise<void> {
		const live = gameState ?? lastSnapshot;
		if (!live || !picked || busy || turnSubmitInFlight) return;
		if (!(await flushUnsentExploresForServer())) return;
		busy = true;
		try {
			const res = await fetch(`/api/game/${live.id}/build`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ q: picked.q, r: picked.r, type })
			});
			const data = await res.json();
			if (!res.ok) {
				loadError = data.error ?? 'Build failed';
				return;
			}
			loadError = null;
			const built = normalizeGameState(data as ClientGameState);
			serverView = built;
			gameState = built;
			armClientTurnCycle();
		} finally {
			busy = false;
		}
	}

	async function newColony(): Promise<void> {
		busy = true;
		loadError = null;
		mapGenOpen = true;
		mapGenPeak = 0;
		mapGenPercent = 0;
		mapGenMessage = 'Starting new colony…';
		try {
			const res = await fetch('/api/game', { method: 'POST' });
			const data = normalizeGameState(await consumeMapGenNdjsonStream(res, bumpMapGenProgress));
			try {
				sessionStorage.removeItem(SNAP_KEY);
			} catch {
				/* ignore */
			}
			localStorage.setItem(LS_KEY, data.id);
			serverView = data;
			gameState = data;
			unsentExploreQueue.length = 0;
			armClientTurnCycle();
			picked = null;
		} catch (e) {
			loadError = e instanceof Error ? e.message : String(e);
		} finally {
			resetMapGenUi();
			busy = false;
		}
	}

	const pickedKey = $derived.by(() => {
		const p = picked;
		return p ? axialKey(p.q, p.r) : null;
	});
	const pickedTile = $derived.by(() => {
		const k = pickedKey;
		const g = panelState;
		return k && g ? (g.tiles[k] ?? null) : null;
	});
	const pickedServerTile = $derived.by(() => {
		const k = pickedKey;
		const sv = serverView;
		return k && sv ? (sv.tiles[k] ?? null) : null;
	});
	const canBuildEx = $derived.by(() => {
		const pt = pickedServerTile;
		const g = panelState;
		return (
			!!pt &&
			pt.explored &&
			pt.building === null &&
			!!g &&
			g.credits >= EXTRACTOR_COST &&
			!busy &&
			!turnSubmitInFlight
		);
	});
	const canBuildDrill = $derived.by(() => {
		const pt = pickedServerTile;
		const g = panelState;
		const isOre =
			pt?.terrain === TERRAIN.COAL ||
			pt?.terrain === TERRAIN.IRON_ORE ||
			pt?.terrain === TERRAIN.COPPER_ORE ||
			pt?.terrain === TERRAIN.GOLD_ORE ||
			pt?.terrain === TERRAIN.ALUMINIUM_ORE;
		return (
			!!pt &&
			!!isOre &&
			pt.explored &&
			pt.building === null &&
			!!g &&
			g.credits >= MINING_DRILL_COST &&
			!busy &&
			!turnSubmitInFlight
		);
	});
	const canBuildPowerplant = $derived.by(() => {
		const pt = pickedServerTile;
		const g = panelState;
		return (
			!!pt &&
			pt.explored &&
			pt.building === null &&
			!!g &&
			g.credits >= COAL_POWERPLANT_COST &&
			g.coal >= COAL_POWERPLANT_BUILD_COAL_COST &&
			!busy &&
			!turnSubmitInFlight
		);
	});
	const cityUpgradeNextCost = $derived.by(() => {
		const g = panelState;
		return g ? cityUpgradeCost(g.cityLevel) : 0;
	});
	const pickedPendingExplored = $derived.by(() => {
		const k = pickedKey;
		return k ? pendingExploredOverlayKeys.has(k) : false;
	});
	const showBuildActions = $derived.by(() => {
		const pt = pickedServerTile;
		return !!pt && pt.explored && pt.building === null && !turnSubmitInFlight;
	});
	const showUpgradeCityAction = $derived.by(() => {
		const pt = pickedTile;
		return !!pt && pt.building === 'primary_hab';
	});
	const canUpgradeCity = $derived.by(() => {
		const g = panelState;
		const pt = pickedTile;
		return (
			showUpgradeCityAction &&
			!!g &&
			g.credits >= cityUpgradeNextCost &&
			!busy &&
			!turnSubmitInFlight
		);
	});

	/** Authoritative river sprite (same as `tilesToRecord` / shader); use for debug when textures look wrong. */
	const pickedRiverOverlay = $derived.by(() => {
		const p = picked;
		const g = panelState;
		if (p == null || g == null) return null;
		return riverOverlayForTile(g.seed, p.q, p.r, g.ringCap);
	});

	/** Procedural neighbors (dir 0..5 + edge + terrain) — same recipe as overlay. */
	const pickedRiverNeighborDebug = $derived.by(() => {
		const p = picked;
		const g = panelState;
		if (p == null || g == null) return null;
		return riverNeighborDebugForTile(g.seed, p.q, p.r, g.ringCap);
	});

	/** Same terrain the server used when materializing tiles (full `ringCap` disk). */
	const pickedProceduralTerrain = $derived.by(() => {
		const p = picked;
		const g = panelState;
		if (p == null || g == null) return null;
		return terrainForTile(g.seed, p.q, p.r, g.ringCap);
	});
</script>

<div class="flex min-h-dvh flex-col bg-zinc-950 text-zinc-100">
	<header
		class="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 md:px-6"
	>
		<div>
			<h1 class="font-semibold tracking-tight">Xenotycoon · MVP</h1>
			<p class="text-xs text-zinc-500">
				Client every {TICK_INTERVAL_SEC}s: send actions (may be empty) → server returns updates only
				→ apply locally → repeat. Initial join sends one full map snapshot over the socket.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-3 text-sm">
			{#if panelState}
				<span class="rounded-md bg-zinc-800 px-2 py-1 font-mono text-zinc-300" title="Colony city"
					>L{panelState.cityLevel} +{panelState.creditsPerTick}/tick</span
				>
				<span class="rounded-md bg-zinc-800 px-2 py-1 font-mono text-emerald-300"
					>Credits {panelState.credits}</span
				>
				<span class="rounded-md bg-zinc-800 px-2 py-1 font-mono text-amber-300"
					>Coal {panelState.coal}</span
				>
				<span
					class={`rounded-md px-2 py-1 font-mono ${panelState.hasPower ? 'bg-zinc-800 text-cyan-300' : 'bg-red-900/70 text-red-200'}`}
					>Power {panelState.powerDemandKw}/{panelState.powerCapacityKw} kW</span
				>
				<span
					class="relative overflow-hidden rounded-md border border-zinc-700/80 px-2 py-1 font-mono text-zinc-300"
					title="Next shuttle"
				>
					<span
						class="absolute inset-y-0 left-0 bg-emerald-600/30"
						style={`width: ${Math.floor(shuttleProgress * 100)}%`}
					></span>
					<span class="relative z-10">Tick ~{shuttleSeconds}s</span>
				</span>
				<span class="rounded-md bg-zinc-800 px-2 py-1 font-mono text-[11px] text-zinc-400">
					ack {perfTurnAckMs.toFixed(0)}ms · apply {perfTurnApplyMs.toFixed(0)}ms · canvas
					{perfCanvasBuildMs.toFixed(0)}+{perfCanvasUploadMs.toFixed(0)}ms ({perfCanvasInstances})
				</span>
				<span class="rounded-md bg-zinc-800 px-2 py-1 font-mono text-[11px] text-zinc-400">
					frame {perfFrameMs.toFixed(1)}ms ({(1000 / Math.max(1, perfFrameMs)).toFixed(0)} fps)
				</span>
			{/if}
			<a class="text-emerald-400 hover:underline" href={resolve('/')}>Home</a>
		</div>
	</header>

	{#if loadError}
		<p class="border-b border-amber-900/50 bg-amber-950/40 px-4 py-2 text-sm text-amber-200">
			{loadError}
		</p>
	{/if}

	{#if mapGenOpen}
		<div
			class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
			role="dialog"
			aria-modal="true"
			aria-labelledby="map-gen-title"
			aria-busy="true"
		>
			<div
				class="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 p-6 shadow-2xl shadow-black/40"
			>
				<h2 id="map-gen-title" class="text-lg font-medium tracking-tight text-zinc-100">
					Generating map
				</h2>
				<p class="mt-2 min-h-[2.5rem] text-sm leading-snug text-zinc-400">{mapGenMessage}</p>
				<div class="mt-4 h-2.5 overflow-hidden rounded-full bg-zinc-800">
					<div
						class="h-full rounded-full bg-emerald-500 transition-[width] duration-200 ease-out"
						style={`width: ${mapGenPercent}%`}
					></div>
				</div>
				<p class="mt-2 text-right font-mono text-xs text-zinc-500">{Math.round(mapGenPercent)}%</p>
			</div>
		</div>
	{/if}

	{#if !panelState && !loadError && !mapGenOpen}
		<p class="p-6 text-zinc-400">Starting colony…</p>
	{:else if panelState}
		<div class="flex flex-1 flex-col gap-4 p-4 md:flex-row md:p-6">
			<div class="flex w-full max-w-sm flex-col gap-3 text-sm">
				<p class="text-zinc-400">
					Click a <span class="text-zinc-300">preview</span> tile to survey (1 EP per tap; ring
					<span class="font-mono text-zinc-300">n</span> needs
					<span class="font-mono text-zinc-300">n²</span> EP). New frontier tiles appear only after
					a turn is processed server-side. Finished surveys stay yellow until the next
					<span class="font-mono text-zinc-300">updates</span> confirm them. Queued taps are sent on
					each
					{TICK_INTERVAL_SEC}s turn (even if empty). Tubes / roads are not in MVP.
				</p>
				<div class="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
					{#if picked && pickedTile}
						<p class="font-mono text-xs text-zinc-500">q={picked.q} r={picked.r}</p>
						<p class="mt-1">
							{#if pickedPendingExplored}
								Pending validation (yellow on map)
							{:else}
								{pickedTile.explored ? 'Explored' : 'Preview'}
							{/if}
							· type <span class="text-zinc-300">{terrainLabel(pickedTile.terrain)}</span>
							<span class="font-mono text-zinc-500">(id {pickedTile.terrain})</span> · EP
							{Math.floor(pickedTile.epProgress)}/{Math.ceil(pickedTile.epRequired)}
						</p>
						{#if pickedTile.building}
							<p class="mt-1 text-zinc-400">
								Building: {pickedTile.building}{#if panelState}
									<span class="mt-1 block text-xs text-zinc-500">
										Colony +{panelState.creditsPerTick}/tick (city +{panelState.cityCreditsPerTick} ·
										generators +{panelState.generatorCreditsPerTick} · explored +
										{panelState.exploredCreditsPerTick})
									</span>
								{/if}
							</p>
						{/if}
						{#if pickedTile.terrain === TERRAIN.RIVER && pickedRiverOverlay && pickedProceduralTerrain != null && panelState}
							<div
								class="mt-2 rounded border border-cyan-900/60 bg-cyan-950/40 px-2 py-1.5 text-xs text-cyan-100"
							>
								<p class="font-medium text-cyan-300/90">River overlay (from seed)</p>
								<p class="mt-0.5 font-mono text-[10px] text-zinc-500">
									Terrain recipe: {panelState.ringCap} rings · procedural cell =
									{terrainLabel(pickedProceduralTerrain)}
									<span class="text-zinc-600">({pickedProceduralTerrain})</span>
								</p>
								{#if pickedRiverNeighborDebug}
									<div class="mt-2 border-t border-cyan-900/50 pt-1.5">
										<p class="font-mono text-[10px] font-medium text-cyan-400/90">
											Neighbors (procedural; dir = axial 0..5; edge names = map / world +y up)
										</p>
										<ul class="mt-1 space-y-0.5 font-mono text-[10px] leading-tight text-zinc-400">
											{#each pickedRiverNeighborDebug as n}
												<li>
													<span class="text-zinc-500">dir {n.dir}</span>
													<span class="text-zinc-600"> · </span>
													<span class="text-zinc-300">{n.edge}</span>
													<span class="text-zinc-600"> → </span>
													<span class="text-zinc-200">{terrainLabel(n.terrainId)}</span>
													<span class="text-zinc-600">({n.terrainId})</span>
													<span class="text-zinc-600"> · </span>
													<span
														class={n.overlayRole === 'river'
															? 'text-sky-300'
															: n.overlayRole === 'water'
																? 'text-blue-300'
																: 'text-zinc-500'}>{n.overlayRole}</span
													>
												</li>
											{/each}
										</ul>
									</div>
								{/if}
								{#if pickedProceduralTerrain !== pickedTile.terrain}
									<p class="mt-1 text-[11px] text-amber-300">
										Procedural terrain ≠ tile row — DB/outdated client?
									</p>
								{/if}
								<p class="mt-1 font-mono text-[11px] leading-snug text-cyan-100/90">
									{riverOverlayTextureLabel(pickedRiverOverlay.kind)}
								</p>
								{#if pickedRiverOverlay.kind === 3 && pickedRiverOverlay.kind3SortedPair}
									<p class="mt-1 font-mono text-[10px] text-zinc-400">
										Kind 3 sorted edges:
										<span class="text-zinc-200">
											({pickedRiverOverlay.kind3SortedPair[0]},{pickedRiverOverlay
												.kind3SortedPair[1]})
										</span>
										→ rotSteps
										<span class="text-zinc-200">{pickedRiverOverlay.rotSteps}</span>
										<span class="text-zinc-500">
											(expect ({RIVER_KIND3_EDGE_PAIR_BY_ROT[
												pickedRiverOverlay.rotSteps
											]![0]},{RIVER_KIND3_EDGE_PAIR_BY_ROT[pickedRiverOverlay.rotSteps]![1]}))</span
										>
									</p>
									<ul class="mt-1 font-mono text-[9px] leading-tight text-zinc-500">
										{#each RIVER_KIND3_EDGE_PAIR_BY_ROT as pair, rotIdx}
											<li>
												rot {rotIdx} → ({pair[0]},{pair[1]}) · order-agnostic
											</li>
										{/each}
									</ul>
								{/if}
								<p class="mt-1 font-mono text-[11px] text-zinc-400">
									rotation: <span class="text-zinc-200">{pickedRiverOverlay.rotSteps}</span> step(s)
									→
									<span class="text-zinc-200">{pickedRiverOverlay.rotSteps * 60}°</span>
									<span class="text-zinc-500">
										· kind {pickedRiverOverlay.kind}, rotSteps {pickedRiverOverlay.rotSteps}</span
									>
								</p>
								{#if pickedRiverOverlay.kind === 0}
									<p class="mt-1 text-[11px] text-amber-300/90">
										No overlay chosen (neighbor pattern). Shader shows blank river layer.
									</p>
								{/if}
								{#if pickedTile.riverKind != null || pickedTile.riverRot != null}
									<p
										class="mt-1 border-t border-cyan-900/40 pt-1 font-mono text-[10px] text-zinc-500"
									>
										stored on tile: kind {pickedTile.riverKind ?? '—'} · rot
										{pickedTile.riverRot ?? '—'}
										{#if pickedTile.riverKind !== pickedRiverOverlay.kind || pickedTile.riverRot !== pickedRiverOverlay.rotSteps}
											<span class="text-amber-400"> · mismatch vs seed</span>
										{/if}
									</p>
								{/if}
							</div>
						{/if}
					{:else}
						<p class="text-zinc-500">Select a tile on the map</p>
					{/if}
				</div>
				<div class="flex flex-col gap-2">
					{#if showBuildActions}
						<button
							type="button"
							disabled={!canBuildEx}
							class="rounded-lg bg-sky-800 px-3 py-2 font-medium text-white enabled:hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
							onclick={() => void buildAtPicked('extractor')}
						>
							Build extractor ({EXTRACTOR_COST} cr)
						</button>
						<button
							type="button"
							disabled={!canBuildDrill}
							class="rounded-lg bg-slate-700 px-3 py-2 font-medium text-white enabled:hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
							onclick={() => void buildAtPicked('mining_drill')}
						>
							Build mining drill ({MINING_DRILL_COST} cr)
						</button>
						<button
							type="button"
							disabled={!canBuildPowerplant}
							class="rounded-lg bg-orange-800 px-3 py-2 font-medium text-white enabled:hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-40"
							onclick={() => void buildAtPicked('coal_powerplant')}
						>
							Build coal plant ({COAL_POWERPLANT_COST} cr + {COAL_POWERPLANT_BUILD_COAL_COST} coal)
						</button>
					{/if}
					{#if showUpgradeCityAction}
						<button
							type="button"
							disabled={!canUpgradeCity}
							class="rounded-lg bg-amber-800 px-3 py-2 font-medium text-white enabled:hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
							onclick={() => void upgradeCityAction()}
						>
							Upgrade city ({cityUpgradeNextCost} cr)
						</button>
					{/if}
					{#if pickedTile && !showBuildActions && !showUpgradeCityAction}
						{#if !pickedTile.explored}
							<p class="text-xs text-zinc-500">
								Survey this tile by clicking it on the map ({panelState.creditsPerEp} credits per EP).
							</p>
						{:else}
							<p class="text-xs text-zinc-500">No actions for this tile.</p>
						{/if}
					{/if}
					{#if !pickedTile}
						<p class="text-xs text-zinc-500">Select a tile to see actions.</p>
					{/if}
					<div class="flex gap-2">
						<button
							type="button"
							class={`rounded-lg px-3 py-2 ${godMode ? 'bg-fuchsia-700 text-white hover:bg-fuchsia-600' : 'bg-zinc-800 hover:bg-zinc-700'}`}
							onclick={() => (godMode = !godMode)}
						>
							God mode: {godMode ? 'ON' : 'OFF'}
						</button>
						<button
							type="button"
							class="rounded-lg bg-zinc-800 px-3 py-2 hover:bg-zinc-700"
							onclick={() => mapRef?.recenter()}>Recenter map</button
						>
						<button
							type="button"
							class="rounded-lg bg-zinc-800 px-3 py-2 hover:bg-zinc-700"
							onclick={() => void newColony()}>New colony</button
						>
					</div>
					<div class="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
						<p class="mb-2 text-xs text-zinc-400">Noise minimap (raw generator field)</p>
						<canvas
							bind:this={noiseMapCanvas}
							width="180"
							height="180"
							class="h-[180px] w-[180px] rounded border border-zinc-700 bg-zinc-950"
						></canvas>
					</div>
				</div>
			</div>
			<div class="min-h-[480px] flex-1 md:min-h-[600px]">
				<HexMapCanvas
					bind:this={mapRef}
					ringCount={ringView()}
					terrainRecipeRingCap={panelState.ringCap}
					seed={panelState.seed}
					serverTiles={canvasTiles}
					pendingExploredKeys={pendingExploredOverlayKeys}
					showDebugRings={godMode}
					onPerf={onCanvasPerf}
					{onPick}
				/>
			</div>
		</div>
	{/if}
</div>
