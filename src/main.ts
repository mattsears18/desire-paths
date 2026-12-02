import { CELLS_PER_M2, DAY_TICKS, KINDS, MAX_WALKERS, PLACEABLE_KINDS, type Weather } from "./config";
import { formatClock } from "./demand";
import { hashString, parseSeedFromUrl, randomSeed, setSeedInUrl } from "./rng";
import { Renderer, type Hover, type Tool } from "./render";
import { Renderer3D } from "./render3d";
import { Sim, type DaySummary, type Mode } from "./sim";
import { bresenham } from "./world";
import { initMobile } from "./mobile";

const $ = <T extends HTMLElement>(sel: string): T => {
  const e = document.querySelector<T>(sel);
  if (!e) throw new Error(`missing ${sel}`);
  return e;
};

const stage = $("#stage");
const camHelp = $("#cam-help");
const canvas = $<HTMLCanvasElement>("#view");
const sim = new Sim(parseSeedFromUrl());
function makeRenderer(): Renderer | Renderer3D {
  try {
    return new Renderer3D(canvas);
  } catch (err) {
    // No WebGL: fall back to the flat 2D view so the game still works.
    console.warn("WebGL unavailable, using the 2D view", err);
    return new Renderer(canvas);
  }
}
const renderer = makeRenderer();
setSeedInUrl(sim.seed);

let tool: Tool = "view";
let placeKind: number = PLACEABLE_KINDS[0]!;
let braceWidthM = 3; // sidewalk width in metres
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
    view: $<HTMLButtonElement>("#tool-view"),
    building: $<HTMLButtonElement>("#tool-building"),
    tree: $<HTMLButtonElement>("#tool-tree"),
    hedge: $<HTMLButtonElement>("#tool-hedge"),
    pave: $<HTMLButtonElement>("#tool-pave"),
  } as Record<Tool, HTMLButtonElement>,
  subBuilding: $("#sub-building"),
  subPave: $("#sub-pave"),
  kindName: $("#kind-name"),
  valWalkers: $("#val-walkers"),
  valSpeed: $("#val-speed"),
  valSocial: $("#val-social"),
  valDecay: $("#val-decay"),
  valDirt: $("#val-dirt"),
  valPave: $("#val-pave"),
  wear: $<HTMLInputElement>("#wear"),
  valWear: $("#val-wear"),
  statTick: $("#stat-tick"),
  statWalkers: $("#stat-walkers"),
  statPaved: $("#stat-paved"),
  statFps: $("#stat-fps"),
  scPave: $("#sc-pave"),
  scLawn: $("#sc-lawn"),
  scEff: $("#sc-eff"),
  scBudget: $("#sc-budget"),
  scOverall: $("#sc-overall"),
  scBest: $("#sc-best"),
  barPave: $("#bar-pave"),
  barLawn: $("#bar-lawn"),
  barEff: $("#bar-eff"),
  barBudget: $("#bar-budget"),
  dayProgress: $("#day-progress"),
  dayBar: $("#day-bar"),
  dayOverlay: $("#day-overlay"),
  dayTitle: $("#day-title"),
  dayScore: $("#day-score"),
  dayList: $("#day-list"),
  dayClose: $("#day-close"),
  hudClock: $("#hud-clock"),
  hudPeriod: $("#hud-period"),
  hudWeather: $("#hud-weather"),
  sheetClock: $("#sheet-clock"),
  sheetPeriod: $("#sheet-period"),
  sheetWeather: $("#sheet-weather"),
  sheetScore: $("#sheet-score"),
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
  el.valWear.textContent = p.wearDeposit.toFixed(2);
}

function syncParamsToControls(): void {
  const p = sim.params;
  el.walkers.value = String(p.walkerCount);
  el.speed.value = String(p.speed);
  el.social.value = String(p.social);
  el.decay.value = String(p.decayRate);
  el.dirt.value = String(p.dirtThreshold);
  el.pave.value = String(p.paveThreshold);
  el.wear.value = String(p.wearDeposit);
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
el.wear.addEventListener("input", () => { sim.params.wearDeposit = Number(el.wear.value); refreshLabels(); });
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
  updateScore();
}
el.reset.addEventListener("click", () => newWorld(parseSeedInput(el.seed.value, sim.seed)));
el.newSeed.addEventListener("click", () => newWorld(randomSeed()));
el.seed.addEventListener("keydown", (e) => {
  if (e.key === "Enter") newWorld(parseSeedInput(el.seed.value, sim.seed));
});

function setTool(next: Tool): void {
  tool = next;
  for (const k of Object.keys(el.tools) as Tool[]) el.tools[k].classList.toggle("active", k === tool);
  el.subBuilding.hidden = tool !== "building";
  el.subPave.hidden = tool !== "pave";
  if (renderer instanceof Renderer3D) renderer.setLeftOrbit(tool === "view");
  canvas.classList.toggle("orbit", tool === "view");
  camHelp.textContent = tool === "view" ? "Drag: orbit · Right-drag: pan · Wheel: zoom" : "Right-drag: orbit · Right-click: remove · Middle-drag: pan · Wheel: zoom";
}
for (const k of Object.keys(el.tools) as Tool[]) el.tools[k].addEventListener("click", () => setTool(k));

for (const b of el.subBuilding.querySelectorAll<HTMLButtonElement>("button[data-kind]")) {
  b.addEventListener("click", () => {
    placeKind = Number(b.dataset.kind);
    el.kindName.textContent = KINDS[placeKind]!.name;
    for (const o of el.subBuilding.querySelectorAll("button")) o.classList.toggle("active", o === b);
  });
}
for (const b of el.subPave.querySelectorAll<HTMLButtonElement>("button[data-width]")) {
  b.addEventListener("click", () => {
    braceWidthM = Number(b.dataset.width);
    for (const o of el.subPave.querySelectorAll("button")) o.classList.toggle("active", o === b);
  });
}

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

function setWeather(w: Weather): void {
  sim.params.weather = w;
  for (const b of document.querySelectorAll<HTMLButtonElement>("button[data-weather]")) {
    b.classList.toggle("active", b.dataset.weather === w);
  }
}
for (const b of document.querySelectorAll<HTMLButtonElement>("button[data-weather]")) {
  b.addEventListener("click", () => setWeather(b.dataset.weather as Weather));
}

// ---- canvas editing

let painting: "pave" | "erase" | null = null;
let lastCell: { x: number; y: number } | null = null;
let overBudgetFlash = 0;

const brushRadius = (): number => braceWidthM; // 1 m = 2 cells, so radius in cells == width in metres

function strokeTo(x: number, y: number): void {
  const from = lastCell ?? { x, y };
  for (const [cx, cy] of bresenham(from.x, from.y, x, y)) {
    if (painting === "pave") {
      if (sim.world.paintSidewalk(cx, cy, brushRadius(), sim.budgetCells) < 0) overBudgetFlash = performance.now() + 700;
    } else if (painting === "erase") sim.world.eraseSidewalk(cx, cy, brushRadius());
  }
  lastCell = { x, y };
}

// In 3D, the right button orbits; a right-click that doesn't drag removes / erases.
let rightDown: { x: number; y: number } | null = null;

let touchPaint = 0; // how many touches are currently down on the canvas
canvas.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch") touchPaint++;
  if (sim.dayActive) return;
  const t: Tool = e.shiftKey ? "hedge" : tool;
  const cell = renderer.cellAtEvent(e);
  if (e.button === 2) {
    if (renderer.orbits) {
      rightDown = { x: e.clientX, y: e.clientY };
      return;
    }
    if (!cell) return;
    e.preventDefault();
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
  if (e.button !== 0 || t === "view") return;
  // A second finger is for orbit/zoom, not painting.
  if (e.pointerType === "touch" && (touchPaint > 1 || !e.isPrimary)) {
    painting = null;
    lastCell = null;
    return;
  }
  // Don't let OrbitControls swallow a mouse click while an edit tool is active.
  // Touch is left alone so a two-finger gesture can still reach the camera.
  if (e.pointerType !== "touch") {
    e.preventDefault();
    e.stopPropagation();
  }
  if (!cell) return;
  if (t === "pave") {
    painting = e.altKey || e.ctrlKey ? "erase" : "pave";
    lastCell = null;
    canvas.setPointerCapture(e.pointerId);
    strokeTo(cell.x, cell.y);
  } else if (t === "hedge") {
    if (sim.world.placeHedgeAt(cell.x, cell.y)) sim.afterEdit(2);
  } else if (t === "tree") {
    if (sim.world.placeTreeAt(cell.x, cell.y)) sim.afterEdit(2);
  } else if (sim.world.placeBuildingAt(cell.x, cell.y, placeKind)) {
    sim.afterEdit(2);
  }
}, { capture: true });

canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" && (touchPaint > 1 || !e.isPrimary)) return;
  const cell = renderer.cellAtEvent(e);
  const t: Tool = e.shiftKey ? "hedge" : tool;
  hover = cell && t !== "view" ? { x: cell.x, y: cell.y, tool: t, kind: placeKind, brush: brushRadius() } : null;
  if (painting && cell && !sim.dayActive) strokeTo(cell.x, cell.y);
});
const endStroke = (e: PointerEvent): void => {
  if (e.pointerType === "touch") touchPaint = Math.max(0, touchPaint - 1);
  if (rightDown && e.button === 2) {
    const moved = Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y);
    rightDown = null;
    const cell = renderer.cellAtEvent(e);
    if (moved < 5 && cell && !sim.dayActive && tool !== "view") {
      if (tool === "pave") sim.world.eraseSidewalk(cell.x, cell.y, brushRadius());
      else sim.afterEdit(sim.world.removeAt(cell.x, cell.y));
    }
  }
  painting = null;
  lastCell = null;
};
canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);
canvas.addEventListener("pointerleave", () => { hover = null; });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });

// ---- score + day

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

const bestKey = (): string => `desire-paths-r2-best-${sim.seed}`;
function bestScore(): number {
  try {
    return Number(localStorage.getItem(bestKey()) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function updateScore(): void {
  const s = sim.score();
  el.scPave.textContent = s.pave < 0 ? "—" : pct(s.pave);
  el.barPave.style.width = s.pave < 0 ? "0%" : pct(s.pave);
  el.scLawn.textContent = pct(s.lawn);
  el.barLawn.style.width = pct(s.lawn);
  el.scEff.textContent = s.usedM2 > 0 ? pct(s.eff) : "—";
  el.barEff.style.width = pct(s.eff);
  el.scBudget.textContent = `${Math.round(s.usedM2)} / ${s.budgetM2} m²`;
  el.barBudget.style.width = pct(Math.min(1, s.usedM2 / s.budgetM2));
  el.barBudget.classList.toggle("over", performance.now() < overBudgetFlash || s.usedM2 >= s.budgetM2);
  el.scOverall.textContent = s.overall < 0 ? "—" : String(s.overall);
  el.sheetScore.textContent = s.overall < 0 ? "—" : String(s.overall);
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
    ["Sidewalk in use", d.usedM2 > 0 ? pct(d.eff) : "—"],
    ["Sidewalk built", `${Math.round(d.usedM2)} / ${d.budgetM2} m²`],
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

const viewTop = $<HTMLButtonElement>("#view-top");
const viewReset = $<HTMLButtonElement>("#view-reset");
if (renderer instanceof Renderer3D) {
  const r3 = renderer;
  viewTop.addEventListener("click", () => {
    const top = r3.toggleTopDown();
    viewTop.classList.toggle("active", top);
    viewTop.textContent = top ? "Orbit view" : "Top view";
  });
  viewReset.addEventListener("click", () => {
    r3.resetView();
    viewTop.classList.remove("active");
    viewTop.textContent = "Top view";
  });
} else {
  $("#view-ctl").hidden = true;
  camHelp.hidden = true;
}

function resize(): void {
  renderer.resize(stage);
}
window.addEventListener("resize", resize);
const mobile = initMobile(resize);
resize();
syncParamsToControls();
setTool(tool);
updateScore();

let last = performance.now();
let fpsFrames = 0;
let fpsWindow = 0;
let uiWindow = 0;
let dayFrame = 0;

function updateHud(): void {
  const h = sim.clockHour;
  el.hudClock.textContent = formatClock(h);
  el.hudPeriod.textContent = sim.periodName;
  const night = h < 5.5 || h >= 20.5;
  const weather = sim.raining ? "☂ Rain" : night ? "☾ Dry" : "☀ Dry";
  el.hudWeather.textContent = weather;
  el.sheetClock.textContent = formatClock(h);
  el.sheetPeriod.textContent = sim.periodName;
  el.sheetWeather.textContent = weather;
}

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  if (sim.dayActive) {
    const done = sim.runDayChunk(30);
    el.dayBar.style.width = `${(100 * (1 - sim.dayTicksLeft / DAY_TICKS)).toFixed(0)}%`;
    if (done) {
      setBusy(false);
      updateScore();
      showSummary(done);
    }
  } else {
    sim.advance(dt);
  }
  // While fast-forwarding a day, draw every third frame so the sim gets most of the time.
  dayFrame = sim.dayActive ? dayFrame + 1 : 0;
  if (!sim.dayActive || dayFrame % 3 === 0) renderer.draw(sim, sim.dayActive ? null : hover);

  fpsFrames++;
  fpsWindow += dt;
  uiWindow += dt;
  if (uiWindow >= 0.25) {
    uiWindow = 0;
    updateScore();
    updateHud();
    el.statTick.textContent = String(sim.tickCount);
    let out = 0;
    for (let i = 0; i < sim.agents.count; i++) if (sim.agents.visible(i)) out++;
    el.statWalkers.textContent = `${out}/${sim.agents.count}`;
    let pavedCells = 0;
    const terrain = sim.world.terrain;
    for (let i = 0; i < terrain.length; i++) if (terrain[i] === 2 || terrain[i] === 7) pavedCells++;
    el.statPaved.textContent = `${Math.round(pavedCells / CELLS_PER_M2)} m²`;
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
(window as unknown as { __dp: unknown }).__dp = { sim, renderer, setMode, setTool, setWeather, brushRadius, strokeAt: (x: number, y: number, erase = false) => { painting = erase ? "erase" : "pave"; lastCell = null; strokeTo(x, y); painting = null; lastCell = null; }, mobile };
