# Drill-down (XR)

Analyse any file or folder of the analysis from inside the XR scene, in place
(mode id `drill-down`, controller view `single.mapping`, accent `#0ea5e9`; epic
#333, stories #334-#340). The person picks a building (a file) or a district
(a folder) of the chart on the table, presses **Analyze file** or **Analyze
folder**, and the table switches to the analysis of that target on the same
server: no new session, no new server, no page reload, so an immersive
session survives the jump. A breadcrumb bar climbs back up. Manual test guide:
`docs/drill-down/test-guide.md` (repository root).

The same cards and bar work on the project evolution and on the historical
comparison: see [In the movie and the comparison](#in-the-movie-and-the-comparison).

## Pipeline

```
scene click ──► inspector card ──► drilldown-open {path, kind} ──► DrillDownService
                                                                     │ history (back / forward / home)
                                                                     │ per-file cache by content hash
                                                                     ▼
            drillDownRuntime.js ◄── room entity `drill-down` ◄── drilldown/drill-<rev>.json
            (drilled chart, bar,     + analysis-view mode switch
             loading card)             ('drill-down' or 'single')
```

| Layer | Where | Notes |
|---|---|---|
| Models | `src/core/drilldown/drillDownModels.ts` | `DrillDownEntity` (the room entity), `DrillCrumb`, `DRILL_DOWN_MESSAGES`. No imports |
| Paths | `drillDownPaths.ts` | The boundary root (the deepest workspace folder holding the analysed target, else the target folder), scene path resolution (absolute first, then relative; never outside the root), crumbs |
| History | `drillDownHistory.ts` | Home is always the first entry; 50 entries; a new jump drops the forward stack; Home is a move like any other, so Back returns to the drilled target |
| File cache | `drillDownFileCache.ts` | One entry per file: value, size, mtime, SHA-256. Unchanged size and mtime: reused without reading the file. Otherwise the hash decides, so a touch without an edit costs a hash, not a Python run. Same rule as `FileHashTracker` in the live re-analysis |
| Datasets | `drillDownDatasetBuilder.ts` | Seeds the cache with the session's own rows (`data.json`) and the hashes the session tracks (`filesToHash`): files of the project analysis are never analysed again. A folder lists its files with the analyzer's own policy (`scanDirectoryScope`), sends only stale ones to Python in batches of 80 (`file_reanalysis_coordinator.py`, the per-file summaries of the incremental re-analysis) re-roots `relativePath` at the folder and adds `drillPath` (`<folder>/<relativePath>`, the tree path). A file runs the XR file analysis (function rows), cached by hash too |
| Service | `drillDownService.ts` | One per server. Owns history, caches and datasets (`<staticRoot>/drilldown/drill-<rev>.json`, keeps the previous one for slow peers). Publishes `loading` only when a jump takes longer than 150 ms. A refused or failed jump puts the history back and reports on the bar; the table keeps what it showed |
| Room bridge | `src/core/server/analysis/drillDownBridge.ts` | `drilldown-open`, `drilldown-goto`, `drilldown-back`, `drilldown-forward`, `drilldown-home`, `drilldown-state-request` → `drilldown-error` to the requester. Any peer may drive it, like the mode selector: it only reads the project |
| Host wiring | `drillDownHostWiring.ts` (`wireDrillDown`, one slot in `AnalysisFeatureHost`) | XR only (`drillDown` server feature). The Python runner and the configured chart defaults (Analysis settings). A re-analysis (save) refreshes the drilled view after 300 ms. While drilled the active refresh mode is `drill-down`, so it registers a `drill-down` handler that runs the classic (`single`) refresh in the background: without it the session watcher's changes waited until the room went home. The drilled target is also watched itself (`watchDrillTarget`: the file through its folder, or the folder recursively), re-aimed on every jump, honouring the auto-analysis setting and delay; so a save refreshes the view even outside the analysed folder or if the session watcher misses it. A refresh that finds the same rows publishes nothing, so the two paths never redraw twice. The Analyses menu leaving `drill-down` for `single` makes home current |
| Host entry | `sceneDrillDown.ts` (`drillDownInScenes`) | "Code-XR: Analyze in XR Scene" in VS Code (`analyzeInSceneCommand.ts`) and in the IDE: every running scene whose boundary holds the path switches to it |
| Browser runtime | `templates/components/codexr/drill-down/drillDownRuntime/` | Multi-part runtime assembled to `drillDownRuntime.js`, loaded after `agentFlowRuntime.js` |

All of `src/core/drilldown/` is vscode-free and uses erasable TypeScript only:
the IDE imports it as `@codexr/core/drilldown/*`.

## The scene

- **Inspector card.** Scene-level pointer listeners resolve the picked
  element's `babiaRawData` (walking up to the first element that has it,
  without leaving the chart): a building of a folder analysis is a file, a
  district is a folder, a building of a file analysis is a function. The card
  floats above the chart's highest point, turned toward the viewer, with
  **Analyze file**, **Analyze folder** (the file's own folder for a file) and
  **Open in editor**. Targets outside the boundary root are refused on the card.
- **Drilled chart.** Its own root (`codexrDrillDownRoot`), built with the
  declarative builders of the mapping UI. The classic chart is parked, never
  removed, so Home is instant. A folder's tree is built on `drillPath`,
  so the city starts at the folder (its one top district, which keeps files
  at the folder's top level inside a district) instead of climbing every
  level of the absolute path; its tree uids are namespaced (`drill-down:`) because boats
  ids its entities after them and the parked chart has the same paths.
- **Breadcrumb bar.** Hangs on the table's front edge, its top under the
  tabletop so it never hides the chart. Back, Forward, Home, then the crumbs:
  the root and the current target always show, the middle collapses into one
  `...` crumb that jumps to the deepest hidden ancestor. One status line:
  `53 files: all up to date, nothing analysed.`, `57 functions: freshly analysed.`
- **Loading card.** Over the table while the server analyses, with the elapsed
  time (text, not motion: it ticks under reduced motion too).
- **Controller.** The table keeps the analysis controller (`single.mapping`,
  mapping context `normal-analysis`): the drilled chart is drawn with the
  controller's chart type and metrics, and a change there rebuilds it (the
  mapping UI delegates the entity apply in mode `drill-down`, as it does for
  project evolution, and the runtime redraws on `codexr-mapping-confirmed`).
  When the drilled rows do not have the session's schema (the functions of
  one file in a project analysis) the entity carries `controllerSchema`: that
  kind's charts and fields, built by `buildMappingUiSchema`
  (`src/core/charts/processing/mappingUiSchema.ts`, the same builder the scene
  generator embeds) from the configured chart and the kind's field types. The
  runtime hands it to `CodeXRMappingUiRuntime.setSchemaOverride(schema,
  { contextId: 'drill-down:file' })`, which keeps the scene's own schema
  aside and restores it with `setSchemaOverride(null)` when the table shows
  the session's kind again (Back, Home, leaving the mode). Each schema has
  its own mapping context, so the folder metrics survive a file drill.
  A server without the field also draws with its own mapping (no lock).
  Home restores the classic analysis as it was. Navigation lives on the bar only.
- **Scope plate.** Above the controller's title, `setScope({ label, kind })`
  names what the table shows: the drilled target while drilled, the session's
  own target on the classic analysis. Files are green (`#15803d`), folders
  purple (`#7c3aed`).
- **Hover preview, pinned cards, facing each viewer.** Resting the pointer
  (mouse or a controller's ray) on a building or a district for 180 ms shows
  its *preview*: title, path and the height, area and colour metrics read
  from the chart's own mapping (plus windows and glow on boats when they are
  mapped and not `none`), no buttons, and a "Click to pin" hint. It
  goes 90 ms after the pointer leaves (the gap between two neighbouring
  buildings, so sliding along the chart swaps it after 60 ms instead of
  flickering). A click *pins* the card: it gets its X and its actions and
  stays until the X, a second click on the same target, or the table
  changing (Analyze, Back, Home, mode switch). Up to six cards can be pinned
  (`MAX_PINNED`; the oldest gives way). A pinned card is placed beside the
  pinned cards already there, right then left as the viewer sees it, and
  above them only once that row is full; a thin accent line joins it to its
  building. The preview is pulled 0.35 m toward the viewer so it reads in
  front of any pinned card, and never pushed aside. Cards are opaque (a
  translucent one let a panel's text behind it show through). Babia's own
  legends, which the cards replace, are switched off by attribute:
  `babia-boats` has no `legend` boolean (1.3.4, and still in 1.5.0; the other
  Babia charts have one), so the classic and the drilled chart get
  `legend_scale: 0` in the card views (`syncBabiaLegends`: the drilled chart
  is built with it, the classic one is set on mount, after every mapping
  change and on entering those modes, and gets its own scale back in the
  other modes). A hover, a click and the legends Babia redraws for clicked
  elements on every update are all drawn at scale 0. Every card
  carries `codexr-face-viewer`, which turns it about its vertical axis toward
  the scene's own camera every tick (immersive sessions included). Cards are
  local to each scene, so in a shared room every person sees the cards they
  opened facing them. `getState()` reports `preview` and `cards` (pinned,
  oldest first).
- **Where a card stands (#1140).** Like every object legend
  (`CodeXRCommonRuntime.OBJECT_LEGEND`, `docs/agent-flow/label-placement.md`),
  a card's home is just over its building's own top (`topOf`: the entity's
  geometry, so the tall highlight box Babia hangs on a district does not
  count), no longer over the top of the whole chart. The cards go through the
  shared label placer (`cardPlacer`, occluders: the two pickable charts) with
  the near ring only: covered by a taller building, a card steps aside by
  about its size and never walks away; the leader follows it. The pointer
  resting on a card holds it (`pointerOnCard`, `placer.labelOnRay`): a card
  does not catch the pointer, so the ray reaching for it used to land on the
  buildings behind and swap the preview for one further back. Buildings
  behind a card open nothing, the preview stays while the pointer is on it
  (checked every 150 ms), and a click on a card's face pins nothing.
  **Drawn over the chart** (Adrián's second test, same day: the taller
  neighbours in front cut through a card's lower half and its buttons):
  every card is drawn over the scene (`drawCardOverScene` from the
  face-viewer tick, `CodeXRCommonRuntime.drawOverScene`: no depth test,
  after the chart, pinned cards by age and the preview on top), the placer
  no longer moves it for buildings (`overScene`, so it stays on its
  building), and the pointer goes with what is on top: a ray on a card
  holds it even with a building in front, and a click the cursor hands to
  that building goes to the card's button under the ray (`cardButtonOnRay`),
  or to nothing on the card's face.

The `drill-down` entity is passive (COMPONENTS.md): it carries data, never
intent. The server switches the room's mode through `analysis-view`, and the
runtime draws only while its mode is active. A late joiner replays the entity;
a scene that joined before any jump asks for it with `drilldown-state-request`.

## In the movie and the comparison

On the project evolution and the historical comparison the jump does not leave
the analysis: the timeline or the two sides stay, and show that file or folder.

| Layer | Where | Notes |
|---|---|---|
| Service | `src/core/drilldown/historyDrillService.ts` | One per analysis and room. Same messages, history and boundary checks as `DrillDownService`; `drillDownBridge.ts` sends each message to the one whose analysis is on the table (`historyDrillOf`) |
| Data | `src/core/history/historyDrill.ts`, `evolutionDrill.ts`, `comparisonDrill.ts` | A folder needs no analysis: it is a cut of the rows that every version already has. A file is analysed in each version it exists in, once per content (`gitFileVersions.ts`), and has the functions of that version |
| Datasets | `<staticRoot>/drilldown/history/` | The last two of each analysis. Never exported: an export takes the whole movie and the whole comparison |
| Room entities | `drill-down` with id `project-evolution` or `historical-compare` | The state of the bar. The result itself travels in the entity the analysis already had, with a `drill` field (`HistoryDrillView`: target, `baseRevision`, controller schema) |
| Scene | `drillDownRuntime/` (cards, bar), `projectEvolutionRuntime/drilledMovie.js`, `historicalComparisonRuntime/drilledComparison.js` | Each analysis draws its own chart. `HISTORY_CHARTS` says which charts the cards are for |

- **What can be opened.** What at least one version has, deleted files
  included. Versions without it: the movie shows an empty table with
  *a.ts is not in this version*, the comparison an empty side; the bar says in
  how many versions it exists.
- **The movie goes on.** The frame, the speed and who drives it do not change
  with a jump, up or down. Pressing Play plays the history of that file alone.
- **Fields.** For a file the controller has the charts and fields of functions,
  in a context of its own (`project-evolution:file`, `historical-comparison:file`),
  and gets the ones of the analysis back on the way out.
- **Cards.** One per building and side. Lines move between versions, so a
  function is told by its name, and by a count (`sameName`) when a file repeats
  it. Not by its signature: guests do not receive it.
- **Leaving.** Each analysis keeps its place while another one is on the table.
  A new movie or a new comparison starts at the whole project.
- **No bar** in an analysis of one file, which has nothing to open, nor in an
  exported copy.

## Limits

- The inspector needs a chart that hangs `babiaRawData` on its entities:
  boats (the default for both analyses) and the other hierarchical charts.
  Flat charts draw the drilled data but offer no card.
- **Open in editor** reaches files inside the session's analysed folder only
  (`editorNavigation`).
- Drill-down is XR-only; LivePanel and DOM analyses do not carry it.

## Tests

- `test/analysis/drillDownCore.test.cjs`: paths, crumbs, history, the file
  cache, the service end to end over real files with a fake analyzer (only
  new or changed files reach it), the bridge, the host entry and the wiring
  through the real refresh coordinator.
- `test/analysis/drillDownRuntime.test.cjs`: target resolution, crumb layout,
  status lines, the inspector's actions and the messages they send.
- `test/analysis/historyDrill.test.cjs` and `historyDrillRuntime.test.cjs`: the
  movie and the comparison, over a real Git repository and on the page.
- `test/manual/collaboration-e2e/shared-interactions.cjs evolution history`: the
  same in three browsers (host, local network, tunnel) and with a late joiner.
