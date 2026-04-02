export type ClientTile = {
	explored: boolean;
	terrain: number;
	epProgress: number;
	epRequired: number;
	building: string | null;
	riverKind?: number;
	riverRot?: number;
};

export type ClientGameState = {
	id: string;
	credits: number;
	stone: number;
	coal: number;
	seed: number;
	ringCap: number;
	creditsPerEp: number;
	cityLevel: number;
	cityCreditsPerTick: number;
	generatorCreditsPerTick: number;
	exploredCreditsPerTick: number;
	creditsPerTick: number;
	powerCapacityKw: number;
	powerDemandKw: number;
	hasPower: boolean;
	nextTickInMs: number;
	tiles: Record<string, ClientTile>;
};

export class GameError extends Error {
	constructor(
		message: string,
		public readonly code: 'NOT_FOUND' | 'BAD_REQUEST' | 'RATE_LIMIT'
	) {
		super(message);
	}
}
