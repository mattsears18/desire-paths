import {
  COLS,
  MAX_WALKERS,
  MAX_WP,
  MUD_COST,
  PATH_BUDGET_PER_TICK,
  PERSONALITIES,
  ROWS,
  T,
  WALKABLE,
  isPavement,
  type Params,
} from "./config";
import { CLEARANCE, type Pathfinder } from "./pathfind";
import type { TripStats } from "./stats";
import type { World } from "./world";

const TWO_PI = Math.PI * 2;
const TURN_GAIN = 0.4;
const TURN_MAX = 0.32;
const WOBBLE_DECAY = 0.04;
const SEP_R = 2.2; // cells (~1.1 m): personal space
const SEP_W = 1.5;
const BUCKET = 4;
const GW = Math.ceil(COLS / BUCKET);
const GH = Math.ceil(ROWS / BUCKET);
const GROUP_P = 0.22; // chance a walker pairs up with the previous one

/** What the world is doing right now: shapes where people head and how many are out. */
export interface Env {
  dest: number[]; // destination appeal by place kind
  activity: number; // 0..1 share of people out and about
  speedMul: number;
}

function gauss(rng: () => number): number {
  return (rng() + rng() + rng() - 1.5) * 2;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Walkers in struct-of-arrays form. A trip is place -> (optional wander stop) -> place, where
 * places are building doors and park gates. A leg is planned with A*, string-pulled into a few
 * any-angle waypoints, and walked with smoothed, noisy steering plus separation from neighbours.
 * Some walkers are followers that stroll beside a leader instead of planning their own route.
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
  readonly inside = new Uint8Array(MAX_WALKERS); // 1 = indoors / outside the park, not drawn
  readonly lastBld = new Int32Array(MAX_WALKERS).fill(-1);
  readonly pavedDist = new Float32Array(MAX_WALKERS);
  readonly totalDist = new Float32Array(MAX_WALKERS);
  readonly leader = new Int16Array(MAX_WALKERS).fill(-1); // >= 0: follows that walker
  readonly hasFollower = new Uint8Array(MAX_WALKERS);
  readonly gOff = new Float32Array(MAX_WALKERS);
  private readonly lastCell = new Int32Array(MAX_WALKERS).fill(-1);
  /** Net distance moved over the current stuck window. */
  private readonly stuckProg = new Float32Array(MAX_WALKERS);
  /** Ticks spent in the current stuck window. */
  private readonly stuckTicks = new Uint8Array(MAX_WALKERS);

  private readonly head = new Int16Array(GW * GH).fill(-1);
  private readonly next = new Int16Array(MAX_WALKERS);

  setCount(n: number, world: World, rng: () => number): void {
    const target = Math.max(0, Math.min(this.cap, Math.round(n)));
    while (this.count < target) {
      this.spawn(this.count, world, rng);
      this.count++;
    }
    for (let i = target; i < this.count; i++) {
      this.hasFollower[i] = 0;
      this.leader[i] = -1;
    }
    this.count = target;
    for (let i = 0; i < target; i++) {
      const L = this.leader[i]!;
      if (L >= target) this.leader[i] = -1;
    }
  }

  /** Drop every walker's route and trip after the layout changes; they re-plan from where they stand. */
  invalidate(): void {
    this.wpN.fill(0);
    this.dest.fill(-1);
    this.via.fill(-1);
    this.phase.fill(0);
    this.pavedDist.fill(0);
    this.totalDist.fill(0);
    this.stuckProg.fill(0);
    this.stuckTicks.fill(0);
  }

  visible(i: number): boolean {
    return this.inside[i] === 0;
  }

  tick(world: World, pf: Pathfinder, params: Params, rng: () => number, stats: TripStats, env: Env): void {
    const n = this.count;
    const terrain = world.terrain;
    const wearCap = params.paveThreshold * 2.5;
    let budget = PATH_BUDGET_PER_TICK;

    // spatial hash of everyone currently outside
    this.head.fill(-1);
    for (let i = 0; i < n; i++) {
      if (this.inside[i]) continue;
      const b = Math.min(GH - 1, Math.floor(this.y[i]! / BUCKET)) * GW + Math.min(GW - 1, Math.floor(this.x[i]! / BUCKET));
      this.next[i] = this.head[b]!;
      this.head[b] = i;
    }

    for (let i = 0; i < n; i++) {
      const L = this.leader[i]!;
      if (L >= 0) {
        this.tickFollower(i, L, world, params, rng, wearCap);
        continue;
      }
      if (this.dwell[i]! > 0) {
        this.dwell[i]!--;
        continue;
      }
      this.inside[i] = 0;

      if (!this.open(terrain, this.x[i]!, this.y[i]!)) {
        // A building or hedge landed on them, or they somehow stepped inside one.
        if (!this.unstick(i, world, terrain)) this.respawn(i, world, rng, env);
        else this.wpN[i] = 0; // replan from the free cell
        continue;
      }

      if (this.wpN[i] === 0) {
        this.stuckTicks[i] = 0;
        this.stuckProg[i] = 0;
        if (budget <= 0) continue;
        budget--;
        if (!this.planLeg(i, world, pf, params, rng, stats, env)) this.dwell[i] = 12 + Math.floor(rng() * 20);
        continue;
      }

      // --- steer toward the current waypoint
      const pr = PERSONALITIES[this.pers[i]!]!;
      const base = (i * MAX_WP + this.wpI[i]!) * 2;
      const tx = this.wps[base]!;
      const ty = this.wps[base + 1]!;
      const dx = tx - this.x[i]!;
      const dy = ty - this.y[i]!;
      const dist = Math.hypot(dx, dy);
      const last = this.wpI[i]! >= this.wpN[i]! - 1;
      if (dist < (last ? 0.5 : 1.2)) {
        this.wpI[i]!++;
        if (this.wpI[i]! >= this.wpN[i]!) this.legDone(i, rng, stats, env);
        continue;
      }

      // People on a paved walkway stay on it; on grass they meander.
      const underfoot = terrain[Math.floor(this.y[i]!) * COLS + Math.floor(this.x[i]!)]!;
      const calm = underfoot === T.SIDEWALK || underfoot === T.PAVED ? 0.35 : 1;
      this.wobble[i] = this.wobble[i]! * (1 - WOBBLE_DECAY) + gauss(rng) * pr.noise * calm;

      // goal direction + separation from nearby people + a slight keep-right habit
      const gx0 = dx / dist;
      const gy0 = dy / dist;
      this.separation(i);
      const gx = gx0 + SEP_W * this.sepX - gy0 * 0.1;
      const gy = gy0 + SEP_W * this.sepY + gx0 * 0.1;
      const want = Math.atan2(gy, gx) + this.wobble[i]!;
      let turn = wrapAngle(want - this.heading[i]!) * TURN_GAIN;
      if (turn > TURN_MAX) turn = TURN_MAX;
      else if (turn < -TURN_MAX) turn = -TURN_MAX;
      this.heading[i] = this.heading[i]! + turn;

      const slow = last && dist < 3 ? 0.5 + dist * 0.17 : 1;
      const moved = this.advance(i, this.speed[i]! * slow * env.speedMul, world, params, wearCap, terrain, dx, dy);
      this.noteProgress(i, moved, world, pf, params, rng, stats, env);
    }
  }

  /** Move one step along the current heading with collision sliding; deposit wear. Returns distance moved. */
  private advance(
    i: number,
    step: number,
    world: World,
    params: Params,
    wearCap: number,
    terrain: Uint8Array,
    goalDx: number,
    goalDy: number,
  ): number {
    const hx = Math.cos(this.heading[i]!);
    const hy = Math.sin(this.heading[i]!);
    let nx = this.x[i]! + hx * step;
    let ny = this.y[i]! + hy * step;
    if (!this.open(terrain, nx, ny)) {
      // Slide along the wall: try the two axis-aligned components, then a small sidestep.
      if (this.open(terrain, this.x[i]! + hx * step, this.y[i]!)) {
        ny = this.y[i]!;
      } else if (this.open(terrain, this.x[i]!, this.y[i]! + hy * step)) {
        nx = this.x[i]!;
      } else {
        // Corner: try sliding slightly left or right of the blocked heading.
        const px = -hy;
        const py = hx;
        let slid = false;
        for (const s of [0.6, -0.6, 1.0, -1.0]) {
          const sx = this.x[i]! + px * s * step + hx * step * 0.2;
          const sy = this.y[i]! + py * s * step + hy * step * 0.2;
          if (this.open(terrain, sx, sy)) {
            nx = sx;
            ny = sy;
            this.heading[i] = Math.atan2(sy - this.y[i]!, sx - this.x[i]!);
            slid = true;
            break;
          }
        }
        if (!slid) {
          nx = this.x[i]!;
          ny = this.y[i]!;
          this.heading[i] = Math.atan2(goalDy, goalDx);
          this.wobble[i] = 0;
        }
      }
    }
    const moved = Math.hypot(nx - this.x[i]!, ny - this.y[i]!);
    this.x[i] = nx;
    this.y[i] = ny;
    if (moved > 0) {
      const cell = Math.floor(ny) * COLS + Math.floor(nx);
      world.deposit(nx, ny, moved * params.wearDeposit, moved, wearCap);
      this.totalDist[i]! += moved;
      if (isPavement(terrain[cell]!)) this.pavedDist[i]! += moved;
      if (cell !== this.lastCell[i]) {
        this.lastCell[i] = cell;
        const v = world.visits[cell]!;
        if (v < 65535) world.visits[cell] = v + 1;
      }
    }
    return moved;
  }

  private sepX = 0;
  private sepY = 0;

  private separation(i: number): void {
    this.sepX = 0;
    this.sepY = 0;
    const xi = this.x[i]!;
    const yi = this.y[i]!;
    const bx = Math.min(GW - 1, Math.floor(xi / BUCKET));
    const by = Math.min(GH - 1, Math.floor(yi / BUCKET));
    const myLeader = this.leader[i]!;
    for (let oy = -1; oy <= 1; oy++) {
      const gy = by + oy;
      if (gy < 0 || gy >= GH) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const gx = bx + ox;
        if (gx < 0 || gx >= GW) continue;
        for (let j = this.head[gy * GW + gx]!; j >= 0; j = this.next[j]!) {
          if (j === i) continue;
          if (j === myLeader || this.leader[j] === i) continue; // groups stay together
          const dx = xi - this.x[j]!;
          const dy = yi - this.y[j]!;
          const d2 = dx * dx + dy * dy;
          if (d2 >= SEP_R * SEP_R || d2 < 1e-6) continue;
          const d = Math.sqrt(d2);
          const k = (SEP_R - d) / SEP_R / d;
          this.sepX += dx * k;
          this.sepY += dy * k;
        }
      }
    }
  }

  private tickFollower(i: number, L: number, world: World, params: Params, rng: () => number, wearCap: number): void {
    const terrain = world.terrain;
    if (this.inside[L]) {
      this.inside[i] = 1;
      this.x[i] = this.x[L]!;
      this.y[i] = this.y[L]!;
      this.wpN[i] = 0;
      return;
    }
    const hx = Math.cos(this.heading[L]!);
    const hy = Math.sin(this.heading[L]!);
    // beside the leader, slightly behind
    const tx = this.x[L]! + -hy * this.gOff[i]! - hx * 0.4;
    const ty = this.y[L]! + hx * this.gOff[i]! - hy * 0.4;
    if (this.inside[i]) {
      this.inside[i] = 0;
      this.x[i] = tx;
      this.y[i] = ty;
      this.heading[i] = this.heading[L]!;
      if (!this.open(terrain, tx, ty)) {
        this.x[i] = this.x[L]!;
        this.y[i] = this.y[L]!;
        if (!this.open(terrain, this.x[i]!, this.y[i]!)) this.unstick(i, world, terrain);
      }
      this.lastCell[i] = -1;
    }
    const dx = tx - this.x[i]!;
    const dy = ty - this.y[i]!;
    const dist = Math.hypot(dx, dy);
    this.wobble[i] = this.wobble[i]! * (1 - WOBBLE_DECAY) + gauss(rng) * 0.02;
    if (dist < 0.25) {
      this.heading[i] = this.heading[L]!;
      return;
    }
    const want = Math.atan2(dy, dx) + this.wobble[i]!;
    let turn = wrapAngle(want - this.heading[i]!) * 0.5;
    if (turn > 0.5) turn = 0.5;
    else if (turn < -0.5) turn = -0.5;
    this.heading[i] = this.heading[i]! + turn;
    const step = Math.min(this.speed[L]! * 1.5, this.speed[L]! * (0.5 + dist * 0.5));
    this.advance(i, step, world, params, wearCap, terrain, dx, dy);
    this.pavedDist[i] = 0;
    this.totalDist[i] = 0;
  }

  /**
   * A walker of radius CLEARANCE can stand at (x, y): the disc does not overlap any
   * impassable cell (hedge, water, building, tree trunk, fence). Matches the 3D hedge
   * boxes, which sit on the same cells.
   */
  private open(terrain: Uint8Array, x: number, y: number): boolean {
    if (x < CLEARANCE || y < CLEARANCE || x >= COLS - CLEARANCE || y >= ROWS - CLEARANCE) return false;
    const r = CLEARANCE;
    const x0 = Math.floor(x - r);
    const y0 = Math.floor(y - r);
    const x1 = Math.floor(x + r);
    const y1 = Math.floor(y + r);
    for (let cy = y0; cy <= y1; cy++) {
      if (cy < 0 || cy >= ROWS) return false;
      const row = cy * COLS;
      for (let cx = x0; cx <= x1; cx++) {
        if (cx < 0 || cx >= COLS) return false;
        if (WALKABLE[terrain[row + cx]!]) continue;
        const qx = x < cx ? cx : x > cx + 1 ? cx + 1 : x;
        const qy = y < cy ? cy : y > cy + 1 ? cy + 1 : y;
        if ((qx - x) * (qx - x) + (qy - y) * (qy - y) < r * r) return false;
      }
    }
    return true;
  }

  private noteProgress(
    i: number,
    moved: number,
    world: World,
    _pf: Pathfinder,
    _params: Params,
    _rng: () => number,
    _stats: TripStats,
    _env: Env,
  ): void {
    this.stuckProg[i] = this.stuckProg[i]! + moved;
    const ticks = (this.stuckTicks[i]! + 1) & 0xff;
    this.stuckTicks[i] = ticks;
    if (ticks < 40) return; // ~4 s of walking
    const prog = this.stuckProg[i]!;
    this.stuckProg[i] = 0;
    this.stuckTicks[i] = 0;
    if (prog >= 0.7) return;
    // Little net progress: drop the current route and try to step off the wall.
    this.wpN[i] = 0;
    this.unstick(i, world, world.terrain);
  }

  /** Push a trapped walker to the nearest free cell (clearance disc fits). */
  private unstick(i: number, _world: World, terrain: Uint8Array): boolean {
    const x0 = this.x[i]!;
    const y0 = this.y[i]!;
    if (this.open(terrain, x0, y0)) return true;
    let bestX = x0;
    let bestY = y0;
    let best = Infinity;
    for (let r = 1; r <= 6; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = Math.floor(x0) + 0.5 + dx;
          const y = Math.floor(y0) + 0.5 + dy;
          if (!this.open(terrain, x, y)) continue;
          const d = dx * dx + dy * dy;
          if (d < best) {
            best = d;
            bestX = x;
            bestY = y;
          }
        }
      }
      if (best < Infinity) break;
    }
    if (best === Infinity) return false;
    this.x[i] = bestX;
    this.y[i] = bestY;
    this.heading[i] = Math.atan2(bestY - y0, bestX - x0);
    this.wobble[i] = 0;
    this.lastCell[i] = -1;
    return true;
  }

  private spawn(i: number, world: World, rng: () => number): void {
    this.hasFollower[i] = 0;
    this.leader[i] = -1;
    if (i > 0 && this.leader[i - 1] === -1 && !this.hasFollower[i - 1] && rng() < GROUP_P) {
      // stroll beside the previous walker
      this.leader[i] = i - 1;
      this.hasFollower[i - 1] = 1;
      this.pers[i] = this.pers[i - 1]!;
      this.speed[i] = this.speed[i - 1]!;
      this.gOff[i] = (rng() < 0.5 ? -1 : 1) * (1.4 + rng() * 0.5);
      this.inside[i] = 1;
      this.x[i] = this.x[i - 1]!;
      this.y[i] = this.y[i - 1]!;
      this.wobble[i] = 0;
      this.dwell[i] = 0;
      return;
    }
    let r = rng();
    let p = 0;
    for (; p < PERSONALITIES.length - 1; p++) {
      r -= PERSONALITIES[p]!.weight;
      if (r < 0) break;
    }
    this.pers[i] = p;
    this.speed[i] = PERSONALITIES[p]!.speed * (0.88 + rng() * 0.24);
    this.wobble[i] = 0;
    this.lastBld[i] = -1;
    this.respawn(i, world, rng, null);
    this.dwell[i] = Math.floor(rng() * 400); // stagger departures
    this.inside[i] = 1;
  }

  private respawn(i: number, world: World, rng: () => number, env: Env | null): void {
    const d = world.pickDoor(rng, -1, env ? env.dest : null);
    this.wpN[i] = 0;
    this.dest[i] = -1;
    this.via[i] = -1;
    this.phase[i] = 0;
    this.pavedDist[i] = 0;
    this.totalDist[i] = 0;
    this.lastCell[i] = -1;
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
  private legDone(i: number, rng: () => number, stats: TripStats, env: Env): void {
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
    // time spent indoors (or out of the park): longer when few people are about
    const a = Math.max(0.08, env.activity);
    this.dwell[i] = Math.min(30000, Math.floor((80 + rng() * 600) / Math.pow(a, 1.5)));
    this.inside[i] = 1;
  }

  private newTrip(i: number, world: World, rng: () => number, start: number, env: Env): boolean {
    for (let attempt = 0; attempt < 3; attempt++) {
      const d = world.pickDoor(rng, this.lastBld[i]!, env.dest);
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
      const x = Math.floor(mx + (rng() - 0.5) * 100);
      const y = Math.floor(my + (rng() - 0.5) * 70);
      if (x < 4 || y < 4 || x >= COLS - 4 || y >= ROWS - 4) continue;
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
    env: Env,
  ): boolean {
    const start = Math.floor(this.y[i]!) * COLS + Math.floor(this.x[i]!);
    if (this.dest[i]! < 0 && !this.newTrip(i, world, rng, start, env)) return false;

    const pr = PERSONALITIES[this.pers[i]!]!;
    pf.setProfile({
      lawn: pr.lawn,
      wearA: params.wearAttraction * pr.follow,
      socialA: params.social * pr.follow,
      mudA: MUD_COST * pr.mud,
    });

    let target = this.phase[i] === 0 && this.via[i]! >= 0 ? this.via[i]! : this.dest[i]!;
    let path = pf.find(world, start, target);
    if (!path && target !== this.dest[i]) {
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
      this.legDone(i, rng, stats, env);
      return true;
    }

    const off = i * MAX_WP * 2;
    const n = pf.smooth(world, path, pr.tol, this.wps, off, MAX_WP);
    // jitter intermediate waypoints so everyone doesn't thread the same point,
    // but never into (or through) a hedge
    for (let k = 1; k < n - 1; k++) {
      const ox = this.wps[off + k * 2]!;
      const oy = this.wps[off + k * 2 + 1]!;
      for (let t = 0; t < 6; t++) {
        const jx = ox + (rng() - 0.5) * 0.9;
        const jy = oy + (rng() - 0.5) * 0.9;
        if (pf.clearAt(world, jx, jy)) {
          this.wps[off + k * 2] = jx;
          this.wps[off + k * 2 + 1] = jy;
          break;
        }
      }
    }
    this.wpN[i] = n;
    this.wpI[i] = 1;
    if (this.totalDist[i] === 0 && this.phase[i] !== 0) {
      this.heading[i] = Math.atan2(this.wps[off + 3]! - this.y[i]!, this.wps[off + 2]! - this.x[i]!);
    }
    return true;
  }
}
