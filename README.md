# Desire Paths

A browser simulation of how informal trails form. People walk between buildings across an open park. Ground they use wears from grass to dirt, and eventually to pavement if enough feet keep coming. Ground that goes unused grows back. Worn routes become cheaper to walk, so later walkers prefer them — and the trails reinforce themselves.

This is a from-scratch TypeScript app. [DesirePathSim](https://github.com/mattsears18/DesirePathSim) was used only as a reference for the idea, not as a source of code.

## Run it

```bash
npm install
npm run dev
```

Then open the URL Vite prints (by default `http://localhost:5173`). Append `?seed=12345` to lock a world. `npm run build` typechecks and writes a static bundle to `site/` (relative asset paths, so you can open it from a file or copy the folder).

## How it works

The world is a 200×130 grid stored in typed arrays: `Uint8Array` terrain and `Float32Array` wear, one cell per meter-ish. Terrain is grass, dirt, paved, building, water, or hedge. A seed (from the URL or the control panel) drives a Mulberry32 generator that lays down an open park, a pond, a couple of hedges, and a handful of buildings with doors.

Each walker lives in a packed typed-array slot. It picks two building doors, asks A* for a route, walks it, and deposits wear in every cell it enters. A* is 8-directional with a binary min-heap. The cost of a step is the terrain's base cost (grass high, dirt medium, paved low) divided by `(1 + wear × attraction)`, so used ground attracts more traffic. Diagonal moves cost `√2` and cannot cut corners through solid cells.

Wear decays toward zero every simulation tick. Cross a dirt threshold and grass becomes dirt; cross a higher threshold and dirt becomes paved (if paving is on). If traffic dries up and wear falls far enough below those thresholds, pavement and dirt revert.

The simulation ticks at a fixed 30 Hz, independent of the display. The speed slider only changes how many ticks run per real second, so 4× is the same world, just faster. Rendering is Canvas 2D: the grid is painted into an `ImageData` each frame (wear shows up as a grass-to-brown gradient) and scaled to fit the window; walkers are drawn as small dots on top.

Click the park to place a building, shift-click (or switch the tool) to plant a hedge, and right-click to remove something. Reset rebuilds the current seed; New seed picks another.

## Layout

```
src/config.ts     grid size, terrain ids, default knobs
src/rng.ts        seeded PRNG and URL seed
src/world.ts      typed-array grid, generation, click-to-edit
src/heap.ts       binary min-heap
src/pathfind.ts   A* with wear-discounted costs
src/agents.ts     typed-array walkers and trips
src/sim.ts        fixed-step loop and wear conversions
src/render.ts     Canvas 2D
src/main.ts       UI and frame loop
```

The first milestone keeps pathfinding on the main thread and rendering on Canvas 2D. If a later version needs thousands more walkers, the same grid can be handed to a worker pool or drawn with WebGL without changing the sim model.
