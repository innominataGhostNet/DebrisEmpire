<script lang="ts">
	import { resolve } from '$app/paths';
</script>

<main class="min-h-dvh flex flex-col items-center justify-center gap-4 bg-zinc-950 p-8 text-zinc-100">
	<h1 class="font-semibold text-xl tracking-tight">Debris Empire</h1>
	<p class="text-zinc-400 text-sm">Xenotycoon tooling &amp; experiments</p>
	<div class="flex flex-wrap justify-center gap-3">
		<a
			class="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
			href={resolve('/game')}>Play (MVP)</a>
		<a
			class="rounded-lg border border-zinc-600 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
			href={resolve('/poc/hex')}>Hex POC</a>
	</div>
</main>
