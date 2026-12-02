import { MAX_WALKERS } from "./config";
import { parseSeedFromUrl, randomSeed, setSeedInUrl } from "./rng";
import { Renderer } from "./render";
import { Sim } from "./sim";

const stage = document.querySelector<HTMLElement>("#stage")!;
const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
const sim = new Sim(parseSeedFromUrl());
const renderer = new Renderer(canvas);
setSeedInUrl(sim.seed);

type Tool = "building" | "hedge";
let tool: Tool = "building";

const el = {
  walkers: document.querySelector<HTMLInputElement>("#walkers")!,
  speed: document.querySelector<HTMLInputElement>("#speed")!,
  decay: document.querySelector<HTMLInputElement>("#decay")!,
  dirt: document.querySelector<HTMLInputElement>("#dirt")!,
  pave: document.querySelector<HTMLInputElement>("#pave")!,
  paving: document.querySelector<HTMLInputElement>("#paving")!,
  seed: document.querySelector<HTMLInputElement>("#seed")!,
  pause: document.querySelector<HTMLButtonElement>("#pause")!,
  reset: document.querySelector<HTMLButtonElement>("#reset")!,
  newSeed: document.querySelector<HTMLButtonElement>("#new-seed")!,
  toolBuilding: document.querySelector<HTMLButtonElement>("#tool-building")!,
  toolHedge: document.querySelector<HTMLButtonElement>("#tool-hedge")!,
  valWalkers: document.querySelector("#val-walkers")!,
  valSpeed: document.querySelector("#val-speed")!,
  valDecay: document.querySelector("#val-decay")!,
  valDirt: document.querySelector("#val-dirt")!,
  valPave: document.querySelector("#val-pave")!,
  statTick: document.querySelector("#stat-tick")!,
  statWalkers: document.querySelector("#stat-walkers")!,
  statPaved: document.querySelector("#stat-paved")!,
  statFps: document.querySelector("#stat-fps")!,
};

function syncParamsToControls(): void {
  const p = sim.params;
  el.walkers.value = String(p.walkerCount);
  el.speed.value = String(p.speed);
  el.decay.value = String(p.decayRate);
  el.dirt.value = String(p.dirtThreshold);
  el.pave.value = String(p.paveThreshold);
  el.paving.checked = p.pavingEnabled;
  el.seed.value = String(sim.seed);
  refreshLabels();
}

function refreshLabels(): void {
  el.valWalkers.textContent = String(sim.params.walkerCount);
  const speed = Number(sim.params.speed);
  el.valSpeed.textContent = `${speed.toFixed(speed % 1 === 0 ? 1 : 2)}×`;
  el.valDecay.textContent = sim.params.decayRate.toFixed(3);
  el.valDirt.textContent = String(sim.params.dirtThreshold);
  el.valPave.textContent = String(sim.params.paveThreshold);
}

el.walkers.addEventListener("input", () => {
  const n = clampInt(el.walkers.value, 0, MAX_WALKERS);
  sim.setWalkerCount(n);
  refreshLabels();
});
el.speed.addEventListener("input", () => {
  sim.params.speed = Number(el.speed.value);
  refreshLabels();
});
el.decay.addEventListener("input", () => {
  sim.params.decayRate = Number(el.decay.value);
  refreshLabels();
});
el.dirt.addEventListener("input", () => {
  sim.params.dirtThreshold = Number(el.dirt.value);
  refreshLabels();
});
el.pave.addEventListener("input", () => {
  sim.params.paveThreshold = Number(el.pave.value);
  refreshLabels();
});
el.paving.addEventListener("change", () => {
  sim.params.pavingEnabled = el.paving.checked;
});

el.pause.addEventListener("click", () => {
  sim.paused = !sim.paused;
  el.pause.textContent = sim.paused ? "Resume" : "Pause";
  el.pause.classList.toggle("paused", sim.paused);
});

el.reset.addEventListener("click", () => {
  const seed = parseSeedInput(el.seed.value, sim.seed);
  sim.reset(seed);
  setSeedInUrl(sim.seed);
  el.seed.value = String(sim.seed);
});

el.newSeed.addEventListener("click", () => {
  const seed = randomSeed();
  sim.reset(seed);
  setSeedInUrl(sim.seed);
  el.seed.value = String(sim.seed);
});

el.seed.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const seed = parseSeedInput(el.seed.value, sim.seed);
  sim.reset(seed);
  setSeedInUrl(sim.seed);
  el.seed.value = String(sim.seed);
});

function setTool(next: Tool): void {
  tool = next;
  el.toolBuilding.classList.toggle("active", tool === "building");
  el.toolHedge.classList.toggle("active", tool === "hedge");
}

el.toolBuilding.addEventListener("click", () => setTool("building"));
el.toolHedge.addEventListener("click", () => setTool("hedge"));

canvas.addEventListener("pointerdown", (e) => {
  const cell = renderer.cellAtEvent(e);
  if (!cell) return;
  if (e.button === 2) {
    e.preventDefault();
    if (sim.world.removeAt(cell.x, cell.y)) sim.afterEdit();
    return;
  }
  if (e.button !== 0) return;
  const hedge = e.shiftKey || tool === "hedge";
  const ok = hedge
    ? sim.world.placeHedgeAt(cell.x, cell.y)
    : sim.world.placeBuildingAt(cell.x, cell.y);
  if (ok) sim.afterEdit();
});

canvas.addEventListener("contextmenu", (e) => e.preventDefault());

function resize(): void {
  renderer.resize(stage);
}

window.addEventListener("resize", resize);
resize();
syncParamsToControls();

let last = performance.now();
let fps = 0;
let fpsFrames = 0;
let fpsWindow = 0;

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  sim.advance(dt);
  renderer.draw(sim);

  fpsFrames++;
  fpsWindow += dt;
  if (fpsWindow >= 0.4) {
    fps = fpsFrames / fpsWindow;
    fpsFrames = 0;
    fpsWindow = 0;
    el.statTick.textContent = String(sim.tickCount);
    el.statWalkers.textContent = String(sim.agents.count);
    el.statPaved.textContent = `${(sim.pavedRatio() * 100).toFixed(1)}%`;
    el.statFps.textContent = fps.toFixed(0);
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

function parseSeedInput(raw: string, fallback: number): number {
  const s = raw.trim();
  if (s === "") return fallback;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  // hashString is used via reset path in rng — import it for non-numeric seeds
  return hashText(s);
}

function hashText(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function clampInt(raw: string, lo: number, hi: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

