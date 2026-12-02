import { Agents } from "./agents";
import {
  CELL_COUNT,
  DEFAULTS,
  T,
  TICK_DT,
  isWalkable,
  type Params,
} from "./config";
import { Pathfinder } from "./pathfind";
import { mulberry32 } from "./rng";
import { World } from "./world";

export class Sim {
  world: World;
  agents: Agents;
  readonly pf = new Pathfinder();
  params: Params = { ...DEFAULTS };
  tickCount = 0;
  paused = false;
  seed: number;
  private acc = 0;
  private rng: () => number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World(this.seed);
    this.agents = new Agents();
    this.agents.setCount(this.params.walkerCount, this.world, this.pf, this.params, this.rng);
  }

  reset(seed: number = this.seed): void {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World(this.seed);
    this.agents = new Agents();
    this.tickCount = 0;
    this.acc = 0;
    this.agents.setCount(this.params.walkerCount, this.world, this.pf, this.params, this.rng);
  }

  setWalkerCount(n: number): void {
    this.params.walkerCount = n;
    this.agents.setCount(n, this.world, this.pf, this.params, this.rng);
  }

  afterEdit(): void {
    this.agents.invalidate();
  }

  advance(realDt: number): void {
    if (this.paused) return;
    this.acc += realDt * this.params.speed;
    let steps = 0;
    const cap = 16;
    while (this.acc >= TICK_DT && steps < cap) {
      this.step();
      this.acc -= TICK_DT;
      steps++;
    }
    if (this.acc > TICK_DT * 2) this.acc = 0;
  }

  step(): void {
    this.agents.tick(this.world, this.pf, this.params, this.rng);
    tickWear(this.world, this.params);
    this.tickCount++;
  }

  pavedRatio(): number {
    const terrain = this.world.terrain;
    let paved = 0;
    let walkable = 0;
    for (let i = 0; i < CELL_COUNT; i++) {
      const t = terrain[i]!;
      if (!isWalkable(t)) continue;
      walkable++;
      if (t === T.PAVED) paved++;
    }
    return walkable === 0 ? 0 : paved / walkable;
  }
}

function tickWear(world: World, params: Params): void {
  const wear = world.wear;
  const terrain = world.terrain;
  const decay = params.decayRate;
  const dirtT = params.dirtThreshold;
  const paveT = params.paveThreshold;
  const revertDirt = dirtT * 0.35;
  const revertPave = paveT * 0.4;
  for (let i = 0; i < CELL_COUNT; i++) {
    let w = wear[i]! - decay;
    if (w < 0) w = 0;
    wear[i] = w;
    const t = terrain[i]!;
    if (t === T.GRASS && w >= dirtT) terrain[i] = T.DIRT;
    else if (t === T.DIRT && params.pavingEnabled && w >= paveT) terrain[i] = T.PAVED;
    else if (t === T.PAVED && w < revertPave) terrain[i] = T.DIRT;
    else if (t === T.DIRT && w < revertDirt) terrain[i] = T.GRASS;
  }
}
