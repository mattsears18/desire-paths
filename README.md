# Desire Paths

**Play it: https://mattsears18.github.io/desire-paths/**

A 3D browser game about how informal trails form. People walk between buildings and park gates on a realistic daily schedule, cut corners across the lawn, and wear it into trails. Worn ground attracts more walkers, so shortcuts snowball. In **Planner** mode you try to get ahead of them: draw sidewalks where people will want to walk, keep the lawn green, and stay inside a budget.

This is a from-scratch TypeScript app (Vite + Three.js, no UI framework). [DesirePathSim](https://github.com/mattsears18/DesirePathSim) was a reference for the idea only; no code was copied.

## How to play

- The world is a **160 × 100 m** park (0.5 m cells, 320 × 200 grid) with a pond, 19–25 trees whose canopies shade the grass, hedges, buildings (**H**ome, **O**ffice, **C**afé, **T**ransit stop, **S**chool) and gates on the park edge. A clock in the corner shows the time of day and weather.
- **On a phone**, the park fills the screen. Landscape is the main layout, with a slim menu on the right that you can open for the rest of the controls. In portrait a bottom sheet keeps a clock, score, tools and Run 1 day at the bottom; drag or tap it to open. iPhone browsers (Safari, Chrome, Firefox, Edge) cannot go full screen in the browser; Share → Add to Home Screen, then open the app from your home screen for full-screen landscape. Pinch and double-tap page zoom are blocked.
- **People & paths** (always visible in the side panel): walker count, speed, dirt and pave thresholds, and auto-paving. **Tuning** (open by default) has social following, grass recovery, and wear per step. Sidewalk width (2 m or 3 m) sits under the Pave tool.
- **Camera**: pick **View** and drag to orbit; the wheel zooms and right-drag pans. **Reset view** and **Top view** sit in the top-right corner. With an edit tool selected, right-drag orbits, middle-drag pans, and a right-click (without dragging) removes or erases.
- **Sandbox**: watch trails form. Pick **Rain** to turn worn ground to mud. Traffic can pave heavily worn dirt on its own.
- **Planner**: auto-paving is off (re-enable under *Tuning*). Pick **Pave**, choose a **2 m or 3 m** sidewalk width, and drag. Budget is **1,500 m²**. Right-click (or Alt/Ctrl-drag) erases sidewalk and refunds it.
- **Building** (pick a type), **Tree** and **Hedge** change the layout; right-click removes things. Edits work anywhere on the 3D ground (the cursor is raycast onto the terrain). Walkers re-plan when you do.
- **Run 1 day** fast-forwards a full 24 h (12,000 ticks) and shows a summary. The score (about 15 for doing nothing, 40–55 for a sensible but partial network, 80+ for paving the real desire lines) rewards:
  - **Trips on pavement** (65%): share of recent walking distance on paved ground, with the target set so that a good network scores well
  - **Sidewalk in use** (20%): how much of what you built people actually walk on
  - **Lawn health** (10%): green coverage; trampled grass counts half, dirt and pavement count zero
  - **Thrift** (5%): leftover budget, counted only if you built something
- Your best day per seed is remembered in the browser. The seed is in the URL (`?seed=123`), so a puzzle is shareable.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # typecheck + static bundle in site/ (relative paths, base './')
```

`npm run headless -- [seed] [ticks]` runs the sim in Node and prints per-period terrain counts, crowd size, and timing (`WEATHER=rain` forces rain, `NOPAVE=1` disables auto-paving). `npm run planner-check` compares canned sidewalk layouts against doing nothing, which is handy when retuning the score.

Pushes to `main` deploy `site/` to GitHub Pages via `.github/workflows/pages.yml`.

## How it works

**Scale and time.** One cell is 0.5 m. A walker is about 0.5 m wide and moves at 1.2–1.5 m/s (personality-dependent), with 0.1 s of physics per tick at a fixed 30 Hz. Walking is in real units; the clock is a **time-lapse** (12,000 ticks = 24 h) and each simulated walker stands in for a stream of people, so wear is amplified accordingly to make a day of foot traffic visible.

**World.** Typed arrays: `terrain` (grass, trampled, dirt, auto-paved, sidewalk, building, water, hedge, tree trunk, gate), `wear` and `presence` (Float32), `mud`, a per-cell `hardy` noise value (some cells resist wear more, which frays trail edges), and a canopy/shade layer. A seeded generator places the pond, trees, hedges and buildings, then repairs connectivity so every door can reach every other.

**Demand.** The day is split into periods (night, morning commute, mid-morning, lunch, afternoon, evening commute, late evening). Each has an activity level and destination weights by building type: the morning commute heads to offices, school and transit; lunch heads to cafés; the evening commute goes to homes and transit. Gates act as edge spawn points. People dwell indoors for a time inversely related to activity, so streets empty at night.

**Walkers.** Struct-of-arrays agents with a personality (speed, lawn aversion, shortcut appetite, steering noise, tendency to follow, detours, mud aversion). Some travel in side-by-side groups. They steer with a smoothed heading and an Ornstein–Uhlenbeck wobble, a keep-right bias, and **separation** from neighbours using a spatial hash.

| Personality | Behaviour |
|---|---|
| Hurried | fast, cuts across lawn, tolerates mud |
| Commuter | balanced |
| Leisurely | slow, sticks to paths, follows footprints, avoids mud |
| Wanderer | noisy steering, sniff-around detours |

**Collision.** A walker is treated as a disc about 0.24 m in radius (0.48 cells). Path smoothing only accepts a straight shortcut if that disc stays clear of hedges, water, buildings, tree trunks and the fence along the whole segment — not just the centre line — so people no longer cut through hedge corners and get stuck. Steering refuses any step whose disc would overlap an obstacle and instead slides along the wall; if someone still makes almost no progress for about four seconds, they are nudged to the nearest free cell and replan.

**Planning.** Each leg is an 8-directional A\* on the full 0.5 m grid with a binary heap. A cell costs its terrain base × `1 / (1 + wearA·wear + socialA·presence)` × `(1 + mudA·mud)`. Terrain costs are close together, so people only *mildly* prefer pavement and will happily cut across grass. The grid path is then **string-pulled** into any-angle segments with clearance checks and a per-personality cost tolerance, which is what produces straight lines and the classic **30–45° corner cut** where two sidewalks meet.

**Wear, trees and weather.** Each step deposits wear and presence into a 3×3 kernel, so trails widen with traffic; a single walker leaves a narrow single-file line, many walkers a wide band. Terrain moves grass → trampled → dirt → (optionally) paved with hysteresis, and per-cell `hardy` noise frays the edges. Grass under tree canopy recovers more slowly and wears more easily. Rain raises mud on trampled and dirt cells and people detour around it, which is why trails split and widen when it's wet. Dry weather lets mud dry and grass recover slowly. *Auto* weather uses a seeded schedule of showers.

**Loop.** Fixed 30 Hz simulation independent of frame rate; the speed slider changes ticks per second. Each frame gives the sim at most ~12 ms, so a slow machine runs the clock a little slower instead of dropping frames. A\* runs on the main thread with a per-tick call budget (4 plans/tick), so no Web Worker was needed. *Run 1 day* fast-forwards in ~30 ms chunks and only redraws every third frame.

**3D rendering (Three.js).** The simulation is unchanged; `src/render3d.ts` just draws it.

- **Ground**: one mesh with a vertex per cell corner (320 × 200). Its colour is a 320 × 200 `DataTexture` repainted from the wear/mud/pavement grid whenever the sim advances or the player paints or erases sidewalk, with a tiling noise texture mixed in for grass grain. Gentle rolling relief (about 1 m) comes from a seeded height field, flattened at the fence; the pond is a dip under a translucent water plane. Sidewalks are a light stone colour; traffic-paved dirt is a slightly darker packed grey.
- **Buildings**: built from boxes sized by type: 2-storey **homes** with gable roofs, a 15 m **office** block with a roof plant, a single-storey **café** with a red awning, an open **transit** shelter with a glass back, and a **school** with a parapet and clock tower. Each door is a panel on the wall it opens from, and window textures light up at night.
- **Trees, hedges, fence, streetlights**: instanced meshes (low-poly trunk plus a few canopy blobs per tree; one box per hedge cell). Streetlights sit by every door and gate and glow at night with a soft light pool on the ground.
- **People**: two instanced meshes (capsule body coloured by personality, plus head), about 1.7 m tall. They follow the terrain with a walking bob and sway driven by the distance actually walked.
- **Light**: the sun's position and colour follow the sim clock (sunrise 06:00, warm low light around 19:00, sunset 20:15). There's a dim blue moon, hemisphere sky light, sky and fog colour, PCF shadows (2048² map), and ACES tone mapping.
- **Weather**: rain is about 7,000 animated streaks. Wet ground darkens and turns glossier, the sky greys, and mud shows on worn ground.
- **Performance**: pixel ratio is capped at 1.5 and drops to 1 if frames run slow; about 160 draw calls. If WebGL isn't available, the original 2D canvas renderer (`src/render.ts`) is used instead.

## Layout

```
src/config.ts     grid, units, terrain ids and costs, personalities, building kinds, tuning
src/demand.ts     clock, daily periods, activity and destination weights, auto-rain
src/rng.ts        seeded PRNG and URL seed
src/world.ts      grid, generation, doors/gates, editing, wear/presence deposit
src/heap.ts       binary min-heap
src/pathfind.ts   A* and string-pulling
src/agents.ts     walkers: trips, steering, separation, groups
src/stats.ts      rolling trip stats for the score
src/sim.ts        fixed-step loop, wear/mud model, weather, scoring, day runner
src/render3d.ts   Three.js scene: terrain, buildings, instancing, lighting, rain, raycast picking
src/render.ts     Canvas 2D fallback renderer
src/groundColor.ts ground colours from wear/mud/pavement (shared by both renderers)
src/main.ts       UI and frame loop
scripts/          headless sim and planner-check runners
```

## Known limits

- Performance was measured only in headless Chromium with SwiftShader (software WebGL, no GPU) on a shared 8-core box. There, 300 walkers at 1× ran at about 30–49 fps and the scene's CPU work was about 1 ms per frame. On a real laptop GPU this scene should be comfortably faster, but a true laptop fps number hasn't been measured. In software rendering, 4×–8× drops to 10–30 fps (the clock slows rather than stutters).
- Ground detail is one texel per 0.5 m cell plus a noise texture, so it gets soft very close up.
- Buildings are simple boxes without interiors; people pop in and out at doors.

- Seasons are not modelled; weather is clear, rain, or an auto schedule.
- Hedges and the pond are impassable rather than "costly to cross".
- Buildings can't be moved once placed; remove and re-place them.
- The clock is a time-lapse, not real seconds, and wear is amplified, so absolute trail timing is stylized.
- A\* is on the main thread; very large edits re-plan walkers gradually instead of instantly.
- The score and thresholds were tuned on the default seed and a few canned layouts; other seeds can shift the range somewhat.
