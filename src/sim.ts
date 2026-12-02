import { Agents } from "./agents";
import {
  CELL_COUNT,
  DAY_TICKS,
  DEFAULTS,
  DEFAULT_BUDGET,
  PRESENCE_DECAY,
  REVERT_DIRT_RATIO,
  REVERT_PAVE_RATIO,
  REVERT_TRAMPLE_RATIO,
  T,
  TICK_DT,
  TRAMPLE_RATIO,
  type Params,
} from "./config";
import { Pathfinder } from "./pathfind";
import { mulberry32 } from "./rng";
import { TripStats } from "./stats";
import { World } from "./world";

export type Mode = "sandbox" | "planner";

export interface Score {
  pave: number; // share of recent walking on pavement, or -1 if not enough trips yet
  lawn: number; // green coverage, 0..1
  used: number; // sidewalk metres built
  budget: number;
  overall: number; // 0..100, or -1 if not enough data
}

export interface DaySummary {
  day: number;
  trips: number;
  pave: number;
  lawnBefore: number;
  lawnAfter: number;
  used: number;
  budget: number;
  overall: number;
}

export class Sim {
  world: World;
  agents: Agents;
  readonly pf = new Pathfinder();
  readonly stats = new TripStats();
  params: Params = { ...DEFAULTS };
  tickCount = 0;
  paused = false;
  mode: Mode = "sandbox";
  budget = DEFAULT_BUDGET;
  day = 0;
  dayActive = false;
  dayTicksLeft = 0;
  private dayLawnStart = 0;
  seed: number;
  private acc = 0;
  private rng: () => number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World(this.seed);
    this.agents = new Agents();
    this.agents.setCount(this.params.walkerCount, this.world, this.rng);
  }

  reset(seed: number = this.seed): void {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World(this.seed);
    this.agents = new Agents();
    this.stats.clear();
    this.tickCount = 0;
    this.acc = 0;
    this.day = 0;
    this.dayActive = false;
    this.agents.setCount(this.params.walkerCount, this.world, this.rng);
  }

  setWalkerCount(n: number): void {
    this.params.walkerCount = n;
    this.agents.setCount(n, this.world, this.rng);
  }

  /** Call after an edit: 2 means the layout changed and everyone must re-plan. */
  afterEdit(result: number): void {
    if (result >= 2) this.agents.invalidate();
  }

  advance(realDt: number): void {
    if (this.paused || this.dayActive) return;
    this.acc += realDt * this.params.speed;
    let steps = 0;
    while (this.acc >= TICK_DT && steps < 24) {
      this.step();
      this.acc -= TICK_DT;
      steps++;
    }
    if (this.acc > TICK_DT * 2) this.acc = 0;
  }

  step(): void {
    this.agents.tick(this.world, this.pf, this.params, this.rng, this.stats);
    tickWear(this.world, this.params);
    this.tickCount++;
  }

  // ---- scoring

  /** Green coverage: grass counts fully, trampled grass half, bare ground and pavement not at all. */
  lawnHealth(): number {
    const terrain = this.world.terrain;
    let green = 0;
    let land = 0;
    for (let i = 0; i < CELL_COUNT; i++) {
      const t = terrain[i]!;
      if (t === T.BUILDING || t === T.WATER || t === T.HEDGE) continue;
      land++;
      if (t === T.GRASS) green += 1;
      else if (t === T.TRAMPLED) green += 0.5;
    }
    return land === 0 ? 1 : green / land;
  }

  score(): Score {
    const pave = this.stats.pavedFraction();
    const lawn = this.lawnHealth();
    return this.compose(pave, lawn);
  }

  private compose(pave: number, lawn: number): Score {
    const used = this.world.sidewalkCount;
    const thrift = 1 - Math.min(1, used / this.budget);
    const overall = pave < 0 ? -1 : Math.round(100 * (0.55 * pave + 0.35 * lawn + 0.1 * thrift));
    return { pave, lawn, used, budget: this.budget, overall };
  }

  // ---- "Run 1 day": fast-forward a fixed number of ticks, then summarize

  startDay(): void {
    if (this.dayActive) return;
    this.dayActive = true;
    this.dayTicksLeft = DAY_TICKS;
    this.dayLawnStart = this.lawnHealth();
    this.stats.beginDay();
  }

  /** Runs ticks for up to `ms` of wall time. Returns a summary when the day finishes. */
  runDayChunk(ms: number): DaySummary | null {
    if (!this.dayActive) return null;
    const t0 = performance.now();
    while (this.dayTicksLeft > 0 && performance.now() - t0 < ms) {
      for (let k = 0; k < 20 && this.dayTicksLeft > 0; k++) {
        this.step();
        this.dayTicksLeft--;
      }
    }
    if (this.dayTicksLeft > 0) return null;
    this.dayActive = false;
    this.day++;
    const lawnAfter = this.lawnHealth();
    const dayPave = this.stats.dayPavedFraction();
    const sc = this.compose(this.stats.pavedFraction(1) >= 0 ? this.stats.pavedFraction(1) : dayPave, lawnAfter);
    return {
      day: this.day,
      trips: this.stats.dayTrips,
      pave: dayPave,
      lawnBefore: this.dayLawnStart,
      lawnAfter,
      used: sc.used,
      budget: sc.budget,
      overall: sc.overall,
    };
  }
}

/** Per-tick wear model: decay, presence fade, and terrain transitions with hysteresis. */
export function tickWear(world: World, params: Params): void {
  const wear = world.wear;
  const presence = world.presence;
  const terrain = world.terrain;
  const decay = params.decayRate;
  const dirtT = params.dirtThreshold;
  const trampleT = dirtT * TRAMPLE_RATIO;
  const paveT = params.paveThreshold;
  const paving = params.pavingEnabled;
  const toGrass = trampleT * REVERT_TRAMPLE_RATIO;
  const toTrampled = dirtT * REVERT_DIRT_RATIO;
  const toDirt = paveT * REVERT_PAVE_RATIO;
  for (let i = 0; i < CELL_COUNT; i++) {
    const t = terrain[i]!;
    if (t === T.BUILDING || t === T.WATER || t === T.HEDGE) continue;
    let w = wear[i]!;
    if (w > 0) {
      w -= decay;
      if (w < 0) w = 0;
      wear[i] = w;
    }
    let p = presence[i]!;
    if (p > 0) {
      p *= PRESENCE_DECAY;
      presence[i] = p < 0.002 ? 0 : p;
    }
    switch (t) {
      case T.GRASS:
        if (w >= trampleT) terrain[i] = T.TRAMPLED;
        break;
      case T.TRAMPLED:
        if (w >= dirtT) terrain[i] = T.DIRT;
        else if (w < toGrass) terrain[i] = T.GRASS;
        break;
      case T.DIRT:
        if (paving && w >= paveT) terrain[i] = T.PAVED;
        else if (w < toTrampled) terrain[i] = T.TRAMPLED;
        break;
      case T.PAVED:
        if (w < toDirt) terrain[i] = T.DIRT;
        break;
      default:
        break; // sidewalks never change
    }
  }
}
