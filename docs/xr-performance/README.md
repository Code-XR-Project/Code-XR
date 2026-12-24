# XR scene performance

How the XR scenes are measured and what has been done about it. Epic #470;
batch 1 is PR #476 (#471-#475), batch 2 is #621.

## Measuring: `npm run bench:xr`

`apps/vscode-extension/test/runners/run-xr-perf-benchmark.cjs` opens the
Agent Flow harness in Playwright Chromium, plays the sample session and
records every frame. Options: `--runs N` (median of N runs per scenario),
`--baseline before.json` (adds a before/after column), `--scenarios a,b`
(only those ids). Output goes to
`$XR_PERF_OUT_DIR` or `output/xr-perf/` (`xr-perf.json` + `xr-perf.md`).

The first three scenarios (`paused`, `replay`, `replay-all-layers`) are the
ones every table below used; a unit test pins them. Since #660 the same
instrument also opens the other harness pages: Agent Flow with the forecast
weather (`replay-forecast`) and the Director camera on top
(`replay-forecast-director`), the Code Forecast city per layer
(`forecast-weather`, `forecast-knowledge`) and the dependency graph on the
smells fixture with the overlay off and on (`dependency`,
`dependency-smells`). Results of that sweep: `docs/perf/night-10dic-integration.md`.

| Metric | Meaning |
|---|---|
| Draw calls, triangles, materials, programs | Exact counts from the renderer and scene graph, machine-independent |
| JS tick p50/p95/max | Every A-Frame `tick` handler of a frame, desktop CPU ms (a Quest is ~3-4x slower) |
| Frame CPU p50/p95 | `tick` + `renderer.render` + `tock`: the main-thread cost of a whole frame. A-Frame runs the raycasters in `tock`, after the render, so `tick` alone never saw them |
| Pointer raycast / frame, checks / frame | Every raycaster component check (cursor, gaze, lasers): object refresh, intersection test, hover events |
| Label placer / frame (avg, p99, worst), frames over 2 ms | The shared label placer's `tick` (#611), timed on its own (#675): a whole overlap check, or one slice of it, plus the easing |
| JS garbage / frame, / second | Sum of every rise of the JS heap between frames: what the collector must reclaim later (GC pauses) |

The headless browser renders with SwiftShader, so frame *rate* is not
reported. Timings move with machine load (several jobs on one box can shift
p50 by 30-50 %): compare runs made back to back on the same machine, and
trust the counts and the garbage more than single milliseconds.

For a deeper look, a CDP heap-sampling + CPU profile of the same harness
(`HeapProfiler.startSampling` / `Profiler.start` around a replay) is what
found the hot spots below; attribute samples to their first non-A-Frame
caller to see who drives three.js.

## Batch 2 (#621)

### What the profile showed

On top of batch 1 (and the features merged since), a paused Agent Flow
session produced **~12 MB/s of garbage**, almost all of it inside three's
`Mesh.raycast`: the mouse cursor's raycaster re-tested the whole scene
every frame, and its ray crossed the bounding sphere of Agent Flow's floors,
an `InstancedMesh` of ~2,800 instances, so three ran a matrix product and a
full `Mesh.raycast` per instance per frame. During a replay the shared
**label placer** (`codexrCommonRuntime.createLabelPlacer`, up to 320 rays
every 150 ms) was the largest JavaScript cost and the source of the tick
p95 spikes: every ray walked the whole Agent Flow subtree, testing hidden
objects, lines and glows whose hits it then threw away.

### What changed (behaviour-neutral)

**Raycast budget** (`templates/components/codexr/pointer-policy/codexrPointerPolicyRuntime.js`,
loaded by every XR scene, so both hosts get it). It patches A-Frame's
`raycaster` component once per page:

- a ray that did not move is re-tested every **100 ms**; a ray that moved,
  or whose object list changed, every **20 ms** (every other frame at
  60-90 Hz). A raycaster with an explicit `interval` keeps A-Frame's rule;
- a press (`mousedown`, `touchstart`, `triggerdown`, `gripdown`,
  `selectstart`, capture phase) first brings any pointer that skipped the
  last frame up to that frame, **with the ray it had on that frame**: the
  click reaches exactly the target A-Frame's every-frame check would have
  reported, never a newer one (a first version re-tested with the current
  ray and changed which bar a click right after a mouse move hit);
- the auto-refresh `MutationObserver` watches only `class`, `id` and the
  attributes named in the `objects` selector, plus children, instead of
  every attribute of every entity (each `setAttribute` in the scene used to
  queue a record and re-run the selector query). Selectors with `:` or `\`
  keep the original observe-everything behaviour.

`THREE.InstancedMesh.prototype.raycast` keeps three's own path (the cached
set sphere first, then a scratch `Mesh.raycast` per instance) but skips an
instance when the ray misses a sphere that **contains** the one three would
test (same centre; radius times the Frobenius norm of the world matrix,
which bounds every column of the product). Same hits, same order; the
immersive harness compares it with three's raycast on 300 random rays.

**Label placer** (`templates/components/common/codexrCommonRuntime/labelPlacer.js`):
occluders are gathered once per check, skipping what `ignoredOccluder`
discards for every hit (hidden subtrees, the labels themselves, lines,
points, sprites, additive or see-through materials), and each plain mesh's
world bounding sphere is computed once per check instead of per ray, so a
ray skips meshes it cannot reach before three's per-mesh matrix work. Same
blocked/clear answers. (Spheres three has not computed are left to three:
computing them here would touch scratch buffers and log three's NaN
warning.)

**Already done in batch 1** (#475, #471) and verified here: the
`viewController.tickView` closures per `guardTick`, the `cityScene` tick
key lists, `seeThrough` rebuilding its focus every frame, `bindCityApi`
`concat` + `slice`, and the render budget sampling the XR session's own
frame loop (`renderBudgetRuntime.js`). Batch 2 is based on batch 1 (PR #476
was not merged yet).

### Results

Agent Flow harness, 3 runs per scenario (median), Chromium + SwiftShader,
1280x800. Before is batch 1 merged on the night base (93d3a7bb).

### Session open, paused at its end

| Metric | Before (93d3a7bb) | After (8f577333) | Change |
|---|---|---|---|
| Draw calls / frame (avg) | 102 | 102 | +0% |
| Triangles / frame (avg) | 46516 | 46516 | +0% |
| JS tick p50 (ms) | 0.3 | 0.4 | +33% |
| JS tick p95 (ms) | 2.6 | 1.2 | -54% |
| JS tick max (ms) | 6.5 | 2.1 | -68% |
| Frame CPU p50 (ms) | 1.9 | 2.4 | +26% |
| Frame CPU p95 (ms) | 4.8 | 6.4 | +33% |
| Pointer raycast / frame (avg ms) | 0.507 | 0.17 | -66% |
| Pointer raycast / frame (p95 ms) | 0.7 | 0.6 | -14% |
| Pointer raycaster checks / frame | 1 | 0.51 | -49% |
| JS garbage / frame (KB) | 662.7 | 101.8 | -85% |
| JS garbage / second (MB) | 11.86 | 1.62 | -86% |
| Shader compiles while measuring | 0 | 0 | 0 |

### Full replay from step 0

| Metric | Before (93d3a7bb) | After (8f577333) | Change |
|---|---|---|---|
| Draw calls / frame (avg) | 134.8 | 135.9 | +1% |
| Triangles / frame (avg) | 51560 | 51710 | +0% |
| JS tick p50 (ms) | 0.7 | 1.1 | +57% |
| JS tick p95 (ms) | 21.4 | 13.1 | -39% |
| JS tick max (ms) | 38.3 | 30 | -22% |
| Frame CPU p50 (ms) | 3.2 | 5 | +56% |
| Frame CPU p95 (ms) | 24.1 | 18.4 | -24% |
| Pointer raycast / frame (avg ms) | 0.487 | 0.175 | -64% |
| Pointer raycast / frame (p95 ms) | 0.7 | 0.5 | -29% |
| Pointer raycaster checks / frame | 1 | 0.51 | -49% |
| JS garbage / frame (KB) | 1463.8 | 1590.7 | +9% |
| JS garbage / second (MB) | 23.82 | 22.19 | -7% |
| Shader compiles while measuring | 0 | 0 | 0 |

### Full replay, heat + blast + rings on

| Metric | Before (93d3a7bb) | After (8f577333) | Change |
|---|---|---|---|
| Draw calls / frame (avg) | 134.2 | 134.1 | +0% |
| Triangles / frame (avg) | 49743 | 49720 | +0% |
| JS tick p50 (ms) | 0.5 | 0.9 | +80% |
| JS tick p95 (ms) | 19.2 | 7.5 | -61% |
| JS tick max (ms) | 35.6 | 29 | -19% |
| Frame CPU p50 (ms) | 2.4 | 3.4 | +42% |
| Frame CPU p95 (ms) | 22 | 14.7 | -33% |
| Pointer raycast / frame (avg ms) | 0.466 | 0.188 | -60% |
| Pointer raycast / frame (p95 ms) | 0.6 | 0.6 | +0% |
| Pointer raycaster checks / frame | 1 | 0.53 | -47% |
| JS garbage / frame (KB) | 1523.3 | 405.1 | -73% |
| JS garbage / second (MB) | 26.68 | 5.93 | -78% |
| Shader compiles while measuring | 0 | 0 | 0 |

p50 timings moved up in this pair because the machine was busier during the
"after" run (fewer frames recorded in the same seconds); a back-to-back
single-run A/B on the same machine afterwards gave, before -> after:
paused tick p95 7.3 -> 1.1 ms, frame p50 3.2 -> 2.2 ms, garbage 11.4 ->
1.4 MB/s; replay tick p50 6.1 -> 3.4 ms, frame p50 9.1 -> 6.8 ms, garbage
22.5 -> 19.6 MB/s; replay with layers tick p95 24.2 -> 7.7 ms, garbage
27.7 -> 6.0 MB/s.

### Still open

- A plain replay (no heat/blast/rings) still makes ~20 MB/s of garbage,
  almost all from the label placer's rays hitting real triangles: three's
  `Mesh.raycast` allocates an intersection per triangle hit, and the trail
  tube (~5,000 triangles, one mesh over the whole city) and the floor
  instances near a ray are hit often. A first-hit-only test or a coarse
  per-segment grid for the trail would remove most of it.
- Classic mode and the dependency graph use the same pointer runtime and
  get the budget; neither was profiled separately in this batch (the mode
  cycle harness passes with it).
- The 20/100 ms budget is a fixed rule; tying it to the render budget's
  quality level is a possible next step.

## Checking hover by hand

`apps/vscode-extension/docs/xr-testing/XR_MANUAL_CHECKLIST.md`, section 3.
Automated: `test:xr-immersive-harness` (laser enters/leaves a target, the
gate skips frames while still, instanced filter equals three),
`run-agent-flow-harness.cjs` (mouse hover on a floor, click pins it),
`test/analysis/raycastBudget.test.cjs` (the rules), `labelPlacement.test.cjs`.
