/** Seconds between shuttle ticks (cargo → Credits). */
export const TICK_INTERVAL_SEC = 10;

export const STARTING_CREDITS = 400;
export const STARTING_COAL = 0;
/** Primary city income at level 1 (before any upgrades). */
export const CITY_BASE_CREDITS_PER_TICK = 10;
export const EXTRACTOR_COST = 120;
export const MINING_DRILL_COST = 300;
export const COAL_POWERPLANT_COST = 1000;
export const COAL_POWERPLANT_BUILD_COAL_COST = 20;
/** EP granted per explore action. */
export const EP_PER_ACTION = 1;
/** Stone mined per extractor per tick. */
export const STONE_PER_EXTRACTOR_PER_TICK = 10;
/** Coal mined per mining drill per tick. */
export const COAL_PER_MINING_DRILL_PER_TICK = 10;
/** Coal consumed by each coal powerplant per tick while active. */
export const COAL_PER_POWERPLANT_PER_TICK = 20;
/** All accumulated stone is converted to Credits at this ratio each tick (stone consumed). */
export const CREDITS_PER_STONE_RATIO = 1;
/** Excess coal converts to Credits at this ratio each tick (coal consumed). */
export const CREDITS_PER_COAL_RATIO = 0.1;
/** Flat credit income per explored tile each shuttle tick. */
export const CREDITS_PER_EXPLORED_TILE_PER_TICK = 1;
/** Power baseline from primary habitation hub. */
export const BASE_CITY_POWER_KW = 100;
/** Additional power from each coal powerplant. */
export const COAL_POWERPLANT_POWER_KW = 1000;
/** Extractor power draw per building. */
export const EXTRACTOR_POWER_USE_KW = 50;
/** Mining drill power draw per building (same class of load as extractors). */
export const MINING_DRILL_POWER_USE_KW = 50;

/** Default number of generated rings for a new colony. */
export const GENERATED_RING_COUNT =500;
export const RING_CAP_DEFAULT = GENERATED_RING_COUNT;
/** Hex rings shown in the WebGL view (can be ≤ ringCap). */
export const RING_VIEW_DEFAULT = GENERATED_RING_COUNT;

export const MAX_ACTIONS_PER_10S = 100;

/**
 * Prisma interactive transactions default to 5s. Loading a full map (SQLite + 10k+ rows +
 * per-tile serialization) regularly exceeds that — raises "Transaction already closed".
 */
export const PRISMA_FULL_MAP_TX = {
	maxWait: 60_000,
	timeout: 120_000
} as const;

export const TERRAIN = {
	MEADOW: 0,
	ROCK: 1,
	STORM: 2,
	COAL: 3,
	IRON_ORE: 4,
	COPPER_ORE: 5,
	GOLD_ORE: 6,
	ALUMINIUM_ORE: 7,
	SEA: 8, // shallow water
	RIVER: 9,
	LAKE: 10,
	DEEP_SEA: 11,
	HILLS: 12
} as const;
