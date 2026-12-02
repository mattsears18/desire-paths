import { COLS, ROWS, T } from "./config";
import type { Sim } from "./sim";

const WALKER_COLORS = [
  [236, 200, 120],
  [232, 176, 110],
  [245, 228, 190],
  [210, 150, 96],
  [250, 214, 140],
  [188, 130, 90],
];

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly off: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private cssW = COLS;
  private cssH = ROWS;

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
  }

  /** Fit the grid into the container, preserving aspect ratio. */
  resize(container: HTMLElement): void {
    const availW = Math.max(1, container.clientWidth);
    const availH = Math.max(1, container.clientHeight);
    const scale = Math.min(availW / COLS, availH / ROWS);
    this.cssW = Math.max(1, Math.floor(COLS * scale));
    this.cssH = Math.max(1, Math.floor(ROWS * scale));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(this.cssW * dpr));
    this.canvas.height = Math.max(1, Math.floor(this.cssH * dpr));
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  cellAtEvent(e: PointerEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * COLS);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * ROWS);
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
    return { x, y };
  }

  draw(sim: Sim): void {
    this.paintTerrain(sim);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.off, 0, 0, this.cssW, this.cssH);

    const sx = this.cssW / COLS;
    const sy = this.cssH / ROWS;

    // Door stoops
    ctx.fillStyle = "rgba(40, 28, 18, 0.55)";
    for (const door of sim.world.doors) {
      const x = door % COLS;
      const y = (door / COLS) | 0;
      ctx.fillRect(x * sx + sx * 0.15, y * sy + sy * 0.15, sx * 0.7, sy * 0.7);
    }

    // Walkers
    const agents = sim.agents;
    const r = Math.max(1.4, Math.min(sx, sy) * 0.38);
    for (let i = 0; i < agents.count; i++) {
      const color = WALKER_COLORS[agents.hue[i]!] ?? WALKER_COLORS[0]!;
      ctx.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
      ctx.beginPath();
      ctx.arc(agents.x[i]! * sx, agents.y[i]! * sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private paintTerrain(sim: Sim): void {
    const data = this.image.data;
    const terrain = sim.world.terrain;
    const wear = sim.world.wear;
    const shade = sim.world.shade;
    const dirtT = sim.params.dirtThreshold;
    const paveT = sim.params.paveThreshold;
    for (let i = 0; i < terrain.length; i++) {
      const t = terrain[i]!;
      const w = wear[i]!;
      const s = shade[i]!;
      let r = 0, g = 0, b = 0;
      if (t === T.GRASS) {
        const k = Math.min(1, w / dirtT);
        r = lerp(62, 122, k);
        g = lerp(118, 96, k);
        b = lerp(54, 42, k);
      } else if (t === T.DIRT) {
        const k = Math.min(1, (w - dirtT) / Math.max(0.01, paveT - dirtT));
        r = lerp(138, 110, k);
        g = lerp(92, 84, k);
        b = lerp(52, 58, k);
      } else if (t === T.PAVED) {
        const k = Math.min(1, w / (paveT + 8));
        r = lerp(168, 140, k);
        g = lerp(164, 138, k);
        b = lerp(154, 132, k);
      } else if (t === T.BUILDING) {
        r = 118; g = 72; b = 52;
      } else if (t === T.WATER) {
        r = 38; g = 98; b = 112;
      } else if (t === T.HEDGE) {
        r = 28; g = 58; b = 30;
      }
      const shadeMul = 1 + s;
      const o = i * 4;
      data[o] = clamp(r * shadeMul);
      data[o + 1] = clamp(g * shadeMul);
      data[o + 2] = clamp(b * shadeMul);
      data[o + 3] = 255;
    }
    this.offCtx.putImageData(this.image, 0, 0);
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}
