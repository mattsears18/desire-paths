import { T, TRAMPLE_RATIO } from "./config";
import type { Sim } from "./sim";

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

export interface GroundOpts {
  /** Darken under tree canopy (the 2D view fakes shade; the 3D view has real shadows). */
  canopyShade: number;
  /** Extra darkening of all ground while it rains (wet look). */
  wetDarken: number;
}

const tmp: RGB = [0, 0, 0];

/** One RGBA texel per cell, coloured by terrain, wear, mud and shade. */
export function paintGroundColors(sim: Sim, data: Uint8Array | Uint8ClampedArray, opts: GroundOpts): void {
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
  const wetMul = 1 - opts.wetDarken * wet;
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
    } else if (t === T.BUILDING) {
      r = 150; g = 146; b = 138; m = 1;
    } else if (t === T.WATER) {
      r = 78; g = 70; b = 52;
    } else if (t === T.HEDGE || t === T.TREE) {
      r = 70; g = 62; b = 44;
    } else if (t === T.FENCE) {
      r = 96; g = 104; b = 60;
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
    if (c > 0 && opts.canopyShade > 0) {
      const k = 1 - opts.canopyShade * c;
      m *= k;
      b += 6 * c;
    }
    m *= wetMul;
    const o = i * 4;
    const rr = r * m;
    const gg = g * m;
    const bb = b * m;
    data[o] = rr > 255 ? 255 : rr;
    data[o + 1] = gg > 255 ? 255 : gg;
    data[o + 2] = bb > 255 ? 255 : bb;
    data[o + 3] = 255;
  }
}
