// Headless paving checks: organic wear over a day, and paintSidewalk strokes.
//   npm run pave-check -- [seed] [ticks]
import { Sim } from "../src/sim";
import { COLS, DAY_TICKS, T } from "../src/config";

function counts(sim: Sim): { grass: number; tramp: number; dirt: number; paved: number; sidewalk: number; maxWear: number } {
  const t = sim.world.terrain;
  const w = sim.world.wear;
  const c = { grass: 0, tramp: 0, dirt: 0, paved: 0, sidewalk: 0, maxWear: 0 };
  for (let i = 0; i < t.length; i++) {
    if (t[i] === T.GRASS) c.grass++;
    else if (t[i] === T.TRAMPLED) c.tramp++;
    else if (t[i] === T.DIRT) c.dirt++;
    else if (t[i] === T.PAVED) c.paved++;
    else if (t[i] === T.SIDEWALK) c.sidewalk++;
    if (w[i]! > c.maxWear) c.maxWear = w[i]!;
  }
  return c;
}

function organic(seed: number, ticks: number): void {
  const sim = new Sim(seed);
  sim.params.pavingEnabled = true;
  const before = counts(sim);
  for (let i = 0; i < ticks; i++) sim.step();
  const after = counts(sim);
  console.log(
    `organic seed=${seed} tramp ${before.tramp}->${after.tramp} dirt ${before.dirt}->${after.dirt} paved ${before.paved}->${after.paved} maxWear=${after.maxWear.toFixed(1)} trips=${sim.stats.completed}`,
  );
  if (after.tramp <= before.tramp && after.dirt <= before.dirt) {
    console.log("FAIL: wear did not produce more trampled or dirt cells");
    process.exitCode = 1;
  }
  if (after.paved <= before.paved) {
    console.log("FAIL: no organically paved cells after a day (auto-paving on)");
    process.exitCode = 1;
  }
}

function brush(seed: number): void {
  const sim = new Sim(seed);
  sim.params.pavingEnabled = false;
  const before = sim.world.sidewalkCount;
  // a 3 m stroke across the middle of the park
  let placed = 0;
  for (let x = 80; x <= 200; x++) {
    const r = sim.world.paintSidewalk(x, 100, 3, sim.budgetCells);
    if (r > 0) placed++;
  }
  const after = sim.world.sidewalkCount;
  // the painted band should be SIDEWALK
  let sidewalkOnLine = 0;
  for (let x = 80; x <= 200; x++) if (sim.world.terrain[100 * COLS + x] === T.SIDEWALK) sidewalkOnLine++;
  console.log(`brush seed=${seed} strokes=${placed} sidewalk ${before}->${after} onLine=${sidewalkOnLine} groundRev=${sim.world.groundRev}`);
  if (after <= before || sidewalkOnLine < 40) {
    console.log("FAIL: paintSidewalk did not leave a visible sidewalk");
    process.exitCode = 1;
  }
}

function sliders(): void {
  const sim = new Sim(7);
  sim.setWalkerCount(80);
  if (sim.agents.count !== 80 || sim.params.walkerCount !== 80) {
    console.log("FAIL: walker count slider did not apply");
    process.exitCode = 1;
  }
  sim.params.speed = 2;
  sim.params.social = 2.5;
  sim.params.decayRate = 0.004;
  sim.params.dirtThreshold = 10;
  sim.params.paveThreshold = 40;
  sim.params.wearDeposit = 1.5;
  sim.params.pavingEnabled = false;
  const p = sim.params;
  const ok =
    p.speed === 2 &&
    p.social === 2.5 &&
    p.decayRate === 0.004 &&
    p.dirtThreshold === 10 &&
    p.paveThreshold === 40 &&
    p.wearDeposit === 1.5 &&
    p.pavingEnabled === false;
  console.log(`sliders ${ok ? "ok" : "FAIL"} speed=${p.speed} social=${p.social} decay=${p.decayRate} dirt=${p.dirtThreshold} pave=${p.paveThreshold} wear=${p.wearDeposit} autoPave=${p.pavingEnabled} walkers=${p.walkerCount}`);
  if (!ok) process.exitCode = 1;
}

const ticks = Number(process.argv[2] ?? DAY_TICKS);
const seeds = (process.argv.slice(3).length ? process.argv.slice(3) : ["20261202", "7", "99"]).map(Number);
sliders();
for (const seed of seeds) {
  organic(seed, ticks);
  brush(seed);
}
