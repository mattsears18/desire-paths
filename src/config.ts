export const COLS = 200;
export const ROWS = 130;
export const CELL_COUNT = COLS * ROWS;

export const T = {
  GRASS: 0,
  DIRT: 1,
  PAVED: 2, // auto-paved by traffic; can revert
  BUILDING: 3,
  WATER: 4,
  HEDGE: 5,
  TRAMPLED: 6, // intermediate: worn grass
  SIDEWALK: 7, // planner-built; permanent
} as const;

export type Terrain = (typeof T)[keyof typeof T];
export const TERRAIN_COUNT = 8;

/**
 * Base step cost per terrain. Deliberately close together (grass is only ~1.6x
 * pavement) so a hurried person will cut a corner when a detour is ~30% longer.
 */
export const BASE_COST = new Float32Array([
  1.6, // grass
  1.1, // dirt
  0.8, // paved
  Infinity, // building
  Infinity, // water
  Infinity, // hedge
  1.3, // trampled
  0.55, // sidewalk
]);

const WALK = new Uint8Array(TERRAIN_COUNT);
WALK[T.GRASS] = 1;
WALK[T.DIRT] = 1;
WALK[T.PAVED] = 1;
WALK[T.TRAMPLED] = 1;
WALK[T.SIDEWALK] = 1;
export const WALKABLE = WALK;

export function isWalkable(t: number): boolean {
  return WALK[t] === 1;
}

export function isPavement(t: number): boolean {
  return t === T.PAVED || t === T.SIDEWALK;
}

export const TICK_DT = 1 / 30;
export const MAX_WALKERS = 300;
export const MAX_WP = 96; // waypoints per walker leg
export const PATH_BUDGET_PER_TICK = 6; // A* calls allowed per sim tick

/** Wear/presence tuning that isn't exposed in the UI. */
export const TRAMPLE_RATIO = 0.45; // trampled threshold = dirt * ratio
export const REVERT_DIRT_RATIO = 0.6; // dirt -> trampled when wear < dirt * ratio
export const REVERT_TRAMPLE_RATIO = 0.3; // trampled -> grass when wear < trampleT * ratio
export const REVERT_PAVE_RATIO = 0.45; // paved -> dirt when wear < paveT * ratio
export const PRESENCE_DECAY = 0.994; // per tick; half-life ~4 s of sim time
export const DAY_TICKS = 3000;
export const DEFAULT_BUDGET = 600; // meters of sidewalk (1 cell = 1 m)

export interface Params {
  walkerCount: number;
  decayRate: number;
  dirtThreshold: number;
  paveThreshold: number;
  speed: number;
  pavingEnabled: boolean;
  wearDeposit: number;
  wearAttraction: number;
  social: number; // weight of recent footfall in path cost
}

export const DEFAULTS: Params = {
  walkerCount: 150,
  decayRate: 0.0035,
  dirtThreshold: 6.5,
  paveThreshold: 20,
  speed: 2,
  pavingEnabled: true,
  wearDeposit: 1,
  wearAttraction: 0.09,
  social: 0.8,
};

export interface Personality {
  name: string;
  color: string;
  speed: number; // cells per tick
  lawn: number; // multiplier on lawn (grass/trampled) cost; <1 = happy to cut across
  tol: number; // how much costlier a straight shortcut may be than the path it replaces
  noise: number; // steering wobble
  follow: number; // multiplier on social/wear attraction
  detour: number; // chance of a sniff-around stop on a trip
  weight: number; // share of the population
}

export const PERSONALITIES: Personality[] = [
  { name: "Hurried", color: "#ff9d5c", speed: 0.30, lawn: 0.75, tol: 1.7, noise: 0.045, follow: 0.6, detour: 0, weight: 0.25 },
  { name: "Commuter", color: "#f3e3b0", speed: 0.22, lawn: 1.0, tol: 1.3, noise: 0.06, follow: 1.0, detour: 0, weight: 0.35 },
  { name: "Leisurely", color: "#9fd8ff", speed: 0.14, lawn: 1.6, tol: 1.05, noise: 0.06, follow: 1.4, detour: 0.05, weight: 0.25 },
  { name: "Wanderer", color: "#e58cff", speed: 0.17, lawn: 0.9, tol: 1.3, noise: 0.14, follow: 0.5, detour: 0.85, weight: 0.15 },
];

export const PLACE_BUILDING_W = 7;
export const PLACE_BUILDING_H = 5;
