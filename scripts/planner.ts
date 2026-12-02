// Dev tool: how do canned sidewalk layouts score compared with doing nothing?
//   npm run planner-check
import { Sim } from "../src/sim";
import { bresenham } from "../src/world";
import { COLS, DAY_TICKS } from "../src/config";

const SEED = Number(process.argv[2] ?? 20261202);

function run(label: string, build: (s: Sim) => void): void {
  const sim = new Sim(SEED);
  sim.params.pavingEnabled = false;
  build(sim);
  // warm up for a day, then score the second day (when the layout has settled)
  for (let k = 0; k < DAY_TICKS; k++) sim.step();
  sim.startDay();
  let d = null;
  while (!d) d = sim.runDayChunk(1000);
  console.log(
    `${label.padEnd(26)} built=${Math.round(d.usedM2)}m2 pave=${(d.pave * 100).toFixed(0)}% lawn=${(d.lawnAfter * 100).toFixed(0)}% ` +
      `inUse=${(d.eff * 100).toFixed(0)}% score=${d.overall}`,
  );
}

function line(s: Sim, a: number, b: number, r: number): void {
  for (const [x, y] of bresenham(a % COLS, Math.floor(a / COLS), b % COLS, Math.floor(b / COLS))) s.world.paintSidewalk(x, y, r, s.budgetCells);
}

run("nothing", () => {});
run("one short stub", (s) => line(s, s.world.doorCells[0]!, s.world.doorCells[1]!, 3));
run("MST of doors, 3 m", (s) => {
  const d = s.world.doorCells;
  const inT = [0];
  while (inT.length < d.length) {
    let best: [number, number, number] | null = null;
    for (const i of inT) {
      for (let j = 0; j < d.length; j++) {
        if (inT.includes(j)) continue;
        const dist = Math.hypot((d[i]! % COLS) - (d[j]! % COLS), Math.floor(d[i]! / COLS) - Math.floor(d[j]! / COLS));
        if (!best || dist < best[0]) best = [dist, i, j];
      }
    }
    line(s, d[best![1]]!, d[best![2]]!, 3);
    inT.push(best![2]);
  }
});
run("MST of doors, 2 m", (s) => {
  const d = s.world.doorCells;
  const inT = [0];
  while (inT.length < d.length) {
    let best: [number, number, number] | null = null;
    for (const i of inT) {
      for (let j = 0; j < d.length; j++) {
        if (inT.includes(j)) continue;
        const dist = Math.hypot((d[i]! % COLS) - (d[j]! % COLS), Math.floor(d[i]! / COLS) - Math.floor(d[j]! / COLS));
        if (!best || dist < best[0]) best = [dist, i, j];
      }
    }
    line(s, d[best![1]]!, d[best![2]]!, 2);
    inT.push(best![2]);
  }
});

// Skilled planner: pave a ribbon along what a free-running day wore down the most.
const learner = new Sim(SEED);
learner.params.pavingEnabled = false;
for (let k = 0; k < DAY_TICKS; k++) learner.step();
const order = Array.from(learner.world.wear.keys()).sort((a, b) => learner.world.wear[b]! - learner.world.wear[a]!);
run("pave the worn trails (2 m)", (s) => {
  for (const i of order.slice(0, 4000)) s.world.paintSidewalk(i % COLS, Math.floor(i / COLS), 2, s.budgetCells);
});
run("pave the worn trails (3 m)", (s) => {
  for (const i of order.slice(0, 4000)) s.world.paintSidewalk(i % COLS, Math.floor(i / COLS), 3, s.budgetCells);
});
