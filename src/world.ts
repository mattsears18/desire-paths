import {
  BASE_COST,
  CELL_COUNT,
  COLS,
  PLACE_BUILDING_H,
  PLACE_BUILDING_W,
  ROWS,
  T,
  isWalkable,
} from "./config";
import { mulberry32 } from "./rng";

export interface Building {
  x: number;
  y: number;
  w: number;
  h: number;
  door: number;
}

export class World {
  readonly cols = COLS;
  readonly rows = ROWS;
  readonly terrain = new Uint8Array(CELL_COUNT);
  readonly wear = new Float32Array(CELL_COUNT);
  /** Per-cell visual noise, not used by the simulation. */
  readonly shade = new Float32Array(CELL_COUNT);
  buildings: Building[] = [];
  doors: number[] = [];
  seed: number;
  private rng: () => number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.generate();
  }

  idx(x: number, y: number): number {
    return y * this.cols + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.cols && y < this.rows;
  }

  walkableAt(x: number, y: number): boolean {
    return this.inBounds(x, y) && isWalkable(this.terrain[this.idx(x, y)]!);
  }

  generate(): void {
    this.terrain.fill(T.GRASS);
    this.wear.fill(0);
    this.buildings = [];
    this.doors = [];
    this.rng = mulberry32(this.seed);

    for (let i = 0; i < CELL_COUNT; i++) {
      this.shade[i] = this.rng() * 0.22 - 0.08;
    }

    this.placePond();
    this.placeHedges();

    const target = 6 + Math.floor(this.rng() * 3);
    let attempts = 0;
    while (this.buildings.length < target && attempts < 200) {
      attempts++;
      const w = 5 + Math.floor(this.rng() * 5);
      const h = 4 + Math.floor(this.rng() * 4);
      const x = 4 + Math.floor(this.rng() * (this.cols - w - 8));
      const y = 4 + Math.floor(this.rng() * (this.rows - h - 8));
      this.tryPlaceBuilding(x, y, w, h);
    }

    this.repairConnectivity();
    this.syncDoors();
  }

  tryPlaceBuilding(x: number, y: number, w: number, h: number): boolean {
    if (x < 1 || y < 1 || x + w >= this.cols - 1 || y + h >= this.rows - 1) {
      return false;
    }
    // Keep a one-cell pad around the footprint so doors stay walkable.
    for (let yy = y - 2; yy < y + h + 2; yy++) {
      for (let xx = x - 2; xx < x + w + 2; xx++) {
        if (!this.inBounds(xx, yy)) return false;
        const t = this.terrain[this.idx(xx, yy)]!;
        if (t === T.BUILDING || t === T.WATER) return false;
      }
    }

    const door = this.pickDoor(x, y, w, h);
    if (door < 0) return false;

    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const i = this.idx(xx, yy);
        this.terrain[i] = T.BUILDING;
        this.wear[i] = 0;
      }
    }

    this.buildings.push({ x, y, w, h, door });
    this.syncDoors();
    return true;
  }

  placeBuildingAt(cx: number, cy: number): boolean {
    const w = PLACE_BUILDING_W;
    const h = PLACE_BUILDING_H;
    const x = Math.max(1, Math.min(this.cols - w - 2, cx - Math.floor(w / 2)));
    const y = Math.max(1, Math.min(this.rows - h - 2, cy - Math.floor(h / 2)));
    return this.tryPlaceBuilding(x, y, w, h);
  }

  placeHedgeAt(cx: number, cy: number): boolean {
    const horiz = this.lineClear(cx - 3, cy, cx + 3, cy);
    const vert = this.lineClear(cx, cy - 3, cx, cy + 3);
    if (horiz || (!vert && this.inBounds(cx, cy))) {
      return this.paintHedgeLine(cx - 3, cy, cx + 3, cy) > 0;
    }
    return this.paintHedgeLine(cx, cy - 3, cx, cy + 3) > 0;
  }

  /** Right-click: remove a building, or brush away hedge/water/worn path. */
  removeAt(cx: number, cy: number): boolean {
    if (!this.inBounds(cx, cy)) return false;
    const i = this.idx(cx, cy);
    const t = this.terrain[i]!;
    if (t === T.BUILDING) {
      const b = this.buildings.find(
        (b) => cx >= b.x && cy >= b.y && cx < b.x + b.w && cy < b.y + b.h,
      );
      if (!b) return false;
      for (let yy = b.y; yy < b.y + b.h; yy++) {
        for (let xx = b.x; xx < b.x + b.w; xx++) {
          const j = this.idx(xx, yy);
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
        }
      }
      this.buildings = this.buildings.filter((x) => x !== b);
      this.syncDoors();
      return true;
    }

    let changed = false;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (!this.inBounds(x, y)) continue;
        const j = this.idx(x, y);
        const tj = this.terrain[j]!;
        if (tj === T.HEDGE || tj === T.WATER || tj === T.DIRT || tj === T.PAVED) {
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
          changed = true;
        } else if (tj === T.GRASS && this.wear[j]! > 0) {
          this.wear[j] = 0;
          changed = true;
        }
      }
    }
    return changed;
  }

  stepCost(i: number, attraction: number, paveThreshold: number): number {
    const t = this.terrain[i]!;
    const base = BASE_COST[t]!;
    if (!Number.isFinite(base)) return Infinity;
    const w = Math.min(this.wear[i]!, paveThreshold * 1.5);
    return base / (1 + w * attraction);
  }

  private pickDoor(x: number, y: number, w: number, h: number): number {
    const midX = x + Math.floor(w / 2);
    const midY = y + Math.floor(h / 2);
    const parkCx = (this.cols - 1) / 2;
    const parkCy = (this.rows - 1) / 2;
    const candidates: { x: number; y: number; score: number }[] = [
      { x: midX, y: y - 1, score: 0 },
      { x: midX, y: y + h, score: 0 },
      { x: x - 1, y: midY, score: 0 },
      { x: x + w, y: midY, score: 0 },
    ];
    for (const c of candidates) {
      if (!this.walkableAt(c.x, c.y)) {
        c.score = -1e9;
        continue;
      }
      // Prefer doors that face the park center and sit on open grass.
      const inward = -(Math.abs(c.x - parkCx) + Math.abs(c.y - parkCy));
      let open = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (this.walkableAt(c.x + dx, c.y + dy)) open++;
        }
      }
      c.score = inward + open * 2;
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0]!;
    if (best.score < -1e8) return -1;
    return this.idx(best.x, best.y);
  }

  private placePond(): void {
    const cx = 50 + Math.floor(this.rng() * (this.cols - 100));
    const cy = 32 + Math.floor(this.rng() * (this.rows - 64));
    const rx = 11 + Math.floor(this.rng() * 7);
    const ry = 8 + Math.floor(this.rng() * 6);
    const blobs = 3 + Math.floor(this.rng() * 3);
    const centers: { cx: number; cy: number; rx: number; ry: number }[] = [
      { cx, cy, rx, ry },
    ];
    for (let i = 1; i < blobs; i++) {
      centers.push({
        cx: cx + (this.rng() - 0.5) * rx * 1.5,
        cy: cy + (this.rng() - 0.5) * ry * 1.5,
        rx: rx * (0.35 + this.rng() * 0.5),
        ry: ry * (0.35 + this.rng() * 0.5),
      });
    }
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        let v = 0;
        for (const b of centers) {
          const dx = (x - b.cx) / b.rx;
          const dy = (y - b.cy) / b.ry;
          v += 1 / (dx * dx + dy * dy + 0.18);
        }
        if (v > 2.05) this.terrain[this.idx(x, y)] = T.WATER;
      }
    }
  }

  private placeHedges(): void {
    const count = 2 + Math.floor(this.rng() * 2);
    for (let i = 0; i < count; i++) {
      const len = 12 + Math.floor(this.rng() * 16);
      const horizontal = this.rng() < 0.55;
      const x0 = 12 + Math.floor(this.rng() * (this.cols - 24));
      const y0 = 12 + Math.floor(this.rng() * (this.rows - 24));
      if (horizontal) {
        const x1 = Math.max(8, Math.min(this.cols - 9, x0 + (this.rng() < 0.5 ? len : -len)));
        this.paintHedgeLine(x0, y0, x1, y0);
        if (this.rng() < 0.45) {
          const y1 = Math.max(8, Math.min(this.rows - 9, y0 + (this.rng() < 0.5 ? 8 : -8)));
          this.paintHedgeLine(x1, y0, x1, y1);
        }
      } else {
        const y1 = Math.max(8, Math.min(this.rows - 9, y0 + (this.rng() < 0.5 ? len : -len)));
        this.paintHedgeLine(x0, y0, x0, y1);
      }
    }
  }

  private paintHedgeLine(x0: number, y0: number, x1: number, y1: number): number {
    const cells = bresenham(x0, y0, x1, y1);
    let painted = 0;
    for (const [x, y] of cells) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > 1) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (!this.inBounds(xx, yy)) continue;
          const i = this.idx(xx, yy);
          const t = this.terrain[i]!;
          if (t === T.GRASS || t === T.DIRT || t === T.PAVED) {
            this.terrain[i] = T.HEDGE;
            this.wear[i] = 0;
            painted++;
          }
        }
      }
    }
    return painted;
  }

  private lineClear(x0: number, y0: number, x1: number, y1: number): boolean {
    for (const [x, y] of bresenham(x0, y0, x1, y1)) {
      if (!this.inBounds(x, y)) return false;
      const t = this.terrain[this.idx(x, y)]!;
      if (t === T.BUILDING || t === T.WATER) return false;
    }
    return true;
  }

  private syncDoors(): void {
    this.doors = this.buildings.map((b) => b.door);
  }

  /**
   * If a hedge or pond split the park, punch grass gaps so every door
   * can reach every other door.
   */
  private repairConnectivity(): void {
    if (this.buildings.length === 0) return;
    const start = this.doors[0] ?? this.buildings[0]!.door;
    for (let pass = 0; pass < 40; pass++) {
      const reachable = this.flood(start);
      let blocked: number | null = null;
      for (const b of this.buildings) {
        if (!reachable[b.door]) {
          blocked = b.door;
          break;
        }
      }
      if (blocked == null) return;
      const target = blocked;
      // Carve a straight grass corridor toward the unreachable door.
      const sx = start % this.cols;
      const sy = Math.floor(start / this.cols);
      const tx = target % this.cols;
      const ty = Math.floor(target / this.cols);
      for (const [x, y] of bresenham(sx, sy, tx, ty)) {
        const i = this.idx(x, y);
        const t = this.terrain[i]!;
        if (t === T.WATER || t === T.HEDGE) {
          this.terrain[i] = T.GRASS;
        }
      }
    }
  }

  private flood(start: number): Uint8Array {
    const seen = new Uint8Array(CELL_COUNT);
    const q = new Int32Array(CELL_COUNT);
    let head = 0;
    let tail = 0;
    if (!isWalkable(this.terrain[start]!)) return seen;
    q[tail++] = start;
    seen[start] = 1;
    const cols = this.cols;
    const rows = this.rows;
    const terrain = this.terrain;
    while (head < tail) {
      const i = q[head++]!;
      const x = i % cols;
      const y = (i / cols) | 0;
      tryEnqueue(i - 1, x > 0);
      tryEnqueue(i + 1, x + 1 < cols);
      tryEnqueue(i - cols, y > 0);
      tryEnqueue(i + cols, y + 1 < rows);
    }
    return seen;

    function tryEnqueue(j: number, ok: boolean): void {
      if (!ok || seen[j]) return;
      if (!isWalkable(terrain[j]!)) return;
      seen[j] = 1;
      q[tail++] = j;
    }
  }
}

function bresenham(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const pts: [number, number][] = [];
  let x = Math.round(x0);
  let y = Math.round(y0);
  const xEnd = Math.round(x1);
  const yEnd = Math.round(y1);
  const dx = Math.abs(xEnd - x);
  const dy = Math.abs(yEnd - y);
  const sx = x < xEnd ? 1 : -1;
  const sy = y < yEnd ? 1 : -1;
  let err = dx - dy;
  while (true) {
    pts.push([x, y]);
    if (x === xEnd && y === yEnd) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
  return pts;
}
