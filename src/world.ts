import {
  CELL_COUNT,
  COLS,
  PLACE_BUILDING_H,
  PLACE_BUILDING_W,
  ROWS,
  T,
  isWalkable,
} from "./config";
import { mulberry32 } from "./rng";

/** side: 0 = door sits above the building, 1 = below, 2 = left, 3 = right. */
export interface Door {
  cell: number;
  side: number;
}

export interface Building {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  doors: Door[];
  pop: number; // popularity: how often walkers head here
}

/** Result of an edit: 0 nothing changed, 1 cosmetic/cost-only, 2 layout changed (walkers must re-plan). */
export type EditResult = 0 | 1 | 2;

export class World {
  readonly cols = COLS;
  readonly rows = ROWS;
  readonly terrain = new Uint8Array(CELL_COUNT);
  readonly wear = new Float32Array(CELL_COUNT);
  /** Short-lived footfall; decays quickly. */
  readonly presence = new Float32Array(CELL_COUNT);
  /** Static per-cell visual noise. */
  readonly shade = new Float32Array(CELL_COUNT);
  readonly doorMask = new Uint8Array(CELL_COUNT);
  buildings: Building[] = [];
  doorCells: number[] = [];
  doorSides: number[] = [];
  doorBld: number[] = [];
  private doorW: number[] = [];
  private doorTotalW = 0;
  sidewalkCount = 0;
  /** Bumped whenever obstacles/buildings/doors change; the renderer caches on it. */
  structVersion = 0;
  seed: number;
  private rng: () => number;
  private nextId = 1;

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
    this.presence.fill(0);
    this.buildings = [];
    this.nextId = 1;
    this.rng = mulberry32(this.seed);

    for (let i = 0; i < CELL_COUNT; i++) {
      this.shade[i] = this.rng() * 0.2 - 0.08;
    }

    this.placePond();
    this.placeHedges();

    const target = 6 + Math.floor(this.rng() * 3);
    let attempts = 0;
    while (this.buildings.length < target && attempts < 400) {
      attempts++;
      const w = 5 + Math.floor(this.rng() * 5);
      const h = 4 + Math.floor(this.rng() * 4);
      const x = 6 + Math.floor(this.rng() * (this.cols - w - 12));
      const y = 6 + Math.floor(this.rng() * (this.rows - h - 12));
      const cx = x + w / 2;
      const cy = y + h / 2;
      let tooClose = false;
      for (const b of this.buildings) {
        const dx = b.x + b.w / 2 - cx;
        const dy = b.y + b.h / 2 - cy;
        if (dx * dx + dy * dy < 34 * 34) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      this.tryPlaceBuilding(x, y, w, h, true, 0.6 + this.rng() * 1.8);
    }

    this.syncDoors();
    this.repairConnectivity();
    this.recountSidewalk();
    this.structVersion++;
  }

  tryPlaceBuilding(
    x: number,
    y: number,
    w: number,
    h: number,
    strict: boolean,
    pop: number,
  ): boolean {
    if (x < 1 || y < 1 || x + w >= this.cols - 1 || y + h >= this.rows - 1) return false;
    for (let yy = y - 2; yy < y + h + 2; yy++) {
      for (let xx = x - 2; xx < x + w + 2; xx++) {
        if (!this.inBounds(xx, yy)) return false;
        const t = this.terrain[this.idx(xx, yy)]!;
        if (t === T.BUILDING || t === T.WATER) return false;
        if (strict && t === T.HEDGE) return false;
      }
    }
    // Doors are chosen against the terrain as it is before the footprint is stamped.
    const doors = this.chooseDoors(x, y, w, h);
    if (doors.length === 0) return false;

    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const i = this.idx(xx, yy);
        this.terrain[i] = T.BUILDING;
        this.wear[i] = 0;
        this.presence[i] = 0;
      }
    }
    this.buildings.push({ id: this.nextId++, x, y, w, h, doors, pop });
    this.syncDoors();
    this.recountSidewalk();
    this.structVersion++;
    return true;
  }

  placeBuildingAt(cx: number, cy: number): boolean {
    const w = PLACE_BUILDING_W;
    const h = PLACE_BUILDING_H;
    const x = Math.max(1, Math.min(this.cols - w - 2, cx - Math.floor(w / 2)));
    const y = Math.max(1, Math.min(this.rows - h - 2, cy - Math.floor(h / 2)));
    return this.tryPlaceBuilding(x, y, w, h, false, 1.2);
  }

  placeHedgeAt(cx: number, cy: number): boolean {
    const horiz = this.lineClear(cx - 4, cy, cx + 4, cy);
    const ok = horiz
      ? this.paintHedgeLine(cx - 4, cy, cx + 4, cy)
      : this.paintHedgeLine(cx, cy - 4, cx, cy + 4);
    if (ok > 0) this.structVersion++;
    return ok > 0;
  }

  /** Right-click: remove a building, or brush away hedge/water/worn ground in a 3x3 patch. */
  removeAt(cx: number, cy: number): EditResult {
    if (!this.inBounds(cx, cy)) return 0;
    const i = this.idx(cx, cy);
    if (this.terrain[i] === T.BUILDING) {
      const b = this.buildings.find(
        (b) => cx >= b.x && cy >= b.y && cx < b.x + b.w && cy < b.y + b.h,
      );
      if (!b) return 0;
      for (let yy = b.y; yy < b.y + b.h; yy++) {
        for (let xx = b.x; xx < b.x + b.w; xx++) {
          const j = this.idx(xx, yy);
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
        }
      }
      this.buildings = this.buildings.filter((x) => x !== b);
      this.syncDoors();
      this.structVersion++;
      return 2;
    }

    let result: EditResult = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (!this.inBounds(x, y)) continue;
        const j = this.idx(x, y);
        const tj = this.terrain[j]!;
        if (tj === T.HEDGE || tj === T.WATER) {
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
          result = 2;
        } else if (tj !== T.BUILDING && (tj !== T.GRASS || this.wear[j]! > 0)) {
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
          this.presence[j] = 0;
          if (result === 0) result = 1;
        }
      }
    }
    if (result > 0) {
      this.recountSidewalk();
      if (result === 2) this.structVersion++;
    }
    return result;
  }

  /** Pave brush. Returns 1 placed, 0 nothing to do, -1 out of budget. */
  paintSidewalk(cx: number, cy: number, budget: number): number {
    if (!this.inBounds(cx, cy)) return 0;
    const i = this.idx(cx, cy);
    const t = this.terrain[i]!;
    if (t === T.SIDEWALK || !isWalkable(t)) return 0;
    if (this.sidewalkCount >= budget) return -1;
    this.terrain[i] = T.SIDEWALK;
    this.sidewalkCount++;
    return 1;
  }

  eraseSidewalk(cx: number, cy: number): boolean {
    if (!this.inBounds(cx, cy)) return false;
    const i = this.idx(cx, cy);
    if (this.terrain[i] !== T.SIDEWALK) return false;
    this.terrain[i] = T.GRASS;
    this.wear[i] = 0;
    this.presence[i] = 0;
    this.sidewalkCount--;
    return true;
  }

  /** Spread a footprint of wear + presence over a 3x3 patch centred on (x, y). */
  deposit(x: number, y: number, wearAmt: number, presAmt: number, cap: number): void {
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cols = this.cols;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= this.rows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = cx + dx;
        if (xx < 0 || xx >= cols) continue;
        const j = yy * cols + xx;
        if (!isWalkable(this.terrain[j]!)) continue;
        const k = dx === 0 && dy === 0 ? 0.3 : dx === 0 || dy === 0 ? 0.125 : 0.05;
        const w = this.wear[j]! + wearAmt * k;
        this.wear[j] = w > cap ? cap : w;
        this.presence[j]! += presAmt * k;
      }
    }
  }

  /** Index of a weighted-random door not belonging to `avoidBld`, or -1. */
  pickDoor(rng: () => number, avoidBld: number): number {
    const n = this.doorCells.length;
    if (n === 0) return -1;
    for (let k = 0; k < 12; k++) {
      let r = rng() * this.doorTotalW;
      let j = 0;
      while (j < n - 1 && r > this.doorW[j]!) {
        r -= this.doorW[j]!;
        j++;
      }
      if (this.doorBld[j] !== avoidBld) return j;
    }
    for (let j = 0; j < n; j++) if (this.doorBld[j] !== avoidBld) return j;
    return -1;
  }

  private recountSidewalk(): void {
    let n = 0;
    for (let i = 0; i < CELL_COUNT; i++) if (this.terrain[i] === T.SIDEWALK) n++;
    this.sidewalkCount = n;
  }

  private chooseDoors(x: number, y: number, w: number, h: number): Door[] {
    const parkCx = (this.cols - 1) / 2;
    const parkCy = (this.rows - 1) / 2;
    const cands: { cell: number; side: number; score: number }[] = [];
    for (let side = 0; side < 4; side++) {
      const horizontal = side < 2;
      const len = horizontal ? w : h;
      const off = len >= 3 ? 1 + Math.floor(this.rng() * (len - 2)) : Math.floor(len / 2);
      let dx = 0;
      let dy = 0;
      if (side === 0) { dx = x + off; dy = y - 1; }
      else if (side === 1) { dx = x + off; dy = y + h; }
      else if (side === 2) { dx = x - 1; dy = y + off; }
      else { dx = x + w; dy = y + off; }
      if (!this.walkableAt(dx, dy)) continue;
      let open = 0;
      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) if (this.walkableAt(dx + ox, dy + oy)) open++;
      }
      const inward = -(Math.abs(dx - parkCx) / this.cols + Math.abs(dy - parkCy) / this.rows);
      cands.push({ cell: this.idx(dx, dy), side, score: open + inward * 6 + this.rng() * 5 });
    }
    cands.sort((a, b) => b.score - a.score);
    const out: Door[] = [];
    if (cands[0]) out.push({ cell: cands[0].cell, side: cands[0].side });
    const second = cands.find((c) => c.side !== cands[0]?.side);
    if (second) out.push({ cell: second.cell, side: second.side });
    return out;
  }

  private syncDoors(): void {
    this.doorCells = [];
    this.doorSides = [];
    this.doorBld = [];
    this.doorW = [];
    this.doorMask.fill(0);
    this.doorTotalW = 0;
    for (const b of this.buildings) {
      const w = b.pop / Math.max(1, b.doors.length);
      for (const d of b.doors) {
        this.doorCells.push(d.cell);
        this.doorSides.push(d.side);
        this.doorBld.push(b.id);
        this.doorW.push(w);
        this.doorTotalW += w;
        this.doorMask[d.cell] = 1;
      }
    }
  }

  private placePond(): void {
    const cx = 50 + Math.floor(this.rng() * (this.cols - 100));
    const cy = 32 + Math.floor(this.rng() * (this.rows - 64));
    const rx = 11 + Math.floor(this.rng() * 7);
    const ry = 8 + Math.floor(this.rng() * 6);
    const blobs = 3 + Math.floor(this.rng() * 3);
    const centers = [{ cx, cy, rx, ry }];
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
    let painted = 0;
    for (const [x, y] of bresenham(x0, y0, x1, y1)) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > 1) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (!this.inBounds(xx, yy)) continue;
          const i = this.idx(xx, yy);
          if (this.doorMask[i]) continue;
          if (isWalkable(this.terrain[i]!)) {
            this.terrain[i] = T.HEDGE;
            this.wear[i] = 0;
            this.presence[i] = 0;
            painted++;
          }
        }
      }
    }
    if (painted > 0) this.recountSidewalk();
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

  /** If a hedge or pond split the park, punch grass gaps so every door can reach every other. */
  private repairConnectivity(): void {
    if (this.doorCells.length === 0) return;
    const start = this.doorCells[0]!;
    for (let pass = 0; pass < 60; pass++) {
      const seen = this.flood(start);
      const target = this.doorCells.find((d) => !seen[d]);
      if (target === undefined) return;
      const sx = start % this.cols;
      const sy = Math.floor(start / this.cols);
      const tx = target % this.cols;
      const ty = Math.floor(target / this.cols);
      for (const [x, y] of bresenham(sx, sy, tx, ty)) {
        const i = this.idx(x, y);
        const t = this.terrain[i]!;
        if (t === T.WATER || t === T.HEDGE) this.terrain[i] = T.GRASS;
      }
    }
  }

  private flood(start: number): Uint8Array {
    const seen = new Uint8Array(CELL_COUNT);
    const q = new Int32Array(CELL_COUNT);
    let head = 0;
    let tail = 0;
    const terrain = this.terrain;
    const cols = this.cols;
    const rows = this.rows;
    if (!isWalkable(terrain[start]!)) return seen;
    q[tail++] = start;
    seen[start] = 1;
    const tryEnqueue = (j: number, ok: boolean): void => {
      if (!ok || seen[j] || !isWalkable(terrain[j]!)) return;
      seen[j] = 1;
      q[tail++] = j;
    };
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
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
  return pts;
}

export { bresenham };
