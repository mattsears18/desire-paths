import { BASE_COST, CELL_COUNT, COLS, ROWS, TERRAIN_COUNT, T, WALKABLE } from "./config";
import { MinHeap } from "./heap";
import type { World } from "./world";

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const STEP = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

/** Footfall/wear can discount a cell, but never below this share of its base cost. */
const DISCOUNT_FLOOR = 0.3;
const LOOKAHEAD = 200; // max path cells considered per smoothing step
const MAX_SMOOTH = 4096;
const CLEARANCE = 0.48; // walker radius in cells (~0.24 m); under 0.5 so the cell beside a hedge stays walkable
const HEURISTIC = 0.62; // per-cell lower-ish bound; slightly optimistic is fine, paths get smoothed anyway

export interface Profile {
  lawn: number; // multiplier on grass/trampled cost
  wearA: number; // wear attraction
  socialA: number; // footfall attraction
  mudA: number; // extra cost per unit of mud
}

export class Pathfinder {
  private readonly g = new Float32Array(CELL_COUNT);
  private readonly came = new Int32Array(CELL_COUNT);
  private readonly mark = new Uint32Array(CELL_COUNT); // low bit set = expanded
  private stamp = 2;
  private readonly heap = new MinHeap(8192);
  private readonly tbl = new Float32Array(TERRAIN_COUNT);
  private readonly cum = new Float32Array(MAX_SMOOTH);
  private wearA = 0;
  private socialA = 0;
  private mudA = 0;
  expansions = 0; // last A* size, for diagnostics

  setProfile(p: Profile): void {
    for (let t = 0; t < TERRAIN_COUNT; t++) this.tbl[t] = BASE_COST[t]!;
    this.tbl[T.GRASS] = BASE_COST[T.GRASS]! * p.lawn;
    this.tbl[T.TRAMPLED] = BASE_COST[T.TRAMPLED]! * (1 + (p.lawn - 1) * 0.5);
    this.wearA = p.wearA;
    this.socialA = p.socialA;
    this.mudA = p.mudA;
  }

  /** Cost of stepping onto cell i under the current profile. */
  cost(world: World, i: number): number {
    const b = this.tbl[world.terrain[i]!]!;
    if (b === Infinity) return Infinity;
    let d = 1 / (1 + this.wearA * world.wear[i]! + this.socialA * world.presence[i]!);
    if (d < DISCOUNT_FLOOR) d = DISCOUNT_FLOOR;
    return b * d * (1 + this.mudA * world.mud[i]!);
  }

  /**
   * 8-directional A* on the grid with a binary heap. Cell cost is its terrain base cost,
   * discounted by accumulated wear and by recent footfall, so busy ground attracts more traffic.
   */
  find(world: World, start: number, goal: number): Int32Array | null {
    if (start === goal) return new Int32Array([start]);
    const terrain = world.terrain;
    if (!WALKABLE[terrain[start]!] || !WALKABLE[terrain[goal]!]) return null;

    let stamp = this.stamp + 2;
    if (stamp >= 0xfffffff0) {
      this.mark.fill(0);
      stamp = 2;
    }
    this.stamp = stamp;

    const g = this.g;
    const came = this.came;
    const mark = this.mark;
    const heap = this.heap;
    const tbl = this.tbl;
    const wear = world.wear;
    const presence = world.presence;
    const wearA = this.wearA;
    const socialA = this.socialA;
    const hw = HEURISTIC;
    const mud = world.mud;
    const mudA = this.mudA;

    const gx = goal % COLS;
    const gy = (goal / COLS) | 0;
    const h = (i: number): number => {
      const dx = Math.abs((i % COLS) - gx);
      const dy = Math.abs(((i / COLS) | 0) - gy);
      return (dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy)) * hw;
    };

    g[start] = 0;
    came[start] = -1;
    mark[start] = stamp;
    heap.clear();
    heap.push(h(start), start);

    let found = false;
    let expanded = 0;
    while (heap.size > 0) {
      const cur = heap.pop();
      if (cur === goal) {
        found = true;
        break;
      }
      if (mark[cur] === stamp + 1) continue; // already expanded
      mark[cur] = stamp + 1;
      expanded++;

      const cx = cur % COLS;
      const cy = (cur / COLS) | 0;
      const gc = g[cur]!;
      for (let n = 0; n < 8; n++) {
        const nx = cx + DX[n]!;
        const ny = cy + DY[n]!;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * COLS + nx;
        const base = tbl[terrain[ni]!]!;
        if (base === Infinity) continue;
        if (n >= 4 && (!WALKABLE[terrain[cy * COLS + nx]!] || !WALKABLE[terrain[ny * COLS + cx]!])) continue;
        let d = 1 / (1 + wearA * wear[ni]! + socialA * presence[ni]!);
        if (d < DISCOUNT_FLOOR) d = DISCOUNT_FLOOR;
        const tentative = gc + base * d * (1 + mudA * mud[ni]!) * STEP[n]!;
        const m = mark[ni]!;
        if (m === stamp + 1) continue;
        if (m === stamp && tentative >= g[ni]!) continue;
        g[ni] = tentative;
        came[ni] = cur;
        mark[ni] = stamp;
        heap.push(tentative + h(ni), ni);
      }
    }
    this.expansions = expanded;
    if (!found) return null;

    let len = 1;
    for (let c = goal; c !== start; c = came[c]!) len++;
    const path = new Int32Array(len);
    let c = goal;
    for (let k = len - 1; k >= 0; k--) {
      path[k] = c;
      c = came[c]!;
    }
    return path;
  }

  /**
   * String-pulling: replace runs of grid steps with straight any-angle segments whenever the
   * segment has clearance and isn't much costlier than the path it replaces. `tol` is the
   * personality's shortcut appetite (1 = only if no costlier, higher = cuts across lawn).
   * Writes cell-centre waypoints to out[off..] and returns how many were written.
   */
  smooth(world: World, path: Int32Array, tol: number, out: Float32Array, off: number, maxPts: number): number {
    const n = path.length;
    const pts: number[] = [];
    const center = (c: number): void => {
      pts.push((c % COLS) + 0.5, ((c / COLS) | 0) + 0.5);
    };
    center(path[0]!);
    if (n > 1 && n <= MAX_SMOOTH) {
      const cum = this.cum;
      cum[0] = 0;
      for (let k = 1; k < n; k++) {
        const a = path[k - 1]!;
        const b = path[k]!;
        const diag = a % COLS !== b % COLS && ((a / COLS) | 0) !== ((b / COLS) | 0);
        cum[k] = cum[k - 1]! + this.cost(world, b) * (diag ? Math.SQRT2 : 1);
      }
      let i = 0;
      while (i < n - 1) {
        let best = i + 1;
        let fails = 0;
        const jmax = Math.min(n - 1, i + LOOKAHEAD);
        for (let j = i + 2; j <= jmax; j++) {
          if (this.lineOk(world, path[i]!, path[j]!, tol * (cum[j]! - cum[i]!) + 0.02)) {
            best = j;
            fails = 0;
          } else if (++fails >= 10) break;
        }
        center(path[best]!);
        i = best;
      }
    } else {
      for (let k = 1; k < n; k += 3) center(path[k]!);
      center(path[n - 1]!);
    }

    let count = pts.length / 2;
    if (count > maxPts) {
      // Rare: keep evenly spaced waypoints plus the final one.
      const keep = maxPts - 1;
      for (let k = 0; k < keep; k++) {
        const s = Math.floor((k * (count - 1)) / keep);
        out[off + k * 2] = pts[s * 2]!;
        out[off + k * 2 + 1] = pts[s * 2 + 1]!;
      }
      out[off + keep * 2] = pts[(count - 1) * 2]!;
      out[off + keep * 2 + 1] = pts[(count - 1) * 2 + 1]!;
      return maxPts;
    }
    for (let k = 0; k < pts.length; k++) out[off + k] = pts[k]!;
    count = pts.length / 2;
    return count;
  }

  /** Is the straight line between two cell centres walkable with clearance and within the cost limit? */
  lineOk(world: World, a: number, b: number, limit: number): boolean {
    return this.segmentClear(world, (a % COLS) + 0.5, ((a / COLS) | 0) + 0.5, (b % COLS) + 0.5, ((b / COLS) | 0) + 0.5, limit);
  }

  /**
   * Walk a segment in 0.25-cell steps and reject it if any sample's clearance disc
   * (radius CLEARANCE) overlaps an impassable cell, or if the accumulated cost exceeds `limit`.
   * Pass Infinity as the limit to skip the cost check (used by steering).
   */
  segmentClear(world: World, ax: number, ay: number, bx: number, by: number, limit: number, radius = CLEARANCE): boolean {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return this.clearAt(world, ax, ay, radius);
    const steps = Math.max(1, Math.ceil(len / 0.25));
    const seg = len / steps;
    let cost = 0;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const px = ax + dx * t;
      const py = ay + dy * t;
      if (!this.clearAt(world, px, py, radius)) return false;
      if (limit < Infinity) {
        const ci = (py | 0) * COLS + (px | 0);
        if (ci < 0 || ci >= CELL_COUNT) return false;
        cost += this.cost(world, ci) * seg;
        if (cost > limit) return false;
      }
    }
    return true;
  }

  /** Is a disc of radius CLEARANCE around (x, y) free of impassable cells? */
  clearAt(world: World, x: number, y: number, radius = CLEARANCE): boolean {
    const terrain = world.terrain;
    const r = radius;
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
        // closest point of the cell square [cx,cx+1]×[cy,cy+1] to (x,y)
        const qx = x < cx ? cx : x > cx + 1 ? cx + 1 : x;
        const qy = y < cy ? cy : y > cy + 1 ? cy + 1 : y;
        if ((qx - x) * (qx - x) + (qy - y) * (qy - y) < r * r) return false;
      }
    }
    return true;
  }
}

export { CLEARANCE };

