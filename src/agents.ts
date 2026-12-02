import {
  COLS,
  MAX_WALKERS,
  MAX_WP,
  PATH_BUDGET_PER_TICK,
  PERSONALITIES,
  ROWS,
  T,
  WALKABLE,
  isPavement,
  type Params,
} from "./config";
import type { Pathfinder } from "./pathfind";
import type { TripStats } from "./stats";
import type { World } from "./world";

const TWO_PI = Math.PI * 2;
const TURN_GAIN = 0.4;
const TURN_MAX = 0.32;
const WOBBLE_DECAY = 0.04;

function gauss(rng: () => number): number {
  return (rng() + rng() + rng() - 1.5) * 2;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Walkers in struct-of-arrays form. Each trip is door -> (optional wander stop) -> door.
 * A leg is planned with A*, string-pulled into a few any-angle waypoints, then walked with
 * smoothed, noisy steering so people curve and wobble instead of tracing grid lines.
 */
export class Agents {
  readonly cap = MAX_WALKERS;
  count = 0;
  readonly x = new Float32Array(MAX_WALKERS);
  readonly y = new Float32Array(MAX_WALKERS);
  readonly heading = new Float32Array(MAX_WALKERS);
  readonly wobble = new Float32Array(MAX_WALKERS);
  readonly speed = new Float32Array(MAX_WALKERS);
  readonly pers = new Uint8Array(MAX_WALKERS);
  readonly wpN = new Uint8Array(MAX_WALKERS);
  readonly wpI = new Uint8Array(MAX_WALKERS);
  readonly wps = new Float32Array(MAX_WALKERS * MAX_WP * 2);
  readonly dest = new Int32Array(MAX_WALKERS).fill(-1);
  readonly destBld = new Int32Array(MAX_WALKERS).fill(-1);
  readonly via = new Int32Array(MAX_WALKERS).fill(-1);
  readonly phase = new Uint8Array(MAX_WALKERS);
  readonly dwell = new Int16Array(MAX_WALKERS);
  readonly inside = new Uint8Array(MAX_WALKERS); // 1 = indoors, not drawn
  readonly lastBld = new Int32Array(MAX_WALKERS).fill(-1);
  readonly pavedDist = new Float32Array(MAX_WALKERS);
  readonly totalDist = new Float32Array(MAX_WALKERS);

  setCount(n: number, world: World, rng: () => number): void {
    const target = Math.max(0, Math.min(this.cap, Math.round(n)));
    while (this.count < target) {
      this.spawn(this.count, world, rng);
      this.count++;
    }
    this.count = target;
  }

  /** Drop every walker's route and trip after the layout changes; they re-plan from where they stand. */
  invalidate(): void {
    this.wpN.fill(0);
    this.dest.fill(-1);
    this.via.fill(-1);
    this.phase.fill(0);
    this.pavedDist.fill(0);
    this.totalDist.fill(0);
  }

  visible(i: number): boolean {
    return this.inside[i] === 0;
  }

  tick(world: World, pf: Pathfinder, params: Params, rng: () => number, stats: TripStats): void {
    const n = this.count;
    const terrain = world.terrain;
    const wearCap = params.paveThreshold * 2.5;
    let budget = PATH_BUDGET_PER_TICK;

    for (let i = 0; i < n; i++) {
      if (this.dwell[i]! > 0) {
        this.dwell[i]!--;
        continue;
      }
      this.inside[i] = 0;

      const cx = Math.floor(this.x[i]!);
      const cy = Math.floor(this.y[i]!);
      if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS || !WALKABLE[terrain[cy * COLS + cx]!]) {
        this.respawn(i, world, rng); // a building or hedge landed on top of them
        continue;
      }

      if (this.wpN[i] === 0) {
        if (budget <= 0) continue;
        budget--;
        if (!this.planLeg(i, world, pf, params, rng, stats)) this.dwell[i] = 12 + Math.floor(rng() * 20);
        continue;
      }

      // --- steer toward the current waypoint
      const p = this.pers[i]!;
      const pr = PERSONALITIES[p]!;
      const base = (i * MAX_WP + this.wpI[i]!) * 2;
      const tx = this.wps[base]!;
      const ty = this.wps[base + 1]!;
      const dx = tx - this.x[i]!;
      const dy = ty - this.y[i]!;
      const dist = Math.hypot(dx, dy);
      const last = this.wpI[i]! >= this.wpN[i]! - 1;
      if (dist < (last ? 0.45 : 0.9)) {
        this.wpI[i]!++;
        if (this.wpI[i]! >= this.wpN[i]!) this.legDone(i, rng, stats);
        continue;
      }

      // People on a paved walkway stay on it; on grass they meander.
      const underfoot = terrain[cy * COLS + cx]!;
      const calm = underfoot === T.SIDEWALK || underfoot === T.PAVED ? 0.3 : 1;
      this.wobble[i] = this.wobble[i]! * (1 - WOBBLE_DECAY) + gauss(rng) * pr.noise * calm;
      const want = Math.atan2(dy, dx) + this.wobble[i]!;
      let turn = wrapAngle(want - this.heading[i]!) * TURN_GAIN;
      if (turn > TURN_MAX) turn = TURN_MAX;
      else if (turn < -TURN_MAX) turn = -TURN_MAX;
      this.heading[i] = this.heading[i]! + turn;

      // Slow down a little on tight turns and near the end of a leg.
      const slow = last && dist < 2 ? 0.5 + dist * 0.25 : 1;
      const step = this.speed[i]! * slow;
      let nx = this.x[i]! + Math.cos(this.heading[i]!) * step;
      let ny = this.y[i]! + Math.sin(this.heading[i]!) * step;
      if (!this.open(terrain, nx, ny)) {
        // slide along whichever axis is free; otherwise turn back toward the goal
        if (this.open(terrain, nx, this.y[i]!)) ny = this.y[i]!;
        else if (this.open(terrain, this.x[i]!, ny)) nx = this.x[i]!;
        else {
          nx = this.x[i]!;
          ny = this.y[i]!;
          this.heading[i] = Math.atan2(dy, dx);
          this.wobble[i] = 0;
        }
      }
      const moved = Math.hypot(nx - this.x[i]!, ny - this.y[i]!);
      this.x[i] = nx;
      this.y[i] = ny;
      if (moved > 0) {
        world.deposit(nx, ny, moved * params.wearDeposit, moved, wearCap);
        this.totalDist[i]! += moved;
        if (isPavement(terrain[Math.floor(ny) * COLS + Math.floor(nx)]!)) this.pavedDist[i]! += moved;
      }
    }
  }

  private open(terrain: Uint8Array, x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return false;
    return WALKABLE[terrain[Math.floor(y) * COLS + Math.floor(x)]!] === 1;
  }

  private spawn(i: number, world: World, rng: () => number): void {
    // personality by weighted draw
    let r = rng();
    let p = 0;
    for (; p < PERSONALITIES.length - 1; p++) {
      r -= PERSONALITIES[p]!.weight;
      if (r < 0) break;
    }
    this.pers[i] = p;
    this.speed[i] = PERSONALITIES[p]!.speed * (0.85 + rng() * 0.3);
    this.wobble[i] = 0;
    this.lastBld[i] = -1;
    this.respawn(i, world, rng);
    this.dwell[i] = Math.floor(rng() * 90); // stagger departures
    this.inside[i] = 1;
  }

  private respawn(i: number, world: World, rng: () => number): void {
    const d = world.pickDoor(rng, -1);
    this.wpN[i] = 0;
    this.dest[i] = -1;
    this.via[i] = -1;
    this.phase[i] = 0;
    this.pavedDist[i] = 0;
    this.totalDist[i] = 0;
    if (d >= 0) {
      const c = world.doorCells[d]!;
      this.x[i] = (c % COLS) + 0.5;
      this.y[i] = Math.floor(c / COLS) + 0.5;
      this.lastBld[i] = world.doorBld[d]!;
    } else {
      this.x[i] = COLS / 2;
      this.y[i] = ROWS / 2;
    }
    this.dwell[i] = 8 + Math.floor(rng() * 30);
    this.inside[i] = 1;
    this.heading[i] = rng() * TWO_PI - Math.PI;
  }

  /** Called when a leg's last waypoint is reached. */
  private legDone(i: number, rng: () => number, stats: TripStats): void {
    this.wpN[i] = 0;
    if (this.phase[i] === 0 && this.via[i]! >= 0) {
      // reached the wander stop: sniff around, then continue to the destination
      this.phase[i] = 1;
      this.via[i] = -1;
      this.dwell[i] = 15 + Math.floor(rng() * 60);
      return;
    }
    stats.record(this.pavedDist[i]!, this.totalDist[i]!);
    this.pavedDist[i] = 0;
    this.totalDist[i] = 0;
    this.lastBld[i] = this.destBld[i]!;
    this.dest[i] = -1;
    this.phase[i] = 0;
    this.dwell[i] = 1 + Math.floor(rng() * 45); // inside the building
    this.inside[i] = 1;
  }

  private newTrip(i: number, world: World, params: Params, rng: () => number, start: number): boolean {
    void params;
    for (let attempt = 0; attempt < 3; attempt++) {
      const d = world.pickDoor(rng, this.lastBld[i]!);
      if (d < 0) return false;
      const goal = world.doorCells[d]!;
      if (goal === start) continue;
      this.dest[i] = goal;
      this.destBld[i] = world.doorBld[d]!;
      this.via[i] = -1;
      this.phase[i] = 1;
      const pr = PERSONALITIES[this.pers[i]!]!;
      if (pr.detour > 0 && rng() < pr.detour) {
        const v = this.pickWanderStop(world, start, goal, rng);
        if (v >= 0) {
          this.via[i] = v;
          this.phase[i] = 0;
        }
      }
      this.pavedDist[i] = 0;
      this.totalDist[i] = 0;
      return true;
    }
    return false;
  }

  private pickWanderStop(world: World, start: number, goal: number, rng: () => number): number {
    const mx = ((start % COLS) + (goal % COLS)) / 2;
    const my = (Math.floor(start / COLS) + Math.floor(goal / COLS)) / 2;
    for (let k = 0; k < 8; k++) {
      const x = Math.floor(mx + (rng() - 0.5) * 50);
      const y = Math.floor(my + (rng() - 0.5) * 36);
      if (x < 2 || y < 2 || x >= COLS - 2 || y >= ROWS - 2) continue;
      const t = world.terrain[y * COLS + x]!;
      if (t === T.GRASS || t === T.TRAMPLED) return y * COLS + x;
    }
    return -1;
  }

  /** Plan the walker's next leg. Returns false if no route was found (try again later). */
  private planLeg(
    i: number,
    world: World,
    pf: Pathfinder,
    params: Params,
    rng: () => number,
    stats: TripStats,
  ): boolean {
    const start = Math.floor(this.y[i]!) * COLS + Math.floor(this.x[i]!);
    if (this.dest[i]! < 0 && !this.newTrip(i, world, params, rng, start)) return false;

    const pr = PERSONALITIES[this.pers[i]!]!;
    pf.setProfile({
      lawn: pr.lawn,
      wearA: params.wearAttraction * pr.follow,
      socialA: params.social * pr.follow,
    });

    let target = this.phase[i] === 0 && this.via[i]! >= 0 ? this.via[i]! : this.dest[i]!;
    let path = pf.find(world, start, target);
    if (!path && target !== this.dest[i]) {
      // the wander stop is unreachable: skip it
      this.via[i] = -1;
      this.phase[i] = 1;
      target = this.dest[i]!;
      path = pf.find(world, start, target);
    }
    if (!path) {
      this.dest[i] = -1; // pick another destination next time
      return false;
    }
    if (path.length < 2) {
      this.legDone(i, rng, stats);
      return true;
    }

    const off = i * MAX_WP * 2;
    const n = pf.smooth(world, path, pr.tol, this.wps, off, MAX_WP);
    // jitter intermediate waypoints inside their cell so everyone doesn't thread the same pixel
    for (let k = 1; k < n - 1; k++) {
      this.wps[off + k * 2] = this.wps[off + k * 2]! + (rng() - 0.5) * 0.55;
      this.wps[off + k * 2 + 1] = this.wps[off + k * 2 + 1]! + (rng() - 0.5) * 0.55;
    }
    this.wpN[i] = n;
    this.wpI[i] = 1;
    if (this.totalDist[i] === 0 && this.phase[i] !== 0) {
      // fresh trip: face the way we're going
      this.heading[i] = Math.atan2(this.wps[off + 3]! - this.y[i]!, this.wps[off + 2]! - this.x[i]!);
    }
    return true;
  }
}
