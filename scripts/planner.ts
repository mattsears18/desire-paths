// Dev tool: does drawing sidewalks along likely routes beat leaving the lawn alone?
import { Sim } from "../src/sim";
import { bresenham } from "../src/world";
import { COLS } from "../src/config";

function run(label: string, build: (s: Sim) => void, seed = 20261202): void {
  const sim = new Sim(seed);
  sim.params.pavingEnabled = false;
  build(sim);
  sim.startDay();
  let d = null;
  while (!d) d = sim.runDayChunk(1000);
  const sc = sim.score();
  console.log(`${label.padEnd(22)} built=${sc.used}m pave=${(d.pave * 100).toFixed(0)}% lawn=${(d.lawnAfter * 100).toFixed(0)}% score=${d.overall} (live ${sc.overall})`);
}

run("no sidewalks", () => {});
run("door-to-door chain", (s) => {
  const doors = s.world.doorCells.slice().sort((a, b) => (a % COLS) - (b % COLS));
  for (let k = 0; k + 1 < doors.length; k++) {
    const a = doors[k]!, b = doors[k + 1]!;
    for (const [x, y] of bresenham(a % COLS, Math.floor(a / COLS), b % COLS, Math.floor(b / COLS))) s.world.paintSidewalk(x, y, s.budget);
  }
});
run("one hub spoke set", (s) => {
  const doors = s.world.doorCells;
  const hub = doors[0]!;
  for (const b of doors.slice(1)) {
    for (const [x, y] of bresenham(hub % COLS, Math.floor(hub / COLS), b % COLS, Math.floor(b / COLS))) s.world.paintSidewalk(x, y, s.budget);
  }
});

// Ceiling check: pave the cells a free-running day wore down the most.
const learner = new Sim(20261202);
learner.params.pavingEnabled = false;
for (let k = 0; k < 3000; k++) learner.step();
const order = Array.from(learner.world.wear.keys()).sort((a, b) => learner.world.wear[b]! - learner.world.wear[a]!);
run("pave the worn trails", (s) => {
  for (const i of order.slice(0, 700)) s.world.paintSidewalk(i % COLS, Math.floor(i / COLS), s.budget);
});
