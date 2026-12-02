// Dev tool: run the sim without a browser and print rough stats.
//   npm run headless -- [seed] [ticks]
import { Sim } from "../src/sim";
import { T } from "../src/config";

const seed = Number(process.argv[2] ?? 20261202);
const total = Number(process.argv[3] ?? 3000);
const sim = new Sim(seed);
if (process.env.WALKERS) sim.setWalkerCount(Number(process.env.WALKERS));
const t0 = performance.now();
for (let k = 1; k <= total; k++) {
  sim.step();
  if (k % 500 === 0 || k === total) {
    const c = new Array(8).fill(0) as number[];
    for (const t of sim.world.terrain) c[t]!++;
    const s = sim.score();
    console.log(
      `tick ${k} grass=${c[T.GRASS]} tramp=${c[T.TRAMPLED]} dirt=${c[T.DIRT]} paved=${c[T.PAVED]} ` +
        `trips=${sim.stats.completed} onPave=${(s.pave * 100).toFixed(0)}% lawn=${(s.lawn * 100).toFixed(1)}% ` +
        `score=${s.overall} ms/tick=${((performance.now() - t0) / k).toFixed(2)}`,
    );
  }
}
