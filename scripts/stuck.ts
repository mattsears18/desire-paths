// Headless stuck-walker metric. Reports how many people spend time jammed
// against hedges (or other obstacles) over a simulated day.
//   npm run stuck-check -- [seed] [ticks]
import { Sim } from "../src/sim";
import { COLS, DAY_TICKS, T, WALKABLE } from "../src/config";
import { KIND } from "../src/config";

const STUCK_TICKS = 40; // ~4 s of walking with almost no progress
const STUCK_MOVE = 0.6; // cells of net movement over that window (~0.3 m)
const NEAR = 2.5; // cells: "against a hedge"

interface Report {
  seed: number;
  ticks: number;
  walkers: number;
  outTicks: number;
  stuckTicks: number;
  hedgeStuckTicks: number;
  uniqueStuck: number;
  uniqueHedgeStuck: number;
  peakStuck: number;
  peakHedgeStuck: number;
  trips: number;
  samples: { hour: string; out: number; stuck: number; hedgeStuck: number }[];
}

function nearTerrain(terrain: Uint8Array, x: number, y: number, typ: number, r: number): boolean {
  const x0 = Math.max(0, Math.floor(x - r));
  const y0 = Math.max(0, Math.floor(y - r));
  const x1 = Math.min(COLS - 1, Math.ceil(x + r));
  const y1 = Math.min(199, Math.ceil(y + r));
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      if (terrain[yy * COLS + xx] === typ && Math.hypot(xx + 0.5 - x, yy + 0.5 - y) <= r) return true;
    }
  }
  return false;
}

function run(seed: number, ticks: number, walkers: number, layout: (sim: Sim) => void): Report {
  const sim = new Sim(seed);
  sim.setWalkerCount(walkers);
  layout(sim);
  const a = sim.agents;
  const lastX = new Float32Array(a.cap);
  const lastY = new Float32Array(a.cap);
  const progress = new Float32Array(a.cap);
  const idle = new Int16Array(a.cap);
  const wasStuck = new Uint8Array(a.cap);
  const wasHedge = new Uint8Array(a.cap);
  let outTicks = 0;
  let stuckTicks = 0;
  let hedgeStuckTicks = 0;
  let uniqueStuck = 0;
  let uniqueHedgeStuck = 0;
  let peakStuck = 0;
  let peakHedgeStuck = 0;
  const samples: Report["samples"] = [];
  const every = Math.max(1, Math.floor(ticks / 8));

  for (let k = 1; k <= ticks; k++) {
    sim.step();
    let nowStuck = 0;
    let nowHedge = 0;
    const terrain = sim.world.terrain;
    for (let i = 0; i < a.count; i++) {
      if (!a.visible(i)) {
        idle[i] = 0;
        progress[i] = 0;
        lastX[i] = a.x[i]!;
        lastY[i] = a.y[i]!;
        continue;
      }
      outTicks++;
      const moved = Math.hypot(a.x[i]! - lastX[i]!, a.y[i]! - lastY[i]!);
      progress[i] += moved;
      lastX[i] = a.x[i]!;
      lastY[i] = a.y[i]!;
      if (k % STUCK_TICKS === 0) {
        if (progress[i]! < STUCK_MOVE) idle[i]!++;
        else idle[i] = 0;
        progress[i] = 0;
      }
      if (idle[i]! >= 1) {
        nowStuck++;
        stuckTicks++;
        if (!wasStuck[i]) {
          wasStuck[i] = 1;
          uniqueStuck++;
        }
        const hedge = nearTerrain(terrain, a.x[i]!, a.y[i]!, T.HEDGE, NEAR);
        if (hedge) {
          nowHedge++;
          hedgeStuckTicks++;
          if (!wasHedge[i]) {
            wasHedge[i] = 1;
            uniqueHedgeStuck++;
          }
        }
      }
    }
    if (nowStuck > peakStuck) peakStuck = nowStuck;
    if (nowHedge > peakHedgeStuck) peakHedgeStuck = nowHedge;
    if (k % every === 0 || k === ticks) {
      const h = (6 + (k / DAY_TICKS) * 24) % 24;
      const hh = Math.floor(h);
      const mm = Math.floor((h - hh) * 60);
      samples.push({
        hour: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
        out: [...Array(a.count)].reduce((n, _, i) => n + (a.visible(i) ? 1 : 0), 0),
        stuck: nowStuck,
        hedgeStuck: nowHedge,
      });
    }
  }
  return {
    seed,
    ticks,
    walkers,
    outTicks,
    stuckTicks,
    hedgeStuckTicks,
    uniqueStuck,
    uniqueHedgeStuck,
    peakStuck,
    peakHedgeStuck,
    trips: sim.stats.completed,
    samples,
  };
}

function print(name: string, r: Report): void {
  const outPct = (100 * r.stuckTicks) / Math.max(1, r.outTicks);
  const hedgePct = (100 * r.hedgeStuckTicks) / Math.max(1, r.outTicks);
  console.log(
    `${name} seed=${r.seed} trips=${r.trips} uniqueStuck=${r.uniqueStuck} uniqueHedgeStuck=${r.uniqueHedgeStuck} peakStuck=${r.peakStuck} peakHedge=${r.peakHedgeStuck} stuckShare=${outPct.toFixed(2)}% hedgeShare=${hedgePct.toFixed(2)}%`,
  );
  for (const s of r.samples) console.log(`  ${s.hour} out=${s.out} stuck=${s.stuck} hedge=${s.hedgeStuck}`);
}

function extraHedges(sim: Sim): void {
  // Planner-style L and T hedges across popular mid-park routes.
  const w = sim.world;
  w.placeHedgeAt(80, 70);
  w.placeHedgeAt(80, 88);
  w.placeHedgeAt(98, 88);
  w.placeHedgeAt(200, 60);
  w.placeHedgeAt(216, 60);
  w.placeHedgeAt(216, 76);
  w.placeHedgeAt(140, 140);
  sim.afterEdit(2);
}

const ticks = Number(process.argv[2] ?? DAY_TICKS);
const walkers = Number(process.env.WALKERS ?? 240);
const seeds = (process.argv.slice(3).length ? process.argv.slice(3) : ["20261202", "7", "99"]).map(Number);
for (const seed of seeds) {
  print(`default`, run(seed, ticks, walkers, () => {}));
  print(`extra-hedges`, run(seed, ticks, walkers, extraHedges));
}
