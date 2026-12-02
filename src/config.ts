/**
 * Units. One grid cell is 0.5 m x 0.5 m, so the park is 160 m x 100 m. One simulation tick is
 * 0.1 s of walking physics (a 1.4 m/s walker moves 0.28 cells per tick). The *clock* is a
 * time-lapse: DAY_TICKS ticks span 24 clock hours, and wear is amplified to match, so each
 * simulated walker stands in for a stream of people.
 */
export const CELL_M = 0.5;
export const COLS = 320;
export const ROWS = 200;
export const CELL_COUNT = COLS * ROWS;
export const CELLS_PER_M = 1 / CELL_M;
export const SIM_DT_S = 0.1;

export const T = {
  GRASS: 0,
  DIRT: 1,
  PAVED: 2, // auto-paved by traffic; can revert
  BUILDING: 3,
  WATER: 4,
  HEDGE: 5,
  TRAMPLED: 6, // intermediate: worn grass
  SIDEWALK: 7, // planner-built; permanent
  TREE: 8, // trunk; the canopy is a separate shade field
  FENCE: 9, // park boundary
} as const;

export type Terrain = (typeof T)[keyof typeof T];
export const TERRAIN_COUNT = 10;

/**
 * Base step cost per terrain. Deliberately close together: people only mildly prefer
 * pavement, so a ~30% longer sidewalk detour loses to cutting across the lawn.
 */
export const BASE_COST = new Float32Array([
  1.15, // grass
  1.0, // dirt
  0.95, // paved
  Infinity, // building
  Infinity, // water
  Infinity, // hedge
  1.05, // trampled
  0.9, // sidewalk
  Infinity, // tree
  Infinity, // fence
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

export const TICK_DT = 1 / 30; // wall-clock seconds per tick at 1x
export const MAX_WALKERS = 300;
export const MAX_WP = 128; // waypoints per walker leg
export const PATH_BUDGET_PER_TICK = 4; // A* calls allowed per sim tick

// ---- wear / presence / mud tuning (not exposed in the UI)
export const TRAMPLE_RATIO = 0.4; // trampled threshold = dirt * ratio
export const REVERT_DIRT_RATIO = 0.6;
export const REVERT_TRAMPLE_RATIO = 0.3;
export const REVERT_PAVE_RATIO = 0.45;
export const PRESENCE_DECAY = 0.985; // per tick; half-life ~5 s of walking
export const MUD_RISE = 0.0016; // per tick while raining, on fully worn ground
export const MUD_DRY = 0.0007; // per tick when not raining
export const MUD_COST = 2.2; // extra path cost per unit mud
export const SHADE_RECOVERY = 0.5; // grass under full canopy recovers this much slower
export const SHADE_FRAGILITY = 0.3; // ...and tramples this much sooner

// ---- time
export const DAY_TICKS = 12000; // ticks per 24 clock hours
export const START_HOUR = 6;

export const DEFAULT_BUDGET_M2 = 1500; // square metres of sidewalk
export const CELLS_PER_M2 = 4;
export const BRUSH_WIDTHS_M = [2, 3] as const;

export type Weather = "clear" | "rain" | "auto";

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
  weather: Weather;
}

export const DEFAULTS: Params = {
  walkerCount: 240,
  decayRate: 0.0018,
  dirtThreshold: 6,
  paveThreshold: 22,
  speed: 4,
  pavingEnabled: true,
  wearDeposit: 0.9,
  wearAttraction: 0.1,
  social: 0.9,
  weather: "clear",
};

export interface Personality {
  name: string;
  color: string;
  speed: number; // cells per tick (m/s * SIM_DT_S / CELL_M)
  lawn: number; // multiplier on lawn (grass/trampled) cost
  tol: number; // how much costlier a straight shortcut may be than the path it replaces
  noise: number; // steering wobble
  follow: number; // multiplier on wear/footfall attraction
  detour: number; // chance of a sniff-around stop on a trip
  mud: number; // how much mud they avoid
  weight: number; // share of the population
}

export const PERSONALITIES: Personality[] = [
  { name: "Hurried", color: "#ff9d5c", speed: 0.34, lawn: 0.9, tol: 1.5, noise: 0.03, follow: 0.6, detour: 0, mud: 0.6, weight: 0.25 },
  { name: "Commuter", color: "#f3e3b0", speed: 0.28, lawn: 1.0, tol: 1.3, noise: 0.04, follow: 1.0, detour: 0, mud: 1.0, weight: 0.35 },
  { name: "Leisurely", color: "#9fd8ff", speed: 0.2, lawn: 1.25, tol: 1.15, noise: 0.045, follow: 1.4, detour: 0.05, mud: 1.4, weight: 0.25 },
  { name: "Wanderer", color: "#e58cff", speed: 0.22, lawn: 0.95, tol: 1.3, noise: 0.1, follow: 0.5, detour: 0.85, mud: 0.5, weight: 0.15 },
];

// ---- places

export const KIND = { HOME: 0, OFFICE: 1, CAFE: 2, TRANSIT: 3, SCHOOL: 4, GATE: 5 } as const;
export const KIND_COUNT = 6;

export interface KindInfo {
  name: string;
  letter: string;
  color: [number, number, number];
  w: number; // footprint in cells
  h: number;
  pop: number; // baseline popularity
  doors: number;
}

export const KINDS: KindInfo[] = [
  { name: "Home", letter: "H", color: [178, 110, 86], w: 16, h: 12, pop: 0.9, doors: 1 },
  { name: "Office", letter: "O", color: [104, 120, 146], w: 28, h: 18, pop: 2.4, doors: 2 },
  { name: "Café", letter: "C", color: [176, 132, 74], w: 16, h: 12, pop: 1.4, doors: 1 },
  { name: "Transit", letter: "T", color: [86, 142, 130], w: 14, h: 6, pop: 2.2, doors: 1 },
  { name: "School", letter: "S", color: [164, 92, 98], w: 30, h: 18, pop: 1.8, doors: 2 },
  { name: "Gate", letter: "", color: [120, 120, 120], w: 0, h: 0, pop: 1.6, doors: 1 },
];

export const PLACEABLE_KINDS = [KIND.HOME, KIND.OFFICE, KIND.CAFE, KIND.TRANSIT, KIND.SCHOOL];
