# Desire Paths

**Play it: https://mattsears18.github.io/desire-paths/**

A browser game about how informal trails form. People walk between building doors across an open park. Worn ground attracts more walkers, so shortcuts snowball into trails. In **Planner** mode you try to get ahead of them: draw sidewalks where people will want to walk, keep the lawn green, and stay inside a budget.

This is a from-scratch TypeScript app (Vite, no framework). [DesirePathSim](https://github.com/mattsears18/DesirePathSim) was a reference for the idea only; no code was copied.

## How to play

- **Sandbox**: watch trails form. Traffic can pave heavily worn dirt on its own.
- **Planner**: auto-paving is off (re-enable under *Tuning*). Pick **Pave** and drag to draw sidewalk — 1 cell = 1 m, with a 600 m budget. Right-click-drag erases sidewalk and refunds it.
- **Building** / **Hedge** change the layout (shift-click always plants a hedge; right-click removes things). Walkers re-plan when you do.
- **Run 1 day** fast-forwards 3,000 ticks and shows a summary. The score rewards:
  - **Trips on pavement** — share of recent walking distance on sidewalk or paved ground (55%)
  - **Lawn health** — green coverage; trampled grass counts half, dirt and pavement count zero (35%)
  - **Budget** — leftover sidewalk budget, as a small tie-breaker (10%)
- Your best day per seed is remembered in the browser. The seed is in the URL (`?seed=123`), so a puzzle is shareable.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # typecheck + static bundle in site/ (relative paths, base './')
```

`npm run headless -- [seed] [ticks]` runs the sim in Node and prints terrain counts and timing. `npm run planner-check` compares a few canned sidewalk layouts against doing nothing, which is handy when retuning the score.

Pushes to `main` deploy `site/` to GitHub Pages via `.github/workflows/pages.yml`.

## How it works

**World.** A 200×130 grid in typed arrays: `terrain` (grass, trampled, dirt, auto-paved, sidewalk, building, water, hedge), `wear` (Float32, long-lived) and `presence` (Float32, a short-lived footfall trail). A seeded Mulberry32 generator lays out a pond, hedges and 6–8 buildings, each with one or two doors on its sides.

**Walkers.** Struct-of-arrays agents with a personality that sets speed, how much they dislike lawn, how large a shortcut they'll take, steering noise, how strongly they follow others, and whether they take wander-stops:

| Personality | Behaviour |
|---|---|
| Hurried | fast, cuts across lawn, mostly ignores the crowd |
| Commuter | balanced |
| Leisurely | slow, sticks to paths, strongly follows footprints |
| Wanderer | noisy steering, sniff-around detours |

**Planning.** Each leg is an 8-directional A* (binary heap) where a cell's cost is its terrain base cost divided by `1 + wearAttraction·wear + social·presence`, so established trails *and* very recent footfall pull people in. The grid path is then **string-pulled**: runs of cells are replaced by straight any-angle segments when the line has clearance and costs no more than `tol ×` the path it replaces (`tol` is the personality's shortcut appetite). Walkers then steer toward those waypoints with smoothed turning and an Ornstein–Uhlenbeck wobble, which is what bends the trails into organic curves. People on pavement walk straighter than on grass.

**Wear.** Each step deposits wear and presence into a 3×3 kernel (centre-weighted), so trails widen with traffic. Per tick, wear decays and presence fades fast. Terrain moves grass → trampled → dirt → (optionally) paved as wear crosses thresholds, and reverts at lower thresholds, so recovery is slow (hysteresis). Sidewalks never change.

**Loop and rendering.** Fixed 30 Hz simulation independent of frame rate; the speed slider changes ticks per second. A* runs on the main thread with a per-tick call budget; it measured ~1 ms/tick at 300 walkers, so no worker was needed yet. Rendering is Canvas 2D: one pixel per cell coloured from continuous wear, scaled with bilinear smoothing, plus film grain; buildings, ponds and hedges are drawn crisply into a cached layer.

## Layout

```
src/config.ts     grid, terrain ids and costs, personalities, tuning constants
src/rng.ts        seeded PRNG and URL seed
src/world.ts      grid, generation, doors, editing, wear/presence deposit
src/heap.ts       binary min-heap
src/pathfind.ts   A* and string-pulling
src/agents.ts     walkers: trips, steering, personalities
src/stats.ts      rolling trip stats for the score
src/sim.ts        fixed-step loop, wear model, scoring, day runner
src/render.ts     Canvas 2D
src/main.ts       UI and frame loop
scripts/          headless sim runners
```

## Known limits

- Buildings can't be moved once placed; remove and re-place them.
- Sidewalks are one cell wide, so people sometimes wear a dirt trail beside them.
- A* is on the main thread; very large edits re-plan walkers gradually (a few per tick) instead of instantly.
