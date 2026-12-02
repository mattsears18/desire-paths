export const COLS = 200;
export const ROWS = 130;
export const CELL_COUNT = COLS * ROWS;

export const T = {
  GRASS: 0,
  DIRT: 1,
  PAVED: 2,
  BUILDING: 3,
  WATER: 4,
  HEDGE: 5,
} as const;

export type Terrain = (typeof T)[keyof typeof T];

/** Base A* step costs. Buildings, water, and hedges are impassable. */
export const BASE_COST = new Float32Array([
  4.0, // grass
  1.7, // dirt
  1.0, // paved
  Infinity,
  Infinity,
  Infinity,
]);

export function isWalkable(t: number): boolean {
  return t === T.GRASS || t === T.DIRT || t === T.PAVED;
}

export const TICK_DT = 1 / 30;
export const WALKER_SPEED = 0.2; // cells per tick
export const MAX_WALKERS = 300;
export const MAX_PATH = 512;

export interface Params {
  walkerCount: number;
  decayRate: number;
  dirtThreshold: number;
  paveThreshold: number;
  speed: number;
  pavingEnabled: boolean;
  wearDeposit: number;
  wearAttraction: number;
}

export const DEFAULTS: Params = {
  walkerCount: 110,
  decayRate: 0.01,
  dirtThreshold: 6.5,
  paveThreshold: 20,
  speed: 1,
  pavingEnabled: true,
  wearDeposit: 0.6,
  wearAttraction: 0.09,
};

export const PLACE_BUILDING_W = 6;
export const PLACE_BUILDING_H = 5;
