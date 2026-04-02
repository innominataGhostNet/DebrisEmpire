/** Compact JSON persist for colony overlay (mutable gameplay per tile). */
export type ColonyTilePersist = {
	/** explored */
	x: boolean;
	/** epProgress */
	p: number;
	/** epRequired */
	e: number;
	/** building */
	b: string | null;
};

/** Denormalized counts for shuttle ticks (no full-map scans). */
export type ColonyCounts = {
	ex: number;
	dr: number;
	pl: number;
	xp: number;
};

export type ColonyPersistV1 = {
	t: Record<string, ColonyTilePersist>;
	cx: ColonyCounts;
};

export const EMPTY_COUNTS: ColonyCounts = { ex: 0, dr: 0, pl: 0, xp: 0 };

export function defaultColonyPersist(): ColonyPersistV1 {
	return { t: {}, cx: { ...EMPTY_COUNTS } };
}

export function parseColonyStateJson(raw: string): ColonyPersistV1 {
	try {
		const o = JSON.parse(raw) as Partial<ColonyPersistV1>;
		const t =
			o.t && typeof o.t === 'object' && !Array.isArray(o.t)
				? (o.t as Record<string, ColonyTilePersist>)
				: {};
		const cx = o.cx;
		const counts: ColonyCounts = {
			ex: typeof cx?.ex === 'number' ? cx.ex : 0,
			dr: typeof cx?.dr === 'number' ? cx.dr : 0,
			pl: typeof cx?.pl === 'number' ? cx.pl : 0,
			xp: typeof cx?.xp === 'number' ? cx.xp : 0
		};
		return { t, cx: counts };
	} catch {
		return defaultColonyPersist();
	}
}

export function stringifyColonyState(c: ColonyPersistV1): string {
	return JSON.stringify({ t: c.t, cx: c.cx });
}

export type MapPatchEntry = {
	q: number;
	r: number;
	terrain?: number;
	riverKind?: number;
	riverRot?: number;
};

export function parseMapPatchJson(raw: string): MapPatchEntry[] {
	try {
		const a = JSON.parse(raw) as unknown;
		if (!Array.isArray(a)) return [];
		const out: MapPatchEntry[] = [];
		for (const row of a) {
			if (!row || typeof row !== 'object' || !('q' in row) || !('r' in row)) continue;
			const q = (row as { q: unknown }).q;
			const r = (row as { r: unknown }).r;
			if (typeof q !== 'number' || typeof r !== 'number') continue;
			const p: MapPatchEntry = { q, r };
			if ('terrain' in row && typeof (row as { terrain: unknown }).terrain === 'number') {
				p.terrain = (row as { terrain: number }).terrain;
			}
			if ('riverKind' in row && typeof (row as { riverKind: unknown }).riverKind === 'number') {
				p.riverKind = (row as { riverKind: number }).riverKind;
			}
			if ('riverRot' in row && typeof (row as { riverRot: unknown }).riverRot === 'number') {
				p.riverRot = (row as { riverRot: number }).riverRot;
			}
			out.push(p);
		}
		return out;
	} catch {
		return [];
	}
}

export function patchMapByKey(patches: MapPatchEntry[] | undefined | null): Map<string, MapPatchEntry> {
	const m = new Map<string, MapPatchEntry>();
	if (!patches) return m;
	for (const p of patches) {
		m.set(`${p.q},${p.r}`, p);
	}
	return m;
}
