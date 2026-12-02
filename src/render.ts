import { COLS, KIND, KINDS, PERSONALITIES, ROWS, T, TRAMPLE_RATIO } from "./config";
import { clockHour } from "./demand";
import type { Sim } from "./sim";

export type Tool = "building" | "hedge" | "tree" | "pave";
export interface Hover {
  x: number;
  y: number;
  tool: Tool;
  kind: number;
  brush: number; // pave brush radius in cells
}

type RGB = [number, number, number];

// Ground colour ramp, keyed by wear relative to the (per-cell) dirt threshold.
const RAMP: { u: number; c: RGB }[] = [
  { u: 0, c: [74, 122, 58] }, // lush grass
  { u: TRAMPLE_RATIO, c: [124, 140, 66] }, // trampled, going straw
  { u: 1.0, c: [156, 124, 78] }, // bare dirt
  { u: 2.4, c: [118, 90, 62] }, // packed dark earth
];

function ramp(u: number, out: RGB): void {
  if (u <= 0) {
    const c = RAMP[0]!.c;
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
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

// Light tint through the day: [hour, r, g, b, alpha]
const LIGHT: [number, number, number, number, number][] = [
  [0, 12, 20, 50, 0.52],
  [5, 12, 20, 50, 0.5],
  [6.5, 255, 170, 110, 0.14],
  [8, 255, 240, 220, 0],
  [17.5, 255, 240, 220, 0],
  [19, 255, 140, 70, 0.16],
  [20.5, 18, 24, 56, 0.4],
  [22, 12, 20, 50, 0.52],
  [24, 12, 20, 50, 0.52],
];

function lightAt(hour: number): [number, number, number, number] {
  for (let k = 1; k < LIGHT.length; k++) {
    const b = LIGHT[k]!;
    if (hour <= b[0]) {
      const a = LIGHT[k - 1]!;
      const f = (hour - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f, a[4] + (b[4] - a[4]) * f];
    }
  }
  return [12, 20, 50, 0.5];
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly off: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly obst: HTMLCanvasElement;
  private readonly obstCtx: CanvasRenderingContext2D;
  private readonly canopyLayer: HTMLCanvasElement;
  private readonly canopyCtx: CanvasRenderingContext2D;
  private layerVersion = -1;
  private grain: CanvasPattern | null = null;
  private cssW = COLS;
  private cssH = ROWS;
  private dpr = 1;
  private frameNo = 0;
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
    this.canopyLayer = document.createElement("canvas");
    const oc = this.obst.getContext("2d");
    const cc = this.canopyLayer.getContext("2d");
    if (!oc || !cc) throw new Error("Offscreen canvas 2D not available");
    this.obstCtx = oc;
    this.canopyCtx = cc;
    this.makeGrain();
  }

  private makeGrain(): void {
    const g = document.createElement("canvas");
    g.width = g.height = 160;
    const gc = g.getContext("2d");
    if (!gc) return;
    const img = gc.createImageData(160, 160);
    let s = 987654321;
    for (let i = 0; i < 160 * 160; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const v = (s >>> 24) & 0xff;
      const dark = v < 128;
      img.data[i * 4] = dark ? 20 : 235;
      img.data[i * 4 + 1] = dark ? 40 : 245;
      img.data[i * 4 + 2] = dark ? 15 : 190;
      img.data[i * 4 + 3] = 7 + ((v * 5) & 15);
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
    for (const c of [this.obst, this.canopyLayer]) {
      c.width = this.canvas.width;
      c.height = this.canvas.height;
    }
    this.layerVersion = -1;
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
    this.frameNo++;
    this.paintGround(sim);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.off, 0, 0, this.cssW, this.cssH);
    if (this.grain) {
      ctx.fillStyle = this.grain;
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }

    if (this.layerVersion !== sim.world.structVersion) {
      this.paintObstacles(sim);
      this.paintCanopy(sim);
      this.layerVersion = sim.world.structVersion;
    }
    ctx.drawImage(this.obst, 0, 0, this.cssW, this.cssH);

    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;

    // Walkers (~0.5 m wide)
    const a = sim.agents;
    const r = Math.max(1.7, 0.7 * Math.min(sx, sy));
    ctx.lineWidth = 0.6;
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

    // canopy over the walkers: people are half-hidden under trees
    ctx.globalAlpha = 0.66;
    ctx.drawImage(this.canopyLayer, 0, 0, this.cssW, this.cssH);
    ctx.globalAlpha = 1;

    // time-of-day light and weather
    const hour = clockHour(sim.tickCount);
    const [lr, lg, lb, la] = lightAt(hour);
    if (la > 0.01) {
      ctx.fillStyle = `rgba(${lr | 0},${lg | 0},${lb | 0},${la.toFixed(3)})`;
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }
    if (sim.rainLevel > 0.02) this.drawRain(sim.rainLevel);

    if (hover) this.drawHover(sim, hover, sx, sy);
  }

  private drawRain(level: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = `rgba(70,90,110,${(0.2 * level).toFixed(3)})`;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    ctx.strokeStyle = `rgba(200,220,240,${(0.4 * level).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const n = Math.floor(260 * level);
    let s = (this.frameNo * 2654435761) >>> 0;
    for (let i = 0; i < n; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const x = (s % 10007) / 10007 * this.cssW;
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const y = (s % 10009) / 10009 * this.cssH;
      ctx.moveTo(x, y);
      ctx.lineTo(x - 3, y + 9);
    }
    ctx.stroke();
  }

  private drawHover(sim: Sim, h: Hover, sx: number, sy: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 1.5;
    if (h.tool === "building") {
      const info = KINDS[h.kind]!;
      const x = Math.max(3, Math.min(COLS - info.w - 4, h.x - Math.floor(info.w / 2)));
      const y = Math.max(3, Math.min(ROWS - info.h - 4, h.y - Math.floor(info.h / 2)));
      ctx.strokeStyle = "rgba(255,240,200,0.9)";
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x * sx, y * sy, info.w * sx, info.h * sy);
    } else if (h.tool === "hedge") {
      ctx.strokeStyle = "rgba(160,230,140,0.9)";
      ctx.strokeRect((h.x - 8) * sx, h.y * sy, 17 * sx, 2 * sy);
    } else if (h.tool === "tree") {
      ctx.strokeStyle = "rgba(160,230,140,0.9)";
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc((h.x + 0.5) * sx, (h.y + 0.5) * sy, 10 * sx, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const spent = sim.world.sidewalkCount >= sim.budgetCells;
      ctx.strokeStyle = spent ? "rgba(255,120,100,0.95)" : "rgba(255,255,255,0.95)";
      ctx.beginPath();
      ctx.arc((h.x + 0.5) * sx, (h.y + 0.5) * sy, h.brush * sx, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Water, hedges, trunks, fence, gates and buildings. Static, so cached until the layout changes. */
  private paintObstacles(sim: Sim): void {
    const c = this.obstCtx;
    const w = sim.world;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.cssW, this.cssH);
    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;
    const cellDiscs = (type: number, fill: string, radius: number): void => {
      c.fillStyle = fill;
      c.beginPath();
      for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
          if (w.terrain[y * COLS + x] !== type) continue;
          c.moveTo((x + 0.5) * sx + sx * radius, (y + 0.5) * sy);
          c.arc((x + 0.5) * sx, (y + 0.5) * sy, sx * radius, 0, Math.PI * 2);
        }
      }
      c.fill();
    };

    // pond: dark rim, then water, then a lighter centre
    cellDiscs(T.WATER, "#285f74", 0.95);
    cellDiscs(T.WATER, "#2f7189", 0.7);
    c.fillStyle = "rgba(190,230,240,0.13)";
    c.beginPath();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (w.terrain[y * COLS + x] !== T.WATER || ((x * 7 + y * 13) & 31) !== 0) continue;
        c.moveTo((x + 0.5) * sx + sx * 1.6, (y + 0.5) * sy);
        c.ellipse((x + 0.5) * sx, (y + 0.5) * sy, sx * 1.6, sy * 0.7, 0, 0, Math.PI * 2);
      }
    }
    c.fill();

    // hedges
    cellDiscs(T.HEDGE, "#1f4a28", 0.95);
    cellDiscs(T.HEDGE, "#2c6234", 0.6);

    // fence along the boundary (gates are the gaps)
    cellDiscs(T.FENCE, "#5b4631", 0.55);

    // tree trunks
    c.fillStyle = "#4b3623";
    c.beginPath();
    for (const t of w.trees) {
      c.moveTo((t.x + 0.5) * sx + sx * 0.9, (t.y + 0.5) * sy);
      c.arc((t.x + 0.5) * sx, (t.y + 0.5) * sy, sx * 0.9, 0, Math.PI * 2);
    }
    c.fill();

    for (const b of w.buildings) {
      if (b.kind === KIND.GATE) {
        this.paintGate(c, b.doors[0]!, sx, sy);
        continue;
      }
      const info = KINDS[b.kind]!;
      const jitter = ((b.id * 37) % 11) / 11;
      const roof: RGB = [info.color[0] * (0.92 + jitter * 0.16), info.color[1] * (0.92 + jitter * 0.16), info.color[2] * (0.92 + jitter * 0.16)];
      const x = b.x * sx;
      const y = b.y * sy;
      const bw = b.w * sx;
      const bh = b.h * sy;
      c.fillStyle = "rgba(0,0,0,0.3)";
      c.fillRect(x + sx * 1.6, y + sy * 1.8, bw, bh);
      c.fillStyle = `rgb(${roof[0] | 0},${roof[1] | 0},${roof[2] | 0})`;
      c.fillRect(x, y, bw, bh);
      c.fillStyle = "rgba(255,255,255,0.13)";
      c.fillRect(x, y, bw, sy * 1.6);
      c.fillStyle = "rgba(0,0,0,0.14)";
      c.fillRect(x + sx * 2, y + sy * 2.4, bw - sx * 4, bh - sy * 4.2);
      c.strokeStyle = "rgba(30,18,10,0.75)";
      c.lineWidth = 1;
      c.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
      if (info.letter) {
        c.fillStyle = "rgba(255,255,255,0.7)";
        c.font = `600 ${Math.max(8, Math.min(bw, bh) * 0.46)}px system-ui, sans-serif`;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(info.letter, x + bw / 2, y + bh / 2 + 1);
      }
      for (const d of b.doors) {
        const dx = d.cell % COLS;
        const dy = Math.floor(d.cell / COLS);
        c.fillStyle = "#f2d9a0";
        if (d.side === 0) c.fillRect((dx - 1) * sx, (dy + 1) * sy - sy * 1.4, sx * 3, sy * 1.4 + 1);
        else if (d.side === 1) c.fillRect((dx - 1) * sx, dy * sy - 1, sx * 3, sy * 1.4 + 1);
        else if (d.side === 2) c.fillRect((dx + 1) * sx - sx * 1.4, (dy - 1) * sy, sx * 1.4 + 1, sy * 3);
        else c.fillRect(dx * sx - 1, (dy - 1) * sy, sx * 1.4 + 1, sy * 3);
      }
    }
  }

  private paintGate(c: CanvasRenderingContext2D, d: { cell: number; side: number }, sx: number, sy: number): void {
    const x = d.cell % COLS;
    const y = Math.floor(d.cell / COLS);
    const horizontal = d.side < 2;
    // pillars at both ends of the 9-cell opening
    c.fillStyle = "#8d877a";
    for (const o of [-5, 5]) {
      const px = horizontal ? x + o : d.side === 2 ? 0 : COLS - 2;
      const py = horizontal ? (d.side === 0 ? 0 : ROWS - 2) : y + o;
      c.fillRect(px * sx - sx * 0.5, py * sy - sy * 0.5, sx * 3, sy * 3);
    }
    // paved apron just inside the gate
    c.fillStyle = "rgba(200,196,184,0.5)";
    const aw = horizontal ? 9 : 5;
    const ah = horizontal ? 5 : 9;
    const ax = horizontal ? x - 4 : d.side === 2 ? 1 : COLS - 6;
    const ay = horizontal ? (d.side === 0 ? 1 : ROWS - 6) : y - 4;
    c.fillRect(ax * sx, ay * sy, aw * sx, ah * sy);
  }

  private paintCanopy(sim: Sim): void {
    const c = this.canopyCtx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.cssW, this.cssH);
    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;
    for (const t of sim.world.trees) {
      const cx = (t.x + 0.5) * sx;
      const cy = (t.y + 0.5) * sy;
      let s = (t.x * 73856093) ^ (t.y * 19349663);
      const rnd = (): number => {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        return ((s >>> 8) & 0xffff) / 0xffff;
      };
      const blobs = 6;
      for (let k = 0; k < blobs; k++) {
        const ang = rnd() * Math.PI * 2;
        const dist = t.r * 0.42 * rnd();
        const rr = t.r * (0.5 + rnd() * 0.3);
        const bx = cx + Math.cos(ang) * dist * sx;
        const by = cy + Math.sin(ang) * dist * sy;
        const g = c.createRadialGradient(bx, by, rr * sx * 0.15, bx, by, rr * sx);
        const lit = 0.85 + rnd() * 0.3;
        g.addColorStop(0, `rgba(${(52 * lit) | 0},${(112 * lit) | 0},${(54 * lit) | 0},0.95)`);
        g.addColorStop(0.7, `rgba(${(38 * lit) | 0},${(92 * lit) | 0},${(44 * lit) | 0},0.8)`);
        g.addColorStop(1, "rgba(30,80,40,0)");
        c.fillStyle = g;
        c.beginPath();
        c.ellipse(bx, by, rr * sx, rr * sy, 0, 0, Math.PI * 2);
        c.fill();
      }
    }
  }

  /** One pixel per cell, coloured by terrain, wear, mud and shade; the GPU's bilinear scaling blends cells. */
  private paintGround(sim: Sim): void {
    const data = this.image.data;
    const w = sim.world;
    const terrain = w.terrain;
    const wear = w.wear;
    const shade = w.shade;
    const mud = w.mud;
    const canopy = w.canopy;
    const hardy = w.hardy;
    const dirtT = sim.params.dirtThreshold;
    const paveT = sim.params.paveThreshold;
    const wet = sim.rainLevel;
    const tmp = this.tmp;
    for (let i = 0; i < terrain.length; i++) {
      const t = terrain[i]!;
      const wr = wear[i]!;
      const s = 1 + shade[i]!;
      const c = canopy[i]!;
      let r: number;
      let g: number;
      let b: number;
      let m = s;
      if (t === T.PAVED) {
        const k = Math.min(1, wr / (paveT * 1.6));
        r = 180 - 28 * k; g = 176 - 28 * k; b = 166 - 26 * k;
        m = 1 + (s - 1) * 0.35;
      } else if (t === T.SIDEWALK) {
        const k = Math.min(1, wr / (paveT * 2));
        r = 206 - 24 * k; g = 202 - 24 * k; b = 192 - 24 * k;
        m = 1 + (s - 1) * 0.3;
      } else {
        let u = wr / (dirtT * hardy[i]!);
        if (t === T.TRAMPLED && u < TRAMPLE_RATIO) u = TRAMPLE_RATIO * 0.9;
        else if (t === T.DIRT && u < 0.95) u = 0.95;
        ramp(u, tmp);
        r = tmp[0]; g = tmp[1]; b = tmp[2];
      }
      const mu = mud[i]!;
      if (mu > 0) {
        const k = Math.min(1, mu) * 0.62;
        r += (66 - r) * k; g += (50 - g) * k; b += (38 - b) * k;
        if (wet > 0) {
          const sheen = mu * wet * 26;
          r += sheen * 0.8; g += sheen * 0.9; b += sheen * 1.1;
        }
      }
      if (c > 0) {
        const k = 1 - 0.34 * c;
        m *= k;
        b += 6 * c;
      }
      const o = i * 4;
      const rr = r * m;
      const gg = g * m;
      const bb = b * m;
      data[o] = rr > 255 ? 255 : rr;
      data[o + 1] = gg > 255 ? 255 : gg;
      data[o + 2] = bb > 255 ? 255 : bb;
      data[o + 3] = 255;
    }
    this.offCtx.putImageData(this.image, 0, 0);
  }
}
