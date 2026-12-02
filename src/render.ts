import { COLS, PERSONALITIES, ROWS, T, PLACE_BUILDING_H, PLACE_BUILDING_W, TRAMPLE_RATIO } from "./config";
import type { Sim } from "./sim";

export type Tool = "building" | "hedge" | "pave";
export interface Hover {
  x: number;
  y: number;
  tool: Tool;
}

type RGB = [number, number, number];

// Ground colour ramp, keyed by wear relative to the dirt threshold (u = wear / dirtThreshold).
const RAMP: { u: number; c: RGB }[] = [
  { u: 0, c: [66, 124, 54] }, // lush grass
  { u: TRAMPLE_RATIO, c: [118, 140, 62] }, // trampled, going straw
  { u: 1.0, c: [152, 120, 70] }, // bare dirt
  { u: 2.2, c: [112, 84, 56] }, // packed dark earth
];

function ramp(u: number, out: RGB): void {
  if (u <= 0) {
    out[0] = RAMP[0]!.c[0]; out[1] = RAMP[0]!.c[1]; out[2] = RAMP[0]!.c[2];
    return;
  }
  for (let k = 1; k < RAMP.length; k++) {
    const b = RAMP[k]!;
    if (u <= b.u) {
      const a = RAMP[k - 1]!;
      const f = (u - a.u) / (b.u - a.u);
      out[0] = a.c[0] + (b.c[0] - a.c[0]) * f;
      out[1] = a.c[1] + (b.c[1] - a.c[1]) * f;
      out[2] = a.c[2] + (b.c[2] - a.c[2]) * f;
      return;
    }
  }
  const e = RAMP[RAMP.length - 1]!.c;
  out[0] = e[0]; out[1] = e[1]; out[2] = e[2];
}

const ROOFS: RGB[] = [
  [150, 82, 62],
  [128, 92, 70],
  [110, 100, 112],
  [160, 110, 66],
  [96, 112, 104],
];

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly off: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly obst: HTMLCanvasElement;
  private readonly obstCtx: CanvasRenderingContext2D;
  private obstVersion = -1;
  private grain: CanvasPattern | null = null;
  private cssW = COLS;
  private cssH = ROWS;
  private dpr = 1;
  private readonly tmp: RGB = [0, 0, 0];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D not available");
    this.ctx = ctx;
    this.off = document.createElement("canvas");
    this.off.width = COLS;
    this.off.height = ROWS;
    const offCtx = this.off.getContext("2d", { alpha: false });
    if (!offCtx) throw new Error("Offscreen canvas 2D not available");
    this.offCtx = offCtx;
    this.image = offCtx.createImageData(COLS, ROWS);
    this.obst = document.createElement("canvas");
    const oc = this.obst.getContext("2d");
    if (!oc) throw new Error("Offscreen canvas 2D not available");
    this.obstCtx = oc;
    this.makeGrain();
  }

  private makeGrain(): void {
    const g = document.createElement("canvas");
    g.width = g.height = 128;
    const gc = g.getContext("2d");
    if (!gc) return;
    const img = gc.createImageData(128, 128);
    let s = 12345;
    for (let i = 0; i < 128 * 128; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const v = (s >>> 24) & 0xff;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 22;
    }
    gc.putImageData(img, 0, 0);
    this.grain = this.ctx.createPattern(g, "repeat");
  }

  /** Fit the grid into the container, preserving aspect ratio. */
  resize(container: HTMLElement): void {
    const availW = Math.max(1, container.clientWidth - 16);
    const availH = Math.max(1, container.clientHeight - 16);
    const scale = Math.min(availW / COLS, availH / ROWS);
    this.cssW = Math.max(1, Math.floor(COLS * scale));
    this.cssH = Math.max(1, Math.floor(ROWS * scale));
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(this.cssW * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(this.cssH * this.dpr));
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.obst.width = this.canvas.width;
    this.obst.height = this.canvas.height;
    this.obstVersion = -1;
  }

  cellAtEvent(e: PointerEvent | MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * COLS);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * ROWS);
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
    return { x, y };
  }

  draw(sim: Sim, hover: Hover | null): void {
    this.paintGround(sim);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.off, 0, 0, this.cssW, this.cssH);
    if (this.grain) {
      ctx.fillStyle = this.grain;
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }

    if (this.obstVersion !== sim.world.structVersion) {
      this.paintObstacles(sim);
      this.obstVersion = sim.world.structVersion;
    }
    ctx.drawImage(this.obst, 0, 0, this.cssW, this.cssH);

    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;

    // Walkers
    const a = sim.agents;
    const r = Math.max(1.3, Math.min(sx, sy) * 0.4);
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = "rgba(20,14,8,0.55)";
    for (let p = 0; p < PERSONALITIES.length; p++) {
      ctx.fillStyle = PERSONALITIES[p]!.color;
      ctx.beginPath();
      for (let i = 0; i < a.count; i++) {
        if (a.pers[i] !== p || !a.visible(i)) continue;
        const px = a.x[i]! * sx;
        const py = a.y[i]! * sy;
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    }

    if (hover) this.drawHover(sim, hover, sx, sy);
  }

  private drawHover(sim: Sim, h: Hover, sx: number, sy: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 1.5;
    if (h.tool === "building") {
      const w = PLACE_BUILDING_W;
      const hh = PLACE_BUILDING_H;
      const x = Math.max(1, Math.min(COLS - w - 2, h.x - Math.floor(w / 2)));
      const y = Math.max(1, Math.min(ROWS - hh - 2, h.y - Math.floor(hh / 2)));
      ctx.strokeStyle = "rgba(255,240,200,0.9)";
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x * sx, y * sy, w * sx, hh * sy);
    } else if (h.tool === "hedge") {
      ctx.strokeStyle = "rgba(160,230,140,0.9)";
      ctx.strokeRect((h.x - 4) * sx, h.y * sy, 9 * sx, sy);
    } else {
      const spent = sim.world.sidewalkCount >= sim.budget;
      ctx.strokeStyle = spent ? "rgba(255,120,100,0.95)" : "rgba(255,255,255,0.95)";
      ctx.strokeRect(h.x * sx, h.y * sy, sx, sy);
    }
    ctx.restore();
  }

  /** Buildings, ponds and hedges. Static, so cached until the layout changes or the canvas resizes. */
  private paintObstacles(sim: Sim): void {
    const c = this.obstCtx;
    const w = sim.world;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.cssW, this.cssH);
    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;

    // water: overlapping discs give a soft, organic shoreline
    c.fillStyle = "#2f6f86";
    c.beginPath();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (w.terrain[y * COLS + x] !== T.WATER) continue;
        c.moveTo((x + 0.5) * sx + sx * 0.78, (y + 0.5) * sy);
        c.arc((x + 0.5) * sx, (y + 0.5) * sy, sx * 0.78, 0, Math.PI * 2);
      }
    }
    c.fill();
    c.fillStyle = "rgba(190,230,240,0.16)";
    c.beginPath();
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x++) {
        if (w.terrain[y * COLS + x] !== T.WATER) continue;
        if (((x * 7 + y * 13) & 15) !== 0) continue;
        c.moveTo((x + 0.5) * sx + sx * 0.5, (y + 0.5) * sy);
        c.arc((x + 0.5) * sx, (y + 0.5) * sy, sx * 0.5, 0, Math.PI * 2);
      }
    }
    c.fill();

    // hedges
    c.fillStyle = "#1f4a28";
    c.beginPath();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (w.terrain[y * COLS + x] !== T.HEDGE) continue;
        c.moveTo((x + 0.5) * sx + sx * 0.72, (y + 0.5) * sy);
        c.arc((x + 0.5) * sx, (y + 0.5) * sy, sx * 0.72, 0, Math.PI * 2);
      }
    }
    c.fill();
    c.fillStyle = "rgba(120,190,100,0.35)";
    c.beginPath();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (w.terrain[y * COLS + x] !== T.HEDGE) continue;
        if (((x * 5 + y * 3) & 3) !== 0) continue;
        c.moveTo((x + 0.35) * sx + sx * 0.28, (y + 0.4) * sy);
        c.arc((x + 0.35) * sx, (y + 0.4) * sy, sx * 0.28, 0, Math.PI * 2);
      }
    }
    c.fill();

    // buildings with doors
    for (const b of w.buildings) {
      const roof = ROOFS[b.id % ROOFS.length]!;
      const x = b.x * sx;
      const y = b.y * sy;
      const bw = b.w * sx;
      const bh = b.h * sy;
      c.fillStyle = "rgba(0,0,0,0.28)";
      c.fillRect(x + sx * 0.5, y + sy * 0.6, bw, bh);
      c.fillStyle = `rgb(${roof[0]},${roof[1]},${roof[2]})`;
      c.fillRect(x, y, bw, bh);
      c.fillStyle = "rgba(255,255,255,0.14)";
      c.fillRect(x, y, bw, sy * 0.5);
      c.fillStyle = "rgba(0,0,0,0.16)";
      c.fillRect(x + sx * 0.6, y + sy * 0.9, bw - sx * 1.2, bh - sy * 1.8);
      c.strokeStyle = "rgba(30,18,10,0.7)";
      c.lineWidth = 1;
      c.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
      for (const d of b.doors) {
        const dx = d.cell % COLS;
        const dy = Math.floor(d.cell / COLS);
        c.fillStyle = "#f2d9a0";
        if (d.side === 0) c.fillRect(dx * sx + sx * 0.1, (dy + 1) * sy - sy * 0.9, sx * 0.8, sy * 0.9 + 1);
        else if (d.side === 1) c.fillRect(dx * sx + sx * 0.1, dy * sy - 1, sx * 0.8, sy * 0.9 + 1);
        else if (d.side === 2) c.fillRect((dx + 1) * sx - sx * 0.9, dy * sy + sy * 0.1, sx * 0.9 + 1, sy * 0.8);
        else c.fillRect(dx * sx - 1, dy * sy + sy * 0.1, sx * 0.9 + 1, sy * 0.8);
      }
    }
  }

  /** One pixel per cell, coloured by terrain and wear; the GPU's bilinear scaling blends the cells. */
  private paintGround(sim: Sim): void {
    const data = this.image.data;
    const terrain = sim.world.terrain;
    const wear = sim.world.wear;
    const shade = sim.world.shade;
    const dirtT = sim.params.dirtThreshold;
    const paveT = sim.params.paveThreshold;
    const tmp = this.tmp;
    for (let i = 0; i < terrain.length; i++) {
      const t = terrain[i]!;
      const w = wear[i]!;
      const s = 1 + shade[i]!;
      let r: number;
      let g: number;
      let b: number;
      if (t === T.PAVED) {
        const k = Math.min(1, w / (paveT * 1.6));
        r = 178 - 26 * k; g = 174 - 26 * k; b = 164 - 24 * k;
      } else if (t === T.SIDEWALK) {
        const k = Math.min(1, w / (paveT * 2));
        r = 208 - 22 * k; g = 204 - 22 * k; b = 194 - 22 * k;
      } else {
        let u = w / dirtT;
        if (t === T.TRAMPLED && u < TRAMPLE_RATIO) u = TRAMPLE_RATIO * 0.9;
        else if (t === T.DIRT && u < 0.95) u = 0.95;
        ramp(u, tmp);
        r = tmp[0]; g = tmp[1]; b = tmp[2];
      }
      const o = i * 4;
      const m = t === T.SIDEWALK || t === T.PAVED ? 1 + (s - 1) * 0.35 : s;
      data[o] = r * m > 255 ? 255 : r * m;
      data[o + 1] = g * m > 255 ? 255 : g * m;
      data[o + 2] = b * m > 255 ? 255 : b * m;
      data[o + 3] = 255;
    }
    this.offCtx.putImageData(this.image, 0, 0);
  }
}
