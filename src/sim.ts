import { Agents, type Env } from "./agents";
import {
  CELLS_PER_M2,
  CELL_COUNT,
  DAY_TICKS,
  DEFAULTS,
  DEFAULT_BUDGET_M2,
  MUD_DRY,
  MUD_RISE,
  PRESENCE_DECAY,
  REVERT_DIRT_RATIO,
  REVERT_PAVE_RATIO,
  REVERT_TRAMPLE_RATIO,
  SHADE_FRAGILITY,
  SHADE_RECOVERY,
  T,
  TICK_DT,
  TRAMPLE_RATIO,
  type Params,
} from "./config";
import { activityAt, autoRaining, clockHour, periodAt } from "./demand";
import { Pathfinder } from "./pathfind";
import { mulberry32 } from "./rng";
import { TripStats } from "./stats";
import { World } from "./world";

export type Mode = "sandbox" | "planner";

export interface Score {
  pave: number; // share of recent walking on pavement, or -1 if not enough trips yet
  lawn: number; // green coverage, 0..1
  eff: number; // share of built sidewalk that people actually use, 0..1 (0 if none built)
  usedM2: number;
  budgetM2: number;
  overall: number; // 0..100, or -1 if not enough data
}

export interface DaySummary {
  day: number;
  trips: number;
  pave: number;
  lawnBefore: number;
  lawnAfter: number;
  eff: number;
  usedM2: number;
  budgetM2: number;
  overall: number;
}

/** A sidewalk cell counts as "used" once this many walkers have crossed it during the day. */
const USED_VISITS = 6;

// How the raw 0..1 composite maps onto the displayed score.
const SCORE_FLOOR = 6;
const SCORE_SPAN = 92;
const PAVE_TARGET = 0.6; // share of walking on pavement that earns full marks
const EFF_TARGET = 0.7; // share of sidewalk in use that earns full marks
const LAWN_LO = 0.84; // lawn health at/below this earns nothing
const LAWN_HI = 0.98;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Sim {
  world: World;
  agents: Agents;
  readonly pf = new Pathfinder();
  readonly stats = new TripStats();
  params: Params = { ...DEFAULTS };
  tickCount = 0;
  paused = false;
  mode: Mode = "sandbox";
  budgetCells = DEFAULT_BUDGET_M2 * CELLS_PER_M2;
  day = 0;
  dayActive = false;
  dayTicksLeft = 0;
  raining = false;
  /** 0..1 eased rain intensity, for visuals. */
  rainLevel = 0;
  readonly env: Env = { dest: periodAt(6).dest, activity: 1, speedMul: 1 };
  private dayLawnStart = 0;
  seed: number;
  private acc = 0;
  private rng: () => number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World(this.seed);
    this.agents = new Agents();
    this.updateEnv();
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
    this.rainLevel = 0;
    this.updateEnv();
    this.agents.setCount(this.params.walkerCount, this.world, this.rng);
  }

  get clockHour(): number {
    return clockHour(this.tickCount);
  }

  get periodName(): string {
    return periodAt(this.clockHour).name;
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
    // Cap sim work per frame (~12 ms) so a slow machine runs the clock slower instead of dropping frames.
    const t0 = performance.now();
    while (this.acc >= TICK_DT && steps < 24 && (steps < 2 || performance.now() - t0 < 12)) {
      this.step();
      this.acc -= TICK_DT;
      steps++;
    }
    if (this.acc > TICK_DT * 2) this.acc = 0;
  }

  private updateEnv(): void {
    const w = this.params.weather;
    this.raining = w === "rain" || (w === "auto" && autoRaining(this.seed, this.tickCount));
    const hour = clockHour(this.tickCount);
    this.env.dest = periodAt(hour).dest;
    this.env.activity = activityAt(hour) * (this.raining ? 0.75 : 1);
    this.env.speedMul = this.raining ? 0.92 : 1;
  }

  step(): void {
    if (this.tickCount % 10 === 0) this.updateEnv();
    const target = this.raining ? 1 : 0;
    this.rainLevel += (target - this.rainLevel) * 0.01;
    this.agents.tick(this.world, this.pf, this.params, this.rng, this.stats, this.env);
    tickWear(this.world, this.params, this.raining);
    this.tickCount++;
  }

  // ---- scoring

  /** Green coverage (grass 1, trampled 0.5, else 0) and the share of sidewalk cells that are used. */
  private survey(): { lawn: number; eff: number } {
    const terrain = this.world.terrain;
    const visits = this.world.visits;
    let green = 0;
    let land = 0;
    let walks = 0;
    let used = 0;
    for (let i = 0; i < CELL_COUNT; i++) {
      const t = terrain[i]!;
      if (t === T.BUILDING || t === T.WATER || t === T.HEDGE || t === T.TREE || t === T.FENCE) continue;
      land++;
      if (t === T.GRASS) green += 1;
      else if (t === T.TRAMPLED) green += 0.5;
      else if (t === T.SIDEWALK) {
        walks++;
        if (visits[i]! >= USED_VISITS) used++;
      }
    }
    return { lawn: land === 0 ? 1 : green / land, eff: walks === 0 ? 0 : used / walks };
  }

  lawnHealth(): number {
    return this.survey().lawn;
  }

  score(): Score {
    const s = this.survey();
    return this.compose(this.stats.pavedFraction(), s.lawn, s.eff);
  }

  private compose(pave: number, lawn: number, eff: number): Score {
    const usedM2 = this.world.sidewalkCount / CELLS_PER_M2;
    const budgetM2 = this.budgetCells / CELLS_PER_M2;
    // leftover budget only counts if you actually built something (doing nothing isn't thrift)
    const thrift = usedM2 > 0 ? 1 - Math.min(1, usedM2 / budgetM2) : 0;
    let overall = -1;
    if (pave >= 0) {
      const lawnN = clamp01((lawn - LAWN_LO) / (LAWN_HI - LAWN_LO));
      const raw = 0.65 * clamp01(pave / PAVE_TARGET) + 0.1 * lawnN + 0.2 * clamp01(eff / EFF_TARGET) + 0.05 * thrift;
      overall = Math.round(SCORE_FLOOR + SCORE_SPAN * raw);
    }
    return { pave, lawn, eff, usedM2, budgetM2, overall };
  }

  // ---- "Run 1 day": fast-forward a fixed number of ticks, then summarize

  startDay(): void {
    if (this.dayActive) return;
    this.dayActive = true;
    this.dayTicksLeft = DAY_TICKS;
    this.dayLawnStart = this.lawnHealth();
    this.world.visits.fill(0);
    this.stats.beginDay();
  }

  /** Runs ticks for up to `ms` of wall time. Returns a summary when the day finishes. */
  runDayChunk(ms: number): DaySummary | null {
    if (!this.dayActive) return null;
    const t0 = performance.now();
    while (this.dayTicksLeft > 0 && performance.now() - t0 < ms) {
      for (let k = 0; k < 10 && this.dayTicksLeft > 0; k++) {
        this.step();
        this.dayTicksLeft--;
      }
    }
    if (this.dayTicksLeft > 0) return null;
    this.dayActive = false;
    this.day++;
    const s = this.survey();
    const dayPave = this.stats.dayPavedFraction();
    const sc = this.compose(this.stats.dayTrips >= 12 ? dayPave : this.stats.pavedFraction(1), s.lawn, s.eff);
    return {
      day: this.day,
      trips: this.stats.dayTrips,
      pave: dayPave,
      lawnBefore: this.dayLawnStart,
      lawnAfter: s.lawn,
      eff: s.eff,
      usedM2: sc.usedM2,
      budgetM2: sc.budgetM2,
      overall: sc.overall,
    };
  }
}

/** Per-tick wear model: decay, presence fade, mud, and terrain transitions with hysteresis. */
export function tickWear(world: World, params: Params, raining: boolean): void {
  const wear = world.wear;
  const presence = world.presence;
  const mud = world.mud;
  const terrain = world.terrain;
  const canopy = world.canopy;
  const hardy = world.hardy;
  const decay = params.decayRate;
  const dirtT = params.dirtThreshold;
  const trampleT = dirtT * TRAMPLE_RATIO;
  const paveT = params.paveThreshold;
  const paving = params.pavingEnabled;
  const rainDecay = raining ? 1.5 : 1; // grass grows back faster when it's wet
  for (let i = 0; i < CELL_COUNT; i++) {
    let w = wear[i]!;
    let p = presence[i]!;
    let m = mud[i]!;
    if (w === 0 && p === 0 && m === 0) continue;
    const t = terrain[i]!;
    if (p > 0) {
      p *= PRESENCE_DECAY;
      presence[i] = p < 0.002 ? 0 : p;
    }
    const shade = canopy[i]!;
    if (w > 0) {
      w -= decay * rainDecay * (m > 0.25 ? 0.7 : 1) * (1 - SHADE_RECOVERY * shade);
      if (w < 0) w = 0;
      wear[i] = w;
    }
    // mud: worn, unpaved ground turns to mud in the rain and dries slowly afterwards
    if (raining) {
      if (t === T.DIRT) m += MUD_RISE;
      else if (t === T.TRAMPLED) m += MUD_RISE * 0.7;
      if (m > 1) m = 1;
      mud[i] = m;
    } else if (m > 0) {
      m -= MUD_DRY;
      mud[i] = m < 0 ? 0 : m;
    }
    const h = hardy[i]! * (1 - SHADE_FRAGILITY * shade);
    switch (t) {
      case T.GRASS:
        if (w >= trampleT * h) terrain[i] = T.TRAMPLED;
        break;
      case T.TRAMPLED:
        if (w >= dirtT * h) terrain[i] = T.DIRT;
        else if (w < trampleT * h * REVERT_TRAMPLE_RATIO) terrain[i] = T.GRASS;
        break;
      case T.DIRT:
        if (paving && w >= paveT * h) terrain[i] = T.PAVED;
        else if (w < dirtT * h * REVERT_DIRT_RATIO) terrain[i] = T.TRAMPLED;
        break;
      case T.PAVED:
        if (w < paveT * h * REVERT_PAVE_RATIO) terrain[i] = T.DIRT;
        break;
      default:
        break; // sidewalks (and obstacles) never change
    }
  }
}
