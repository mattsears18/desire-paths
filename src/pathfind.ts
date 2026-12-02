import { CELL_COUNT, COLS, ROWS, isWalkable } from "./config";
import { MinHeap } from "./heap";
import type { World } from "./world";

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const STEP = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

export class Pathfinder {
  private readonly g = new Float32Array(CELL_COUNT);
  private readonly came = new Int32Array(CELL_COUNT);
  private readonly closed = new Uint32Array(CELL_COUNT);
  private stamp = 1;
  private readonly heap = new MinHeap(8192);

  /**
   * 8-directional A* on the world grid. Returns cell indices from start to goal,
   * or null if no path exists. Step cost is terrain base cost discounted by wear.
   */
  find(
    world: World,
    start: number,
    goal: number,
    attraction: number,
    paveThreshold: number,
  ): Int32Array | null {
    if (start === goal) return new Int32Array([start]);
    if (!isWalkable(world.terrain[start]!) || !isWalkable(world.terrain[goal]!)) {
      return null;
    }

    let stamp = this.stamp + 1;
    if (stamp >= 0xfffffff0) {
      this.closed.fill(0);
      stamp = 1;
    }
    this.stamp = stamp;

    const g = this.g;
    const came = this.came;
    const closed = this.closed;
    const heap = this.heap;
    const terrain = world.terrain;
    const cols = COLS;

    g[start] = 0;
    came[start] = -1;
    closed[start] = stamp; // "opened" mark: even = open, we just use stamp for seen
    // Use stamp for "seen/initialized", stamp+offset not needed — we set g only when seen.
    // Revisit: we need to know if g is valid. Mark seen with stamp when first touched.
    heap.clear();
    heap.push(heuristic(start, goal, minCost(attraction, paveThreshold)), start);
    closed[start] = stamp;

    const minC = minCost(attraction, paveThreshold);
    let found = false;
    const limit = CELL_COUNT;

    for (let iter = 0; iter < limit && heap.size > 0; iter++) {
      const current = heap.pop();
      if (current === goal) {
        found = true;
        break;
      }
      // Skip stale heap entries: a better g was already found and expanded.
      // We mark expanded with stamp | 0x80000000.
      if ((closed[current]! & 0x80000000) !== 0) continue;
      closed[current] = stamp | 0x80000000;

      const cx = current % cols;
      const cy = (current / cols) | 0;
      const gCur = g[current]!;

      for (let n = 0; n < 8; n++) {
        const nx = cx + DX[n]!;
        const ny = cy + DY[n]!;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * cols + nx;
        if (!isWalkable(terrain[ni]!)) continue;
        // Don't cut corners through solid cells.
        if (n >= 4) {
          if (!isWalkable(terrain[cy * cols + nx]!) || !isWalkable(terrain[ny * cols + cx]!)) {
            continue;
          }
        }
        const step = world.stepCost(ni, attraction, paveThreshold) * STEP[n]!;
        if (!Number.isFinite(step)) continue;
        const tentative = gCur + step;
        const seen = (closed[ni]! & 0x7fffffff) === stamp;
        if (seen && tentative >= g[ni]!) continue;
        g[ni] = tentative;
        came[ni] = current;
        closed[ni] = stamp; // open, not yet expanded
        heap.push(tentative + heuristic(ni, goal, minC), ni);
      }
    }

    if (!found) return null;
    return reconstruct(came, start, goal);
  }
}

function minCost(attraction: number, paveThreshold: number): number {
  return 1 / (1 + paveThreshold * 1.5 * attraction);
}

function heuristic(i: number, goal: number, minC: number): number {
  const ax = i % COLS;
  const ay = (i / COLS) | 0;
  const bx = goal % COLS;
  const by = (goal / COLS) | 0;
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return (dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy)) * minC;
}

function reconstruct(came: Int32Array, start: number, goal: number): Int32Array {
  let len = 1;
  for (let c = goal; c !== start; c = came[c]!) {
    if (c < 0) return new Int32Array([start]);
    len++;
    if (len > CELL_COUNT) return new Int32Array([start]);
  }
  const path = new Int32Array(len);
  let c = goal;
  for (let i = len - 1; i >= 0; i--) {
    path[i] = c;
    if (c === start) break;
    c = came[c]!;
  }
  return path;
}
