# Label placer: the overlap check spread over frames (#675)

Profiling in #668 found the shared label placer (`createLabelPlacer`, #611, tuned in #621 and #665) running its whole overlap check in one frame every 150 ms. On a Quest at 72 fps (13.9 ms per frame) that is one dropped frame every ~11 frames. The check is now time-sliced: it spends at most ~2 ms of a frame and resumes on the next tick, with the same final placement. Design and rules: `docs/agent-flow/label-placement.md` ("Time slicing").

## What changed

- `createLabelSolve(items, context)` (common runtime) is the solver cut into units: one ray, or the start of a candidate spot (its screen rect against the labels already placed). `solveLabelPlacements` runs it in one go, so both share one code path.
- **A unit is one ray, not one spot.** The first version sliced per spot (up to 7 rays). The probe showed a single ray against the Agent Flow city can cost 1-2 ms on this machine: the instanced floors mesh (`agentFlowFloors`, ~2,800 instances) has no per-instance culling. Per-spot slices then still ran 5-10 ms. Per-ray slices bring the worst frame under 8 ms.
- The placer snapshots the camera and the labels when a pass starts and applies the result whole when it ends. Labels added or removed mid-pass restart it (at most 3 times in a row). A home, a size or `refresh()` changing mid-pass starts the next pass instead.
- `placer.settle()` runs a whole check at once. The forecast harness's `settleOverlays` uses it, so the #651/#665 close-range overlap checks still read a finished placement.
- `npm run bench:xr` now times every placer `tick` on its own: average, p99 and worst frame, plus the frames over 2 ms.

## Measurements

`npm run bench:xr -- --runs 3 --scenarios replay,replay-forecast-director,forecast-weather,forecast-tour`. Playwright Chromium with SwiftShader, 1280x800, median of 3 runs. "Before" is `3fbeaf5f` with the same instrumented bench. Other jobs were using the machine, so read single milliseconds with care; the before/after gap is far larger than the run-to-run noise.

| Scenario | Metric | Before | After |
|---|---|---|---|
| Agent Flow replay | Placer, worst frame (ms) | 32.9 | 8.2 |
| Agent Flow replay | Placer p99 / avg per frame (ms) | 24.9 / 5.96 | 6.0 / 1.96 |
| Agent Flow replay | JS tick p95 (ms) | 19.0 | 5.4 |
| Agent Flow replay | Frame CPU p95 (ms) | 22.6 | 9.5 |
| Agent Flow replay, forecast weather + Director | Placer, worst frame (ms) | 68.8 | 7.6 |
| Agent Flow replay, forecast weather + Director | Placer p99 / avg per frame (ms) | 56.3 / 9.13 | 6.5 / 1.90 |
| Agent Flow replay, forecast weather + Director | JS tick p95 (ms) | 25.0 | 7.5 |
| Agent Flow replay, forecast weather + Director | Frame CPU p95 (ms) | 28.9 | 12.5 |
| Forecast city, weather layer | Placer, worst frame (ms) | 0.2 | 0.2 |
| Forecast city, weather + Briefing tour | Placer, worst frame (ms) | 2.1 | 1.7 |

The forecast rows are from the per-spot version (the forecast overlays have no occluders and so never cast a ray, which makes the two versions identical there).

Reading the numbers:

- **The spike is gone.** The worst placer frame drops from 33-69 ms to under 9 ms. The JS tick p95 of the Agent Flow replay drops by 3-4x.
- **Still over 2 ms in many frames.** About 60 % of the replay frames still spend more than 2 ms in the placer. The budget is checked after each unit, so a frame overshoots by up to one ray (1-2 ms against the instanced floors here), and the tick's easing of every label adds to it. On this loaded SwiftShader box the frames are ~80 ms apart, longer than the 150 ms interval allows: a pass is still running when the next one is due, so the placer works in most frames. On a headset, a pass of ~8 ms of work spreads over 4-5 frames at 72 fps, and the other ~6 frames of each interval are idle.
- **Less total work.** The average placer cost per frame drops by about 3x (from 6-9 ms to ~1.9 ms). A pass now takes several frames to finish, and the next starts only when it has. On slow frames that means fewer checks per second, and each lands a few frames after it starts.
- **Same placement.** The close-range check of #651/#665 in the forecast harness still reports 0 real overlaps (see Tests).

## Tests

- `test/analysis/labelPlacementSlicing.test.cjs`:
  - on randomised crowded scenes, with and without a ray cap, a solve stopped after every unit, or at random, ends with exactly the one-go placement;
  - the placer spreads a check over several ticks and applies it whole;
  - add or remove mid-pass restarts it, home, size or `refresh()` wait for the next pass;
  - flickering labels cannot starve the check;
  - `settle()` runs a whole check at once.
- `test/analysis/labelPlacement.test.cjs`: unchanged behaviour of the solver and the adapter. Its placers get a frozen clock, so a check always ends in the tick that starts it, however loaded the machine is.
- Browser harnesses: forecast (with the #651/#665 close-range overlap scan) and Agent Flow (the wall in front of a planet plate moves it and it returns), plus the other runners.

## Follow-ups

- **Per-instance culling for `InstancedMesh` in the placer's ray test.** `agentFlowFloors` costs 1-2 ms per ray because three.js tests every instance. A per-instance bounding sphere, or a coarse grid, would make every ray cheap, so a slice would overshoot less.
- Spreading the easing (`ease` + `apply` of every label) is not needed. It is under 0.2 ms per frame in the probe.
