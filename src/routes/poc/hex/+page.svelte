<script lang="ts">
	import { resolve } from '$app/paths';
	import HexMapCanvas from '$lib/map/HexMapCanvas.svelte';
	import { axialKey, type Axial } from '$lib/hex/coords.js';
	import { diskTileCount } from '$lib/hex/disk.js';

	let ringCount = $state(14);
	let seed = $state(42);
	let explored = $state<Set<string>>(new Set([axialKey(0, 0)]));
	let lastPick = $state<Axial | null>(null);

	let mapRef: { recenter: () => void } | undefined = $state();

	function addExplored(a: Axial | null): void {
		if (!a) return;
		const k = axialKey(a.q, a.r);
		explored = new Set([...explored, k]);
	}

	function onPick(a: Axial | null): void {
		lastPick = a;
	}

	function resetFog(): void {
		explored = new Set([axialKey(0, 0)]);
		lastPick = null;
	}

	function explorePick(): void {
		addExplored(lastPick);
	}
</script>

<div class="mx-auto flex min-h-dvh max-w-6xl flex-col gap-4 bg-zinc-950 p-4 text-zinc-100 md:p-6">
	<header class="flex flex-col gap-2 md:flex-row md:items-baseline md:justify-between">
		<div>
			<h1 class="font-semibold text-lg tracking-tight">Hex map proof of concept</h1>
			<p class="text-sm text-zinc-400">
				WebGL2 instancing · pan drag · wheel zoom · click pick · fog mock (void / preview / explored)
			</p>
		</div>
		<a class="text-sm text-emerald-400 hover:underline" href={resolve('/')}>Back</a>
	</header>

	<section class="grid gap-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 md:grid-cols-[1fr_auto]">
		<div class="flex flex-col gap-3 text-sm">
			<label class="flex flex-col gap-1">
				<span class="text-zinc-400">Ring count (N)</span>
				<input
					class="w-full rounded bg-zinc-800 px-3 py-2"
					type="range"
					min="4"
					max="32"
					step="1"
					bind:value={ringCount} />
				<span class="font-mono text-xs text-zinc-500"
					>{ringCount} · {diskTileCount(ringCount)} tiles</span>
			</label>

			<label class="flex flex-col gap-1">
				<span class="text-zinc-400">Terrain seed</span>
				<input class="w-full rounded bg-zinc-800 px-3 py-2" type="number" bind:value={seed} />
			</label>

			<div class="flex flex-wrap gap-2">
				<button
					type="button"
					class="rounded-lg bg-emerald-700 px-3 py-1.5 font-medium hover:bg-emerald-600"
					onclick={explorePick}
					disabled={!lastPick}>Explore picked tile</button>
				<button
					type="button"
					class="rounded-lg bg-zinc-700 px-3 py-1.5 hover:bg-zinc-600"
					onclick={resetFog}>Reset fog</button>
				<button
					type="button"
					class="rounded-lg bg-zinc-700 px-3 py-1.5 hover:bg-zinc-600"
					onclick={() => mapRef?.recenter()}>Recenter</button>
			</div>

			<p class="text-xs text-zinc-500">
				Picked:
				{#if lastPick}
					<span class="font-mono text-zinc-300">q={lastPick.q} r={lastPick.r}</span>
				{:else}
					<span class="text-zinc-500">none</span>
				{/if}
			</p>
		</div>

		<div class="min-h-[480px] flex-1 md:min-h-[560px]">
			<HexMapCanvas
				bind:this={mapRef}
				{ringCount}
				{seed}
				{explored}
				onPick={onPick} />
		</div>
	</section>
</div>
