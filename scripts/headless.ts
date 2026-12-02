// Dev tool: run the sim without a browser and print rough stats.
//   npm run headless -- [seed] [ticks]      (env: WALKERS=300 WEATHER=rain)
import { Sim } from "../src/sim";
import { DAY_TICKS, T, type Weather } from "../src/config";
import { formatClock } from "../src/demand";

const seed = Number(process.argv[2] ?? 20261202);
const total = Number(process.argv[3] ?? DAY_TICKS);
const sim = new Sim(seed);
if (process.env.WALKERS) sim.setWalkerCount(Number(process.env.WALKERS));
if (process.env.WEATHER) sim.params.weather = process.env.WEATHER as Weather;
if (process.env.NOPAVE) sim.params.pavingEnabled = false;
const t0 = performance.now();
const every = Math.floor(total / 8);
for (let k = 1; k <= total; k++) {
  sim.step();
  if (k % every === 0 || k === total) {
    const c = new Array(10).fill(0) as number[];
    let mud = 0;
    for (let i = 0; i < sim.world.terrain.length; i++) {
      c[sim.world.terrain[i]!]!++;
      if (sim.world.mud[i]! > 0.3) mud++;
    }
    const s = sim.score();
    const out = sim.agents.visible ? Array.from({ length: sim.agents.count }, (_, i) => i).filter((i) => sim.agents.visible(i)).length : 0;
    console.log(
      `${formatClock(sim.clockHour)} ${sim.periodName.padEnd(15)} out=${String(out).padStart(3)} tramp=${c[T.TRAMPLED]} dirt=${c[T.DIRT]} paved=${c[T.PAVED]} mud=${mud} ` +
        `trips=${sim.stats.completed} onPave=${(s.pave * 100).toFixed(0)}% lawn=${(s.lawn * 100).toFixed(1)}% score=${s.overall} ` +
        `ms/tick=${((performance.now() - t0) / k).toFixed(2)}`,
    );
  }
}
