import { COLS, MAX_PATH, MAX_WALKERS, ROWS, WALKER_SPEED, isWalkable, type Params } from "./config";
import type { Pathfinder } from "./pathfind";
import type { World } from "./world";

export class Agents {
  readonly cap = MAX_WALKERS;
  count = 0;
  readonly x = new Float32Array(MAX_WALKERS);
  readonly y = new Float32Array(MAX_WALKERS);
  readonly hue = new Uint8Array(MAX_WALKERS);
  readonly pathPos = new Float32Array(MAX_WALKERS);
  readonly pathLen = new Int16Array(MAX_WALKERS);
  readonly paths = new Int32Array(MAX_WALKERS * MAX_PATH);
  private cooldown = new Int16Array(MAX_WALKERS);

  setCount(n: number, world: World, pf: Pathfinder, params: Params, rng: () => number): void {
    const target = Math.max(0, Math.min(this.cap, Math.round(n)));
    while (this.count < target) {
      this.spawn(this.count, world, pf, params, rng);
      this.count++;
    }
    this.count = target;
  }

  /** Drop current routes so walkers repath after a world edit. */
  invalidate(): void {
    this.pathLen.fill(0);
    this.cooldown.fill(0);
  }

  tick(world: World, pf: Pathfinder, params: Params, rng: () => number): void {
    const n = this.count;
    const deposit = params.wearDeposit;
    const terrain = world.terrain;

    for (let i = 0; i < n; i++) {
      if (this.cooldown[i]! > 0) {
        this.cooldown[i]!--;
        continue;
      }

      let len = this.pathLen[i]!;
      if (len < 2 || this.pathPos[i]! >= len - 1) {
        if (!this.assignTrip(i, world, pf, params, rng)) {
          this.cooldown[i] = 8 + Math.floor(rng() * 12);
        }
        continue;
      }

      const prevCell = this.cellAt(i);
      this.pathPos[i] += WALKER_SPEED;
      if (this.pathPos[i]! > len - 1) this.pathPos[i] = len - 1;
      this.syncPosition(i);

      const cell = this.cellAt(i);
      if (cell !== prevCell && isWalkable(terrain[cell]!)) {
        world.wear[cell] = Math.min(world.wear[cell]! + deposit, params.paveThreshold * 2.5);
      }

      // If the next cell was blocked (new building), repath next tick.
      const ahead = Math.min(len - 1, Math.floor(this.pathPos[i]!) + 1);
      const next = this.paths[i * MAX_PATH + ahead]!;
      if (!isWalkable(terrain[next]!)) {
        this.pathLen[i] = 0;
      }
    }
  }

  private spawn(i: number, world: World, pf: Pathfinder, params: Params, rng: () => number): void {
    this.hue[i] = Math.floor(rng() * 6);
    this.pathLen[i] = 0;
    this.pathPos[i] = 0;
    this.cooldown[i] = Math.floor(rng() * 10);
    const door = pickDoor(world, rng, -1);
    if (door >= 0) {
      this.x[i] = (door % COLS) + 0.5;
      this.y[i] = Math.floor(door / COLS) + 0.5;
    } else {
      this.x[i] = COLS / 2;
      this.y[i] = 65;
    }
    this.assignTrip(i, world, pf, params, rng);
  }

  private assignTrip(
    i: number,
    world: World,
    pf: Pathfinder,
    params: Params,
    rng: () => number,
  ): boolean {
    if (world.doors.length < 2) {
      this.pathLen[i] = 0;
      return false;
    }
    const from = this.cellAt(i);
    const start = isWalkable(world.terrain[from]!) ? from : pickDoor(world, rng, -1);
    if (start < 0) return false;

    for (let attempt = 0; attempt < 5; attempt++) {
      const goal = pickDoor(world, rng, start);
      if (goal < 0 || goal === start) continue;
      const path = pf.find(world, start, goal, params.wearAttraction, params.paveThreshold);
      if (!path || path.length < 2 || path.length > MAX_PATH) continue;
      const off = i * MAX_PATH;
      this.paths.set(path, off);
      this.pathLen[i] = path.length;
      this.pathPos[i] = 0;
      this.syncPosition(i);
      return true;
    }
    this.pathLen[i] = 0;
    return false;
  }

  private cellAt(i: number): number {
    const x = Math.min(COLS - 1, Math.max(0, Math.floor(this.x[i]!)));
    const y = Math.min(ROWS - 1, Math.max(0, Math.floor(this.y[i]!)));
    return y * COLS + x;
  }

  private syncPosition(i: number): void {
    const len = this.pathLen[i]!;
    if (len <= 0) return;
    const p = this.pathPos[i]!;
    const i0 = Math.min(len - 1, Math.max(0, Math.floor(p)));
    const i1 = Math.min(len - 1, i0 + 1);
    const t = p - i0;
    const a = this.paths[i * MAX_PATH + i0]!;
    const b = this.paths[i * MAX_PATH + i1]!;
    const ax = (a % COLS) + 0.5;
    const ay = Math.floor(a / COLS) + 0.5;
    const bx = (b % COLS) + 0.5;
    const by = Math.floor(b / COLS) + 0.5;
    this.x[i] = ax + (bx - ax) * t;
    this.y[i] = ay + (by - ay) * t;
  }
}

function pickDoor(world: World, rng: () => number, avoid: number): number {
  const doors = world.doors;
  if (doors.length === 0) return -1;
  for (let k = 0; k < 8; k++) {
    const d = doors[Math.floor(rng() * doors.length)]!;
    if (d !== avoid && isWalkable(world.terrain[d]!)) return d;
  }
  const fallback = doors.find((d) => d !== avoid && isWalkable(world.terrain[d]!));
  return fallback ?? doors[0]!;
}
