import { CELL_COUNT, COLS, KINDS, KIND, KIND_COUNT, ROWS, T, WALKABLE, isWalkable } from "./config";
import { mulberry32 } from "./rng";

/** side: 0 = door sits above the building, 1 = below, 2 = left, 3 = right (gates: the edge they are on). */
export interface Door {
  cell: number;
  side: number;
}

export interface Building {
  id: number;
  kind: number;
  x: number;
  y: number;
  w: number;
  h: number;
  doors: Door[];
  pop: number;
}

export interface Tree {
  x: number;
  y: number;
  r: number; // canopy radius in cells
}

/** Result of an edit: 0 nothing changed, 1 cost-only, 2 layout changed (walkers must re-plan). */
export type EditResult = 0 | 1 | 2;

export class World {
  readonly cols = COLS;
  readonly rows = ROWS;
  readonly terrain = new Uint8Array(CELL_COUNT);
  readonly wear = new Float32Array(CELL_COUNT);
  /** Short-lived footfall; decays quickly. */
  readonly presence = new Float32Array(CELL_COUNT);
  /** 0..1 wetness of worn ground. */
  readonly mud = new Float32Array(CELL_COUNT);
  /** Static visual noise. */
  readonly shade = new Float32Array(CELL_COUNT);
  /** Per-cell susceptibility to wear (~0.75..1.3); makes trail edges fray. */
  readonly hardy = new Float32Array(CELL_COUNT);
  /** Tree shade, 0..1. */
  readonly canopy = new Float32Array(CELL_COUNT);
  /** Cell crossings since the day started (for "is this sidewalk used?"). */
  readonly visits = new Uint16Array(CELL_COUNT);
  readonly doorMask = new Uint8Array(CELL_COUNT);
  buildings: Building[] = [];
  trees: Tree[] = [];
  doorCells: number[] = [];
  doorSides: number[] = [];
  doorBld: number[] = [];
  doorKind: number[] = [];
  private doorW: number[] = [];
  sidewalkCount = 0;
  /** Bumped whenever obstacles/buildings/trees/doors change; the renderer caches on it. */
  structVersion = 0;
  /** Bumped when sidewalks are painted or erased so the 3D ground texture can refresh immediately. */
  groundRev = 0;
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
    return this.inBounds(x, y) && WALKABLE[this.terrain[this.idx(x, y)]!] === 1;
  }

  // ------------------------------------------------------------------ generation

  generate(): void {
    this.terrain.fill(T.GRASS);
    this.wear.fill(0);
    this.presence.fill(0);
    this.mud.fill(0);
    this.visits.fill(0);
    this.buildings = [];
    this.trees = [];
    this.nextId = 1;
    this.rng = mulberry32(this.seed);

    this.makeNoise();
    this.makeFence();
    this.placeGates();
    this.syncDoors();
    this.placePond();
    this.placeHedges();

    const order = [KIND.OFFICE, KIND.SCHOOL, KIND.OFFICE, KIND.CAFE, KIND.TRANSIT, KIND.HOME, KIND.HOME, KIND.CAFE, KIND.HOME];
    for (const kind of order) this.placeInitialBuilding(kind);

    this.syncDoors();
    this.repairConnectivity();
    this.placeTrees();
    this.computeCanopy();
    this.recountSidewalk();
    this.structVersion++;
  }

  private makeNoise(): void {
    const rng = this.rng;
    const lattice = (period: number): ((x: number, y: number) => number) => {
      const lw = Math.ceil(COLS / period) + 2;
      const lh = Math.ceil(ROWS / period) + 2;
      const v = new Float32Array(lw * lh);
      for (let i = 0; i < v.length; i++) v[i] = rng();
      return (x, y) => {
        const fx = x / period;
        const fy = y / period;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        let tx = fx - ix;
        let ty = fy - iy;
        tx = tx * tx * (3 - 2 * tx);
        ty = ty * ty * (3 - 2 * ty);
        const a = v[iy * lw + ix]!;
        const b = v[iy * lw + ix + 1]!;
        const c = v[(iy + 1) * lw + ix]!;
        const d = v[(iy + 1) * lw + ix + 1]!;
        return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
      };
    };
    const big = lattice(40);
    const mid = lattice(11);
    const fine = lattice(4);
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const i = y * COLS + x;
        const white = rng();
        this.shade[i] = (big(x, y) - 0.5) * 0.16 + (mid(x, y) - 0.5) * 0.12 + (fine(x, y) - 0.5) * 0.08 + (white - 0.5) * 0.05;
        this.hardy[i] = 0.78 + white * 0.4 + (mid(x, y) - 0.5) * 0.25;
      }
    }
  }

  private makeFence(): void {
    for (let x = 0; x < COLS; x++) {
      this.terrain[x] = T.FENCE;
      this.terrain[(ROWS - 1) * COLS + x] = T.FENCE;
    }
    for (let y = 0; y < ROWS; y++) {
      this.terrain[y * COLS] = T.FENCE;
      this.terrain[y * COLS + COLS - 1] = T.FENCE;
    }
  }

  /** Park entrances on the edges: people arrive from, and leave to, the outside world. */
  private placeGates(): void {
    const rng = this.rng;
    const spots: { x: number; y: number; side: number }[] = [
      { x: 60 + Math.floor(rng() * 200), y: 0, side: 0 },
      { x: 60 + Math.floor(rng() * 200), y: ROWS - 1, side: 1 },
      { x: 0, y: 40 + Math.floor(rng() * 120), side: 2 },
      { x: COLS - 1, y: 40 + Math.floor(rng() * 120), side: 3 },
    ];
    for (const s of spots) {
      const horizontal = s.side < 2;
      for (let o = -4; o <= 4; o++) {
        const x = horizontal ? s.x + o : s.x;
        const y = horizontal ? s.y : s.y + o;
        if (this.inBounds(x, y)) this.terrain[this.idx(x, y)] = T.GRASS;
      }
      const dx = s.side === 2 ? 2 : s.side === 3 ? COLS - 3 : s.x;
      const dy = s.side === 0 ? 2 : s.side === 1 ? ROWS - 3 : s.y;
      this.buildings.push({
        id: this.nextId++,
        kind: KIND.GATE,
        x: dx,
        y: dy,
        w: 0,
        h: 0,
        doors: [{ cell: this.idx(dx, dy), side: s.side }],
        pop: KINDS[KIND.GATE]!.pop * (0.8 + rng() * 0.5),
      });
    }
  }

  private nearGate(x: number, y: number, dist: number): boolean {
    for (const b of this.buildings) {
      if (b.kind !== KIND.GATE) continue;
      if (Math.abs(b.x - x) < dist && Math.abs(b.y - y) < dist) return true;
    }
    return false;
  }

  private placeInitialBuilding(kind: number): void {
    const info = KINDS[kind]!;
    const rng = this.rng;
    for (let attempt = 0; attempt < 500; attempt++) {
      const rot = rng() < 0.3;
      const w = rot ? info.h : info.w;
      const h = rot ? info.w : info.h;
      let x: number;
      let y: number;
      if (kind === KIND.TRANSIT) {
        // bus shelter near an edge, away from the gates
        const alongX = rng() < 0.5;
        x = alongX ? 40 + Math.floor(rng() * (COLS - w - 80)) : rng() < 0.5 ? 14 + Math.floor(rng() * 16) : COLS - w - 14 - Math.floor(rng() * 16);
        y = alongX ? (rng() < 0.5 ? 14 + Math.floor(rng() * 14) : ROWS - h - 14 - Math.floor(rng() * 14)) : 30 + Math.floor(rng() * (ROWS - h - 60));
      } else {
        x = 18 + Math.floor(rng() * (COLS - w - 36));
        y = 18 + Math.floor(rng() * (ROWS - h - 36));
      }
      const cx = x + w / 2;
      const cy = y + h / 2;
      let tooClose = false;
      for (const b of this.buildings) {
        if (b.kind === KIND.GATE) continue;
        const dx = b.x + b.w / 2 - cx;
        const dy = b.y + b.h / 2 - cy;
        if (dx * dx + dy * dy < 62 * 62) {
          tooClose = true;
          break;
        }
      }
      if (tooClose || this.nearGate(cx, cy, 36)) continue;
      if (this.tryPlaceBuilding(x, y, w, h, kind, true, info.pop * (0.8 + rng() * 0.45))) return;
    }
  }

  tryPlaceBuilding(x: number, y: number, w: number, h: number, kind: number, strict: boolean, pop: number): boolean {
    if (x < 3 || y < 3 || x + w >= this.cols - 3 || y + h >= this.rows - 3) return false;
    for (let yy = y - 4; yy < y + h + 4; yy++) {
      for (let xx = x - 4; xx < x + w + 4; xx++) {
        if (!this.inBounds(xx, yy)) return false;
        const t = this.terrain[this.idx(xx, yy)]!;
        if (t === T.BUILDING || t === T.WATER || t === T.TREE) return false;
        if (strict && t === T.HEDGE) return false;
        if (this.doorMask[this.idx(xx, yy)]) return false;
      }
    }
    const doors = this.chooseDoors(x, y, w, h, KINDS[kind]!.doors);
    if (doors.length === 0) return false;

    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const i = this.idx(xx, yy);
        this.terrain[i] = T.BUILDING;
        this.wear[i] = 0;
        this.presence[i] = 0;
        this.mud[i] = 0;
      }
    }
    this.buildings.push({ id: this.nextId++, kind, x, y, w, h, doors, pop });
    this.syncDoors();
    this.recountSidewalk();
    this.structVersion++;
    return true;
  }

  /** Click-to-place, centred on the cursor. */
  placeBuildingAt(cx: number, cy: number, kind: number): boolean {
    const info = KINDS[kind]!;
    const x = Math.max(3, Math.min(this.cols - info.w - 4, cx - Math.floor(info.w / 2)));
    const y = Math.max(3, Math.min(this.rows - info.h - 4, cy - Math.floor(info.h / 2)));
    return this.tryPlaceBuilding(x, y, info.w, info.h, kind, false, info.pop);
  }

  placeHedgeAt(cx: number, cy: number): boolean {
    const horiz = this.lineClear(cx - 8, cy, cx + 8, cy);
    const n = horiz ? this.paintHedgeLine(cx - 8, cy, cx + 8, cy) : this.paintHedgeLine(cx, cy - 8, cx, cy + 8);
    if (n > 0) this.structVersion++;
    return n > 0;
  }

  placeTreeAt(cx: number, cy: number): boolean {
    if (!this.inBounds(cx, cy)) return false;
    const i = this.idx(cx, cy);
    const t = this.terrain[i]!;
    if (!(t === T.GRASS || t === T.TRAMPLED || t === T.DIRT) || this.doorMask[i]) return false;
    for (const tr of this.trees) if (Math.hypot(tr.x - cx, tr.y - cy) < 6) return false;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (this.doorMask[this.idx(Math.min(this.cols - 1, Math.max(0, cx + dx)), Math.min(this.rows - 1, Math.max(0, cy + dy)))]) return false;
      }
    }
    this.terrain[i] = T.TREE;
    this.wear[i] = 0;
    this.trees.push({ x: cx, y: cy, r: 8 + this.rng() * 4 });
    this.computeCanopy();
    this.structVersion++;
    return true;
  }

  /** Right-click: remove a building or tree, or brush away hedge/water/worn ground in a 3x3 patch. */
  removeAt(cx: number, cy: number): EditResult {
    if (!this.inBounds(cx, cy)) return 0;
    const i = this.idx(cx, cy);
    if (this.terrain[i] === T.BUILDING) {
      const b = this.buildings.find((b) => b.w > 0 && cx >= b.x && cy >= b.y && cx < b.x + b.w && cy < b.y + b.h);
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
    const tree = this.trees.find((t) => Math.hypot(t.x - cx, t.y - cy) < 3.5);
    if (tree) {
      this.terrain[this.idx(tree.x, tree.y)] = T.GRASS;
      this.trees = this.trees.filter((t) => t !== tree);
      this.computeCanopy();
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
        } else if (WALKABLE[tj] && (tj !== T.GRASS || this.wear[j]! > 0 || this.mud[j]! > 0)) {
          this.terrain[j] = T.GRASS;
          this.wear[j] = 0;
          this.presence[j] = 0;
          this.mud[j] = 0;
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

  /** Pave brush: a disc of radius `r` cells. Returns 1 placed something, 0 nothing to do, -1 out of budget. */
  paintSidewalk(cx: number, cy: number, r: number, budgetCells: number): number {
    let placed = 0;
    let blocked = false;
    const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy++) {
      for (let dx = -ri; dx <= ri; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (!this.inBounds(x, y)) continue;
        const i = y * this.cols + x;
        const t = this.terrain[i]!;
        if (t === T.SIDEWALK || WALKABLE[t] !== 1) continue;
        if (this.sidewalkCount >= budgetCells) {
          blocked = true;
          continue;
        }
        this.terrain[i] = T.SIDEWALK;
        this.mud[i] = 0;
        this.sidewalkCount++;
        placed++;
      }
    }
    if (placed > 0) this.groundRev++;
    return placed > 0 ? 1 : blocked ? -1 : 0;
  }

  eraseSidewalk(cx: number, cy: number, r: number): boolean {
    let any = false;
    const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy++) {
      for (let dx = -ri; dx <= ri; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (!this.inBounds(x, y)) continue;
        const i = y * this.cols + x;
        if (this.terrain[i] !== T.SIDEWALK) continue;
        this.terrain[i] = T.GRASS;
        this.wear[i] = 0;
        this.presence[i] = 0;
        this.sidewalkCount--;
        any = true;
      }
    }
    if (any) this.groundRev++;
    return any;
  }

  /** Spread a footprint of wear + presence over a 3x3 patch (narrow: a walker is ~1 cell wide). */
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
        if (WALKABLE[this.terrain[j]!] !== 1) continue;
        const k = dx === 0 && dy === 0 ? 0.5 : dx === 0 || dy === 0 ? 0.1 : 0.025;
        // wet ground wears faster
        const w = this.wear[j]! + wearAmt * k * (1 + this.mud[j]! * 1.2);
        this.wear[j] = w > cap ? cap : w;
        this.presence[j]! += presAmt * k;
      }
    }
  }

  /** Index of a door sampled by `weights[kind] * door share`, not belonging to `avoidBld`, or -1. */
  pickDoor(rng: () => number, avoidBld: number, weights: number[] | null): number {
    const n = this.doorCells.length;
    if (n === 0) return -1;
    let total = 0;
    for (let j = 0; j < n; j++) {
      if (this.doorBld[j] === avoidBld) continue;
      total += (weights ? weights[this.doorKind[j]!]! : 1) * this.doorW[j]!;
    }
    if (total <= 0) {
      for (let j = 0; j < n; j++) if (this.doorBld[j] !== avoidBld) return j;
      return -1;
    }
    let r = rng() * total;
    for (let j = 0; j < n; j++) {
      if (this.doorBld[j] === avoidBld) continue;
      r -= (weights ? weights[this.doorKind[j]!]! : 1) * this.doorW[j]!;
      if (r <= 0) return j;
    }
    return n - 1;
  }

  private recountSidewalk(): void {
    let n = 0;
    for (let i = 0; i < CELL_COUNT; i++) if (this.terrain[i] === T.SIDEWALK) n++;
    this.sidewalkCount = n;
  }

  private chooseDoors(x: number, y: number, w: number, h: number, want: number): Door[] {
    const parkCx = (this.cols - 1) / 2;
    const parkCy = (this.rows - 1) / 2;
    const cands: { cell: number; side: number; score: number }[] = [];
    for (let side = 0; side < 4; side++) {
      const horizontal = side < 2;
      const len = horizontal ? w : h;
      const off = len >= 9 ? 4 + Math.floor(this.rng() * (len - 8)) : Math.floor(len / 2);
      let dx = 0;
      let dy = 0;
      if (side === 0) { dx = x + off; dy = y - 1; }
      else if (side === 1) { dx = x + off; dy = y + h; }
      else if (side === 2) { dx = x - 1; dy = y + off; }
      else { dx = x + w; dy = y + off; }
      if (!this.walkableAt(dx, dy)) continue;
      let open = 0;
      for (let oy = -3; oy <= 3; oy++) {
        for (let ox = -3; ox <= 3; ox++) if (this.walkableAt(dx + ox, dy + oy)) open++;
      }
      if (open < 36) continue;
      const inward = -(Math.abs(dx - parkCx) / this.cols + Math.abs(dy - parkCy) / this.rows);
      cands.push({ cell: this.idx(dx, dy), side, score: open + inward * 14 + this.rng() * 8 });
    }
    cands.sort((a, b) => b.score - a.score);
    const out: Door[] = [];
    if (cands[0]) out.push({ cell: cands[0].cell, side: cands[0].side });
    if (want > 1) {
      const second = cands.find((c) => c.side !== cands[0]?.side);
      if (second) out.push({ cell: second.cell, side: second.side });
    }
    return out;
  }

  private syncDoors(): void {
    this.doorCells = [];
    this.doorSides = [];
    this.doorBld = [];
    this.doorKind = [];
    this.doorW = [];
    this.doorMask.fill(0);
    for (const b of this.buildings) {
      const w = b.pop / Math.max(1, b.doors.length);
      for (const d of b.doors) {
        this.doorCells.push(d.cell);
        this.doorSides.push(d.side);
        this.doorBld.push(b.id);
        this.doorKind.push(b.kind);
        this.doorW.push(w);
        this.doorMask[d.cell] = 1;
      }
    }
  }

  private placePond(): void {
    const cx = 100 + Math.floor(this.rng() * (this.cols - 200));
    const cy = 64 + Math.floor(this.rng() * (this.rows - 128));
    const rx = 22 + Math.floor(this.rng() * 14);
    const ry = 16 + Math.floor(this.rng() * 12);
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
    for (let y = 2; y < this.rows - 2; y++) {
      for (let x = 2; x < this.cols - 2; x++) {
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
    const count = 3 + Math.floor(this.rng() * 2);
    for (let i = 0; i < count; i++) {
      const len = 40 + Math.floor(this.rng() * 40);
      const horizontal = this.rng() < 0.55;
      const x0 = 30 + Math.floor(this.rng() * (this.cols - 60));
      const y0 = 30 + Math.floor(this.rng() * (this.rows - 60));
      if (horizontal) {
        const x1 = Math.max(20, Math.min(this.cols - 21, x0 + (this.rng() < 0.5 ? len : -len)));
        this.paintHedgeLine(x0, y0, x1, y0);
        if (this.rng() < 0.45) {
          const y1 = Math.max(20, Math.min(this.rows - 21, y0 + (this.rng() < 0.5 ? 18 : -18)));
          this.paintHedgeLine(x1, y0, x1, y1);
        }
      } else {
        const y1 = Math.max(20, Math.min(this.rows - 21, y0 + (this.rng() < 0.5 ? len : -len)));
        this.paintHedgeLine(x0, y0, x0, y1);
      }
    }
  }

  private paintHedgeLine(x0: number, y0: number, x1: number, y1: number): number {
    let painted = 0;
    for (const [x, y] of bresenham(x0, y0, x1, y1)) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (!this.inBounds(xx, yy)) continue;
          const i = this.idx(xx, yy);
          if (this.doorMask[i] || this.nearGate(xx, yy, 14)) continue;
          if (WALKABLE[this.terrain[i]!] === 1) {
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
      if (t === T.BUILDING || t === T.WATER || t === T.FENCE) return false;
    }
    return true;
  }

  private placeTrees(): void {
    const rng = this.rng;
    const target = 19 + Math.floor(rng() * 7);
    for (let attempt = 0; attempt < 900 && this.trees.length < target; attempt++) {
      let x: number;
      let y: number;
      if (this.trees.length > 3 && rng() < 0.45) {
        // grow a grove next to an existing tree
        const p = this.trees[Math.floor(rng() * this.trees.length)]!;
        x = Math.round(p.x + (rng() - 0.5) * 36);
        y = Math.round(p.y + (rng() - 0.5) * 28);
      } else {
        x = 8 + Math.floor(rng() * (COLS - 16));
        y = 8 + Math.floor(rng() * (ROWS - 16));
      }
      if (x < 6 || y < 6 || x >= COLS - 6 || y >= ROWS - 6) continue;
      const i = this.idx(x, y);
      if (this.terrain[i] !== T.GRASS) continue;
      let ok = true;
      for (const t of this.trees) if (Math.hypot(t.x - x, t.y - y) < 17) { ok = false; break; }
      if (!ok) continue;
      for (let dy = -6; dy <= 6 && ok; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          const t = this.terrain[this.idx(x + dx, y + dy)]!;
          if (t === T.BUILDING || t === T.WATER || this.doorMask[this.idx(x + dx, y + dy)]) { ok = false; break; }
        }
      }
      if (!ok || this.nearGate(x, y, 16)) continue;
      this.terrain[i] = T.TREE;
      this.trees.push({ x, y, r: 8 + rng() * 5 });
    }
  }

  private computeCanopy(): void {
    this.canopy.fill(0);
    for (const t of this.trees) {
      const r = Math.ceil(t.r);
      for (let dy = -r; dy <= r; dy++) {
        const y = Math.round(t.y) + dy;
        if (y < 0 || y >= this.rows) continue;
        for (let dx = -r; dx <= r; dx++) {
          const x = Math.round(t.x) + dx;
          if (x < 0 || x >= this.cols) continue;
          const d = Math.hypot(dx, dy) / t.r;
          if (d >= 1) continue;
          const v = Math.pow(1 - d * d, 0.6) * 0.95;
          const i = y * this.cols + x;
          if (v > this.canopy[i]!) this.canopy[i] = v;
        }
      }
    }
  }

  /** If a hedge or pond split the park, punch grass gaps so every door can reach every other. */
  private repairConnectivity(): void {
    if (this.doorCells.length === 0) return;
    const start = this.doorCells[0]!;
    for (let pass = 0; pass < 80; pass++) {
      const seen = this.flood(start);
      const target = this.doorCells.find((d) => !seen[d]);
      if (target === undefined) return;
      const sx = start % this.cols;
      const sy = Math.floor(start / this.cols);
      const tx = target % this.cols;
      const ty = Math.floor(target / this.cols);
      for (const [x, y] of bresenham(sx, sy, tx, ty)) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!this.inBounds(x + dx, y + dy)) continue;
            const i = this.idx(x + dx, y + dy);
            const t = this.terrain[i]!;
            if (t === T.WATER || t === T.HEDGE) this.terrain[i] = T.GRASS;
          }
        }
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
      if (!ok || seen[j] || WALKABLE[terrain[j]!] !== 1) return;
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

export { bresenham, KIND_COUNT };
