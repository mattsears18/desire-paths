import { DAY_TICKS, MAX_WALKERS } from "./config";
import { hashString, parseSeedFromUrl, randomSeed, setSeedInUrl } from "./rng";
import { Renderer, type Hover, type Tool } from "./render";
import { Sim, type DaySummary, type Mode } from "./sim";
import { bresenham } from "./world";

const $ = <T extends HTMLElement>(sel: string): T => {
  const e = document.querySelector<T>(sel);
  if (!e) throw new Error(`missing ${sel}`);
  return e;
};

const stage = $("#stage");
const canvas = $<HTMLCanvasElement>("#view");
const sim = new Sim(parseSeedFromUrl());
const renderer = new Renderer(canvas);
setSeedInUrl(sim.seed);

let tool: Tool = "building";
let hover: Hover | null = null;

const el = {
  walkers: $<HTMLInputElement>("#walkers"),
  speed: $<HTMLInputElement>("#speed"),
  social: $<HTMLInputElement>("#social"),
  decay: $<HTMLInputElement>("#decay"),
  dirt: $<HTMLInputElement>("#dirt"),
  pave: $<HTMLInputElement>("#pave"),
  paving: $<HTMLInputElement>("#paving"),
  seed: $<HTMLInputElement>("#seed"),
  pause: $<HTMLButtonElement>("#pause"),
  reset: $<HTMLButtonElement>("#reset"),
  newSeed: $<HTMLButtonElement>("#new-seed"),
  runDay: $<HTMLButtonElement>("#run-day"),
  modeSandbox: $<HTMLButtonElement>("#mode-sandbox"),
  modePlanner: $<HTMLButtonElement>("#mode-planner"),
  tools: {
    building: $<HTMLButtonElement>("#tool-building"),
    hedge: $<HTMLButtonElement>("#tool-hedge"),
    pave: $<HTMLButtonElement>("#tool-pave"),
  } as Record<Tool, HTMLButtonElement>,
  valWalkers: $("#val-walkers"),
  valSpeed: $("#val-speed"),
  valSocial: $("#val-social"),
  valDecay: $("#val-decay"),
  valDirt: $("#val-dirt"),
  valPave: $("#val-pave"),
  statTick: $("#stat-tick"),
  statWalkers: $("#stat-walkers"),
  statPaved: $("#stat-paved"),
  statFps: $("#stat-fps"),
  scPave: $("#sc-pave"),
  scLawn: $("#sc-lawn"),
  scBudget: $("#sc-budget"),
  scOverall: $("#sc-overall"),
  scBest: $("#sc-best"),
  barPave: $("#bar-pave"),
  barLawn: $("#bar-lawn"),
  barBudget: $("#bar-budget"),
  dayProgress: $("#day-progress"),
  dayBar: $("#day-bar"),
  dayOverlay: $("#day-overlay"),
  dayTitle: $("#day-title"),
  dayScore: $("#day-score"),
  dayList: $("#day-list"),
  dayClose: $("#day-close"),
};

// ---- controls

function refreshLabels(): void {
  const p = sim.params;
  el.valWalkers.textContent = String(p.walkerCount);
  el.valSpeed.textContent = `${p.speed.toFixed(p.speed % 1 === 0 ? 1 : 2)}×`;
  el.valSocial.textContent = p.social.toFixed(1);
  el.valDecay.textContent = p.decayRate.toFixed(4);
  el.valDirt.textContent = String(p.dirtThreshold);
  el.valPave.textContent = String(p.paveThreshold);
}

function syncParamsToControls(): void {
  const p = sim.params;
  el.walkers.value = String(p.walkerCount);
  el.speed.value = String(p.speed);
  el.social.value = String(p.social);
  el.decay.value = String(p.decayRate);
  el.dirt.value = String(p.dirtThreshold);
  el.pave.value = String(p.paveThreshold);
  el.paving.checked = p.pavingEnabled;
  el.seed.value = String(sim.seed);
  refreshLabels();
}

el.walkers.addEventListener("input", () => {
  sim.setWalkerCount(clampInt(el.walkers.value, 0, MAX_WALKERS));
  refreshLabels();
});
el.speed.addEventListener("input", () => { sim.params.speed = Number(el.speed.value); refreshLabels(); });
el.social.addEventListener("input", () => { sim.params.social = Number(el.social.value); refreshLabels(); });
el.decay.addEventListener("input", () => { sim.params.decayRate = Number(el.decay.value); refreshLabels(); });
el.dirt.addEventListener("input", () => { sim.params.dirtThreshold = Number(el.dirt.value); refreshLabels(); });
el.pave.addEventListener("input", () => { sim.params.paveThreshold = Number(el.pave.value); refreshLabels(); });
el.paving.addEventListener("change", () => { sim.params.pavingEnabled = el.paving.checked; });

el.pause.addEventListener("click", () => {
  sim.paused = !sim.paused;
  el.pause.textContent = sim.paused ? "Resume" : "Pause";
  el.pause.classList.toggle("paused", sim.paused);
});

function newWorld(seed: number): void {
  sim.reset(seed);
  setSeedInUrl(sim.seed);
  el.seed.value = String(sim.seed);
  el.dayOverlay.hidden = true;
  updateScore(true);
}
el.reset.addEventListener("click", () => newWorld(parseSeedInput(el.seed.value, sim.seed)));
el.newSeed.addEventListener("click", () => newWorld(randomSeed()));
el.seed.addEventListener("keydown", (e) => {
  if (e.key === "Enter") newWorld(parseSeedInput(el.seed.value, sim.seed));
});

function setTool(next: Tool): void {
  tool = next;
  for (const k of Object.keys(el.tools) as Tool[]) el.tools[k].classList.toggle("active", k === tool);
}
for (const k of Object.keys(el.tools) as Tool[]) el.tools[k].addEventListener("click", () => setTool(k));

function setMode(mode: Mode): void {
  sim.mode = mode;
  el.modeSandbox.classList.toggle("active", mode === "sandbox");
  el.modePlanner.classList.toggle("active", mode === "planner");
  // Planner mode: you are the one building paths, so traffic doesn't pave on its own (toggle to override).
  sim.params.pavingEnabled = mode === "sandbox";
  el.paving.checked = sim.params.pavingEnabled;
  if (mode === "planner") setTool("pave");
}
el.modeSandbox.addEventListener("click", () => setMode("sandbox"));
el.modePlanner.addEventListener("click", () => setMode("planner"));

// ---- canvas editing

let painting: "pave" | "erase" | null = null;
let lastCell: { x: number; y: number } | null = null;
let overBudgetFlash = 0;

function paveCell(x: number, y: number): void {
  const r = sim.world.paintSidewalk(x, y, sim.budget);
  if (r < 0) overBudgetFlash = performance.now() + 700;
}

function strokeTo(x: number, y: number): void {
  const from = lastCell ?? { x, y };
  for (const [cx, cy] of bresenham(from.x, from.y, x, y)) {
    if (painting === "pave") paveCell(cx, cy);
    else if (painting === "erase") sim.world.eraseSidewalk(cx, cy);
  }
  lastCell = { x, y };
}

canvas.addEventListener("pointerdown", (e) => {
  if (sim.dayActive) return;
  const cell = renderer.cellAtEvent(e);
  if (!cell) return;
  e.preventDefault();
  if (e.button === 2) {
    if (tool === "pave") {
      painting = "erase";
      lastCell = null;
      canvas.setPointerCapture(e.pointerId);
      strokeTo(cell.x, cell.y);
    } else {
      sim.afterEdit(sim.world.removeAt(cell.x, cell.y));
    }
    return;
  }
  if (e.button !== 0) return;
  const t: Tool = e.shiftKey ? "hedge" : tool;
  if (t === "pave") {
    painting = "pave";
    lastCell = null;
    canvas.setPointerCapture(e.pointerId);
    strokeTo(cell.x, cell.y);
  } else if (t === "hedge") {
    if (sim.world.placeHedgeAt(cell.x, cell.y)) sim.afterEdit(2);
  } else if (sim.world.placeBuildingAt(cell.x, cell.y)) {
    sim.afterEdit(2);
  }
});

canvas.addEventListener("pointermove", (e) => {
  const cell = renderer.cellAtEvent(e);
  hover = cell ? { x: cell.x, y: cell.y, tool: e.shiftKey ? "hedge" : tool } : null;
  if (painting && cell && !sim.dayActive) strokeTo(cell.x, cell.y);
});
const endStroke = (): void => { painting = null; lastCell = null; };
canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);
canvas.addEventListener("pointerleave", () => { hover = null; });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// ---- score + day

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

const bestKey = (): string => `desire-paths-best-${sim.seed}`;
function bestScore(): number {
  try {
    return Number(localStorage.getItem(bestKey()) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function updateScore(force = false): void {
  void force;
  const s = sim.score();
  el.scPave.textContent = s.pave < 0 ? "—" : pct(s.pave);
  el.barPave.style.width = s.pave < 0 ? "0%" : pct(s.pave);
  el.scLawn.textContent = pct(s.lawn);
  el.barLawn.style.width = pct(s.lawn);
  el.scBudget.textContent = `${s.used} / ${s.budget} m`;
  el.barBudget.style.width = pct(Math.min(1, s.used / s.budget));
  el.barBudget.classList.toggle("over", performance.now() < overBudgetFlash || s.used >= s.budget);
  el.scOverall.textContent = s.overall < 0 ? "—" : String(s.overall);
  const best = bestScore();
  el.scBest.textContent = best > 0 ? `best day: ${best}` : "";
}

function showSummary(d: DaySummary): void {
  el.dayTitle.textContent = `Day ${d.day} complete`;
  el.dayScore.textContent = d.overall < 0 ? "—" : String(d.overall);
  const rows: [string, string][] = [
    ["Trips completed", String(d.trips)],
    ["Walking on pavement", pct(d.pave)],
    ["Lawn health", `${pct(d.lawnBefore)} → ${pct(d.lawnAfter)}`],
    ["Sidewalk built", `${d.used} / ${d.budget} m`],
  ];
  el.dayList.replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  el.dayOverlay.hidden = false;
  if (d.overall > bestScore()) {
    try {
      localStorage.setItem(bestKey(), String(d.overall));
    } catch {
      /* private mode: skip */
    }
  }
}

function setBusy(busy: boolean): void {
  el.runDay.disabled = busy;
  el.reset.disabled = busy;
  el.newSeed.disabled = busy;
  el.dayProgress.hidden = !busy;
}

el.runDay.addEventListener("click", () => {
  if (sim.dayActive) return;
  el.dayOverlay.hidden = true;
  sim.paused = false;
  el.pause.textContent = "Pause";
  sim.startDay();
  setBusy(true);
});
el.dayClose.addEventListener("click", () => { el.dayOverlay.hidden = true; });

// ---- main loop

function resize(): void {
  renderer.resize(stage);
}
window.addEventListener("resize", resize);
resize();
syncParamsToControls();
updateScore();

let last = performance.now();
let fpsFrames = 0;
let fpsWindow = 0;
let uiWindow = 0;

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  if (sim.dayActive) {
    const done = sim.runDayChunk(22);
    el.dayBar.style.width = `${(100 * (1 - sim.dayTicksLeft / DAY_TICKS)).toFixed(0)}%`;
    if (done) {
      setBusy(false);
      updateScore();
      showSummary(done);
    }
  } else {
    sim.advance(dt);
  }
  renderer.draw(sim, sim.dayActive ? null : hover);

  fpsFrames++;
  fpsWindow += dt;
  uiWindow += dt;
  if (uiWindow >= 0.25) {
    uiWindow = 0;
    updateScore();
    el.statTick.textContent = String(sim.tickCount);
    el.statWalkers.textContent = String(sim.agents.count);
    let pavedCells = 0;
    const terrain = sim.world.terrain;
    for (let i = 0; i < terrain.length; i++) if (terrain[i] === 2 || terrain[i] === 7) pavedCells++;
    el.statPaved.textContent = `${((pavedCells / terrain.length) * 100).toFixed(1)}%`;
  }
  if (fpsWindow >= 0.5) {
    el.statFps.textContent = (fpsFrames / fpsWindow).toFixed(0);
    fpsFrames = 0;
    fpsWindow = 0;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function parseSeedInput(raw: string, fallback: number): number {
  const s = raw.trim();
  if (s === "") return fallback;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  return hashString(s);
}

function clampInt(raw: string, lo: number, hi: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

// Test hook so headless runs can drive the sim without clicking: window.__dp
(window as unknown as { __dp: unknown }).__dp = { sim, setMode, setTool };
