# Architecture smells overlay (dependency graph)

Story #624 (epic #617). The dependency graph can light up the structural risks of a
project on its own: dependency cycles, hub modules, and stable modules that lean on
unstable ones. Manual test steps: [test-guide.md](test-guide.md).

## One source of truth

The smells are computed **once, on the host**, by the shared core module
`apps/vscode-extension/src/core/dependencies/architectureSmells.ts` (pure, no `vscode`
import), called from `DependencyGraphService` (`attachArchitectureSmells`) whenever a
project dataset is written. The report travels inside `dependency-graph.json` (and every
`dependencies/dependency-graph-<rev>.json`) as the `architectureSmells` field, so the XR
scene, an exported analysis and the Code-XR IDE all read the same answer. File-scope
datasets (symbols of one file) carry none.

## What is measured

The unit is the **module** = one project file (`kind: 'file'`, not external). Dependencies
are the relations `import`, `include`, `require`, `inheritance`, `implementation`, counted
as **distinct neighbour modules**.

- `contains` is ownership, not a dependency.
- `call` is left out: call detection is best-effort, the scene hides calls by default, and
  on Code-XR's own `src/` the calls fused 188 files into one "cycle" the imports do not
  have (with calls excluded the real answer is two 2-module cycles). The node cards still
  show the Python backend's `cycleSize`, which counts calls; see Limitations.
- External packages are out of scope (Ca/Ce are project couplings).

| Smell | Rule | Severity |
|---|---|---|
| **Cycle** | A strongly connected component with more than one module (Tarjan, iterative), or a module importing itself | high from 4 modules, medium for 2-3, low for a self-import |
| **Hub** | Afferent couplings Ca >= max(5, Tukey upper fence Q3 + 1.5 IQR over the non-zero fan-ins) | high when also unstable (I >= 0.5), medium when Ca >= 2x the threshold, low otherwise |
| **SDP violation** | A dependency A -> B where I(B) - I(A) >= 0.25 (Robert C. Martin's Stable Dependencies Principle), A and B not in the same cycle | high from a gap of 0.6, medium from 0.4, low below |

Instability is Martin's `I = Ce / (Ca + Ce)` (rounded to 3 decimals). Edges inside a cycle
are not reported as SDP violations: in a cycle some edge always points "up", and the cycle
already says it.

Every cycle carries all its member ids, every inner edge (up to 400) and one concrete
**shortest loop** through its most depended-on member (breadth-first over sorted
neighbours), which is what the explanation names, e.g. *2 modules depend on each other in a
loop (exportManifest.ts -> exportModeSelection.ts -> exportManifest.ts)*.

## Report shape

```jsonc
"architectureSmells": {
  "version": 1,
  "relationKinds": ["import", "include", "require", "inheritance", "implementation"],
  "thresholds": { "hubFanIn": 8, "sdpMinimumGap": 0.25 },
  "summary": { "modules": 381, "dependencies": 1375, "cycles": 2, "modulesInCycles": 4,
               "hubs": 50, "sdpViolations": 17, "totalSmells": 69 },
  "smells": [ { "id": "cycle:1", "kind": "cycle", "severity": "medium", "score": 22,
                "title": "Cycle of 2 modules", "explanation": "...one line...",
                "nodeIds": [...], "edges": [{ "source", "target" }], "loop": [...],
                "metrics": { "size": 2, "edges": 2, "loopLength": 2 } } ],
  "stability": { "<module id>": { "ca": 3, "ce": 7, "instability": 0.7 } }
}
```

`smells` is ranked by severity, then score (descending), then id, and capped at 30
cycles, 15 hubs and 40 SDP violations (`summary` still counts all of them). Identical
input in any order gives an identical report (unit-tested).

## The scene

Toggle: **Smells: off/on** in the dependency controller's action row (between *Reset view*
and *Re-analyze*). The toggle is **local to this device**, like *Detail*.

The runtime part `templates/components/codexr/dependency-graph/dependencyGraphRuntime/architectureSmells.js`
projects the report onto what the table draws (a file folded into a folder box maps to
that box, the `..` box or the render budget's "N more" node, with the same rules as
`projectDirectoryScope`) and paints, all as instanced meshes rebuilt only when the table
or the focus changes:

- **Cycles**: rose edges with a faint additive sheath and two pulses per edge travelling
  from source to target (a shader on the cylinder's `uv.y`; a frame only advances one
  uniform, no allocation). A two-way pair is drawn as two parallel lanes so the loop reads
  as a loop. Every module or box holding a cycle member gets a thin rose ring at its foot;
  a cycle folded inside one box still shows that ring.
- **Hubs**: a steel-blue ring around the node, its radius growing with sqrt(fan-in).
- **SDP violations**: amber edges with an arrow head.
- **List board** beside the table (left): title, summary line, eight ranked rows (severity
  bar, `CYCLE`/`HUB`/`SDP` tag, title), paging, and a footer that explains the hovered row
  or the hovered ringed node in one line.
- **Click a row** to focus it: only that smell stays drawn; when its modules are folded into
  boxes the graph first opens their deepest common folder, then reveals the primary module
  (cycle anchor, hub, SDP source) with the shared *Reveal in XR scene* marker
  (`CodeXRSceneReveal`), falling back to pinning its card. Click the row again or
  **Show all** to leave the focus.

Budget and comfort: the instance caps come from `CodeXRDependencyVisualBudgetRuntime.smellOverlayLimits(profile, renderQuality)`
(sparse 400/60/60, balanced 240/40/40, dense 120/24/24 cycle edges / SDP edges / rings);
a `static` render quality or `prefers-reduced-motion` freezes the pulses (the overlay stays,
only the motion stops).

## Fly to (#635)

A row click also flies the desktop camera to the smell, through the shared `CodeXRCommonRuntime.flyCameraToObjects` ([docs/xr/fly-to.md](../xr/fly-to.md)): the bounds of every module of the smell as drawn (projected onto folder boxes), so a cycle is framed as a whole loop and an SDP violation with both ends. Never in VR / AR (the reveal marker and pinned card stay), a cut under reduced motion, and any movement key, the wheel or a drag hands the camera back. Checked in scenario 5 of the mode-cycle harness (the `log.ts` hub row frames `log.ts`).

## Public runtime API

`CodeXRDependencyGraphRuntime.setSmellsEnabled(bool)`, `.focusSmell(id)`,
`.getSmellsState()` (`{ enabled, focusId, hoverId, page, report }`); the component's
`getDebugSnapshot().smells` reports what is drawn (`cycleEdges`, `sdpEdges`, `rings`,
`pulseClock`).

## Tests

- `test/analysis/architectureSmells.test.cjs`: SCC on known graphs (DAG, disjoint cycles,
  nested cycles, self-loop, a 5000-module ring without stack overflow), shortest loop,
  instability, SDP, hubs, deterministic ordering, `call` edges ignored.
- `test/analysis/dependencySmellsOverlay.test.cjs`: the projection onto folder boxes, edge
  folding and caps, focus helpers, and that the harness fixture equals the core's output.
- `test/runners/run-xr-mode-cycle-harness.cjs` (`npm run test:xr-mode-harness`), scenario 5:
  toggle, drawn layers, list order, moving pulses, hover explanation, focus that opens
  `util/` and pins `log.ts`.

## Limitations and follow-ups

- Module = file. Package-level (folder) Martin metrics, abstractness and the distance from
  the main sequence are a natural next step.
- The node card's `Cycle size` comes from the Python backend and counts `call` edges, so it
  can disagree with the smells (e.g. 188 vs a 2-module cycle on Code-XR itself).
- The toggle is per device; making it room-shared needs an `architectureSmells` field in
  the `dependency-graph-settings` vocabulary of `dependencyGraphBridge.ts`.
- The overlay geometry is not raycastable; hover explanations come from the nodes under it.
