# Night 10-Dec integration and performance sweep (#660)

Everything merged into `experimental/night-10dic` during the night of 10 December: forecast, knowledge, health, weather in Agent Flow, smells, anomalies, voice, Director, fly-to, briefing and the briefing tour. This sweep checks that those features, built in parallel, also work together. It also checks that the scenes keep their frame budget with every layer on.

It was measured on the branch after #656 (briefing tour), #658 (fly-to backport) and #659 (health timeline) had been merged into it (commit `1055b069`).

## Result

- **The gate passes:** `typecheck && lint && compile-tests && test:unit`, 1759/1759 tests, lint 0 errors / 151 warnings (the budget).
- **All 10 browser harnesses pass on the integrated branch:** containment, chart bounds, mode cycle, immersive, project evolution, panel placement, Agent Flow (full run, 615 s), forecast, briefing and voice.
  - `run-core-smoke` needs the analysis venv (`npm run test:analysis` builds it) and was not run here.
- **Two regressions were found and fixed,** each in its own commit:

| Commit | What | Root cause |
|---|---|---|
| Evolution harness: patch MSDF text for the software renderer | The "doubled text" in the evolution harness screenshots | Not a runtime bug, see below |
| Dependency graph: smells overlay keeps its materials across rebuilds | 10-15 shader programs linked in 10 s while the graph sat idle with the smells overlay on | See below |
| Agent Flow harness: the Director replay window waits for the third cut on a slow renderer | `several cuts during the replay: 2` in the full Agent Flow run only | See below |

### The doubled text (evolution harness)

**What it was not:** there is one `a-text` per line, with no duplicate entity, no second overlay and no shader override from Babia.

**Where it comes from:** headless Chromium renders WebGL through SwiftShader, and SwiftShader's `fwidth()` breaks A-Frame's MSDF text shader. The symptoms are:
- every glyph's quad gets a visible box;
- small, far text (the playback overlay is 18 m away) looks doubled.

**How this was established:** it reproduces on a bare A-Frame 1.7.1 page with a single `a-text` and nothing else. It is milder at device scale 1 than at 2. Turning off the atlas mipmaps or raising `alpha-test` does not remove it.

**The fix:** the forecast and Agent Flow harness pages already replace that line of the shader with a `smoothstep` edge (a harness-only patch, which scenes never load). The evolution page did not. It now does, and its runner asserts the patch, so the screenshots cannot silently regress.

**Open check:** the evidence points at the software renderer, so a real GPU is not expected to show this. It has not been checked on a GPU here.

### Smells overlay recompiling its shader

**The cause:** the render budget calls `refreshVisualBudget()` every few seconds, which rebuilds the smells overlay. The rebuild disposed the overlay's materials and created new ones. A disposed `ShaderMaterial` drops its shader-cache entry, so every rebuild linked the cycle pulse program again while the graph was on screen. On a headset, each link is a stall of tens of milliseconds.

**The fix:** the meshes are still rebuilt, but the five materials now live until the overlay is disposed.

**The regression check:** the mode-cycle harness calls `refreshVisualBudget()` and asserts that the meshes are new but their materials are the same. It fails without the fix.

### Director cut-count window (Agent Flow harness)

**The symptom:** the check counted Director cuts over a fixed 16 s of wall clock. The `--director` section alone passes, twice in a row. Near the end of the 9-minute full run, the replay's step timers and the Director share the main thread with SwiftShader's frames. They fell far enough behind that 16 s held only two cuts.

**The fix:** the loop now keeps watching, up to 40 s, until the third cut. The asserted count (at least 3 cuts) is unchanged.

## Performance

### Method

The method is the same as N4 (#621): `npm run bench:xr`, Playwright Chromium with SwiftShader, at 1280x800 and device scale 1, taking the median of 3 runs per scenario. The bench now also opens the forecast and XR-mode harness pages under the same instrument (`--scenarios` to pick them; see `docs/xr-performance/README.md`).

What the columns mean:
- **Tick:** every A-Frame tick handler of a frame, in ms.
- **Frame:** tick + render + tock, in ms.
- **Garbage:** the rises of the JS heap, in MB/s.

Read the timings with care:
- Frame rate and GPU time are not measured, because they would measure the emulator.
- Other night workers were using the machine during the run. Timings moved by up to 30-50 % between back-to-back runs, so the counts and the garbage are the reliable columns.

### Agent Flow against N4

N4 published its "after" numbers for 8f577333 (`/mnt/project-files/night-10dic/n4-perf/after.json`). The table compares those, a re-run of 8f577333 on this machine tonight, and the integrated branch.

| Scenario | Metric | N4 published (8f577333) | 8f577333 re-run tonight | Integrated (1055b069) |
|---|---|---|---|---|
| Paused | Draw calls / triangles | 102 / 46,516 | 102 / 46,516 | 102 / 46,554 |
| Paused | Tick p50 / p95 (ms) | 0.4 / 1.2 | 0.4 / 1.0 | 0.5 / 1.5 |
| Paused | Garbage (MB/s) | 1.62 | 1.36 | 1.27 |
| Replay | Draw calls / triangles | 135.9 / 51,710 | 135.6 / 51,696 | 135.9 / 51,746 |
| Replay | Tick p50 / p95 (ms) | 1.1 / 13.1 | 3.9 / 16.7 | 5.9 / 22.5 |
| Replay | Frame p50 / p95 (ms) | 5.0 / 18.4 | 6.2 / 20.7 | 8.8 / 25.6 |
| Replay | Garbage (MB/s) | 22.19 | 22.82 | 20.83 |
| Replay, heat + blast + rings | Draw calls | 134.1 | 134.8 | 135 |
| Replay, heat + blast + rings | Tick p50 / p95 (ms) | 0.9 / 7.5 | 1.4 / 8.0 | 2.2 / 10.2 |
| Replay, heat + blast + rings | Garbage (MB/s) | 5.93 | 5.67 | 5.48 |

The replay's tick looked about 50 % slower, so I ran an interleaved A/B on the same machine, alternating the two commits three times:

| Run | 8f577333: tick p50 / p95, frame p50 / p95, MB/s | 1055b069: same columns |
|---|---|---|
| 1 | 5.4 / 18.1, 8.2 / 23.1, 20.58 | 5.1 / 17.8, 7.8 / 20.7, 20.88 |
| 2 | 6.2 / 22.1, 9.2 / 26.6, 20.06 | 6.2 / 24.3, 9.0 / 28.5, 20.79 |
| 3 | 5.2 / 18.6, 8.1 / 23.8, 20.34 | 5.3 / 21.9, 8.0 / 25.3, 21.22 |

The two commits are equal within noise. The night's features did not slow down the plain Agent Flow replay: draw calls, triangles and garbage are unchanged against N4. The higher absolute milliseconds than N4 published are machine load (8f577333 itself measures 3.9-6.2 ms tonight).

### The night layers (integrated, median of 3)

| Scenario | Draw calls | Triangles | Text meshes | Materials | Shader compiles while measuring | Tick p50 / p95 (ms) | Frame p50 / p95 (ms) | Garbage (MB/s) |
|---|---|---|---|---|---|---|---|---|
| Agent Flow replay, forecast weather on | 136.8 | 65,297 | 21 | 162 | 0 | 5.1 / 19.8 | 7.8 / 24.4 | 20.76 |
| Agent Flow replay, forecast weather + Director | 107.2 | 64,556 | 8 | 153 | 0 | 9.4 / 23.3 | 11.6 / 26.8 | 14.30 |
| Forecast city, weather layer | 39.4 | 40,895 | 77 | 186 | 0 | 0.3 / 0.5 | 1.5 / 2.8 | 2.17 |
| Forecast city, knowledge layer | 24 | 9,026 | 47 | 113 | 0 | 0.1 / 0.2 | 1.1 / 4.5 | 1.21 |
| Forecast city, weather + Briefing tour flying | 112 | 42,587 | 88 | 206 | 0 | 0.4 / 1.3 | 2.4 / 6.9 | 2.66 |
| Dependency graph (smells fixture), overlay off | 186.9 | 4,140 | 76 | 201 | 3 | 0.2 / 0.4 | 2.1 / 4.0 | 3.97 |
| Dependency graph, smells overlay on | 209.9 | 6,528 | 83 | 223 | 6 | 0.3 / 0.4 | 2.3 / 5.3 | 4.05 |

**Smells overlay fix, before and after** (single run before, median of 3 after):

| Metric | Before | After |
|---|---|---|
| Shader compiles while measuring (10 s) | 15 | 6 |
| Frame p95 (ms) | 10 | 5.3 |

The probe that tracks new programs by id saw the overlay's programs relink 3 times in 10 s before the fix, and 0 times after.

**What the numbers say:**

- **Forecast weather in Agent Flow** costs about 13,500 triangles (clouds and rain) and nothing measurable in tick, frame or garbage.
- **The Director** halves the frames recorded in 30 s and raises the tick p50 by about 4 ms. *Batch 3 (#668, below) profiled this: it is a sampling artefact of the slow frame rate, not extra work.* The Director's own tick is a few vector operations; the extra JS is most likely (not profiled) everything that reacts to a moving camera:
  - the label placer re-places labels;
  - the pointer raycasts change.

  On SwiftShader, a camera close to the city also costs fill rate. Draw calls go down (the closer framing culls more), and garbage goes down too. This is not a regression of the night's code, but it is the scenario closest to a Quest's frame budget (tick p95 23 ms on a desktop CPU), so a CDP profile of it is the next step.
- **The Briefing tour** raises the forecast city from 39 to 112 draw calls while it flies:
  - the caption card;
  - the dimmed and lit buildings, which use one material each (206 unique materials).

  CPU stays low (tick p95 1.3 ms). Sharing the dimming material across buildings would bring the draw calls back down. This is noted as a follow-up, not fixed here.

  *Corrected by batch 3 (#668, below): the buildings are one instanced mesh, so there are no per-building materials. The jump is the tour's framing bringing the controller panel into view.*
- **The dependency graph** draws one mesh with its own material per node (about 187 draw calls for 4,140 triangles). That predates tonight. It still links about 3 basic-material programs per 10 s on its own, because `refreshVisualBudget()` recreates edge and focus materials whose program variant has no other user. The smells fix covers only the overlay's share. Instancing the nodes and keeping the graph's materials across a budget refresh are follow-ups.

  *Re-links fixed in batch 3 (#668, below); node instancing is still open.*

## Batch 3 (#668)

Three items from the findings above. Before/after was measured with an interleaved A/B on the same machine: before (`night/n27-integration`) and after (`night/n32-perf3`) alternated, each running every scenario once per round, three rounds. The tables give the median of the three.

### 1. Briefing tour draw calls: the health strip as one mesh

**The earlier diagnosis was wrong.** The sweep blamed one material per dimmed building, but the buildings are one instanced mesh dimmed through instance colours.

**What a census showed instead.** I counted visible objects and draw calls, hiding one part at a time. The jump is the tour's framing bringing the controller panel into view (the overview camera leaves it off screen). In one tour frame the scene made 172 draw calls:
- 44 came from the health strip alone, which drew 72 `a-plane` bars and tracks, each its own mesh and material;
- about 69 came from the rest of the panel, mostly `a-text`.

**The fix.** `createHealthStrip` (shared by the forecast Health card and the evolution HUD) now draws every bar and track as **one mesh**: quads with RGBA vertex colours in a fixed buffer, with the same positions, colours and alphas. The six words stay `a-text`, because text and font code is the N30 worker's.

**Visual check.** The pixel diff of the harness's Health card screenshot against the version before the change shows a maximum channel difference of 1/255.

**Pinned check.** The forecast harness asserts that the strip is 7 meshes (it was 39).

| Forecast city | Before | After |
|---|---|---|
| Tour flying: draw calls (avg) | 111.8 | 95.3 |
| Tour flying: unique visible materials | 210 | 177 |
| Weather layer, overview: draw calls / materials | 39.7 / 185 | 40.6 / 153 |
| Tour flying: frame p50 / p95 (ms) | 3.0 / 9.3 | 2.6 / 9.2 |

**What is left.** About 69 draw calls of the panel itself, mostly text. Batching that is text work and is left out on purpose.

### 2. Director: profiled, no avoidable Director cost

**The profile.** I took a CDP CPU profile of 20 s of the forecast replay, with and without the Director. The JavaScript per second is the same:

| | Without Director | With Director |
|---|---|---|
| `tickView` inclusive | 1.92 s | 1.80 s |
| of which the label placer | 1.61 s | 1.24 s |

The Director itself adds about 0.1 s per 20 s: `tickSeeThrough` plus `occludersOf`, the see-through walls for a camera close to the buildings. The rest of the main thread is native rendering work under SwiftShader, which grows with a camera close to the city.

**Why the tick p50 still rose by 4 ms.** The label placer checks every 150 ms of wall clock (about 8-11 ms per check on this CPU):
- Without the Director, SwiftShader renders a frame about every 100 ms, so only every second frame pays for a check.
- With the Director, a frame takes about 180 ms, so nearly every frame contains a check, and the median frame is a check frame.

This is a sampling artefact of the software renderer's frame rate. At 72 fps on a headset, one frame in about 11 pays for the check, Director or not, so there is nothing Director-specific to remove. The interleaved A/B confirms it, since the Director scenario is unchanged by this batch:

| | Before | After |
|---|---|---|
| Tick p50 / p95 (ms) | 10.8 / 29.7 | 10.1 / 29.7 |

**Real follow-up, not Director-specific.** The placer's check is one 8-11 ms spike every 150 ms on a desktop CPU, which would be 25-40 ms on a Quest and so a dropped frame. Spreading the check over several frames would fix it. It is a change to the shared placer (#621), so it is not done in this batch.

### 3. Dependency graph: no shader re-links on a budget refresh

**The cause.** `refreshVisualBudget()` runs every few seconds and recreates several objects:
- the edge batches;
- the focus edges;
- the flow points;
- the axes;
- with smells on, the smells board.

Each old material was disposed before its replacement rendered. three.js frees a program when its last material goes, so each refresh linked those variants again while the graph was on screen.

**The fix.**
- The graph's materials now go through `retireMaterial()`, which disposes them a second later, once the new objects have taken over the programs.
- The smells board is hidden at once and removed a second later. Its rows first lose the raycast class and ids, so neither the pointer nor the harness queries see two boards.

**Pinned check.** The mode harness calls `refreshVisualBudget()` twice and asserts that no new program id appears. It fails without the change.

| Dependency graph | Before | After |
|---|---|---|
| Overlay off: shader compiles while measuring (10 s) | 3 | 0 |
| Overlay off: frame p50 / p95 (ms) | 2.8 / 9.0 | 2.0 / 5.9 |
| Overlay off: garbage (MB/s) | 3.04 | 4.12 |
| Smells on: shader compiles while measuring (10 s) | 6 | 0 |
| Smells on: frame p50 / p95 (ms) | 3.1 / 9.0 | 2.3 / 7.1 |
| Smells on: garbage (MB/s) | 3.75 | 4.25 |

Garbage rose by about 1 MB/s. The runs also recorded 30 % more frames in the same 10 s, and garbage per second scales with frames, so this is not attributed to the change. I did not separate the two.

**Not done.** Node instancing: each node is still an A-Frame entity with its own geometry, material and pointer events (187 draw calls). Instancing the nodes means moving hover, click and raycast to instance ids. That is a bigger and riskier change than this batch could keep visually identical.

## After the measurement

#662 (Briefing tour polish) and #663 (Briefing in Spanish) landed after the
sweep above and were merged in at `2e610f6a`. On that state:
- the gate passes, with 1772/1772 tests;
- the four harnesses those PRs touch pass: forecast, briefing, voice and mode cycle;
- a single bench run of the forecast scenarios gives the same counts (weather 39.6 draw calls; tour 113.9, with 0 shader compiles).

The Agent Flow full harness and the full bench were not run again on this state.

## Not covered

- `run-core-smoke` needs the analysis venv.
- No hardware GPU or headset measurement; everything above is SwiftShader.
