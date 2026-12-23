# CodeXR Components Inventory

This folder contains the browser-side runtimes copied into generated CodeXR analysis scenes.

## Multi-part runtimes

Large runtimes are split into focused module files under
`codexr/<component>/<runtimeBase>/` (for example
`codexr/analysis-table/analysisTableRuntime/geometryUtils.js`), with the
concatenation order declared in that directory's **`manifest.json`**
(`{ "output": "<runtimeBase>.js", "parts": [...] }`). The first listed part
opens the runtime's IIFE/UMD wrapper, the last one closes it, and the parts in
between are plain declarations at wrapper scope. At injection time
`src/.../customComponents/runtimeAssembly.ts` (tests:
`test/helpers/runtimeAssembly.cjs`) joins them back into the single flat file
listed below, so generated scenes are unchanged. The assembler refuses orphan
`.js` files that are not listed in the manifest — when adding a part, add it to
`manifest.json` at the right position. Never re-create the flat file next to
its parts directory. Manual harnesses load assembled copies from
`test/manual/assembled/` (regenerate with
`node test/manual/buildAssembledRuntimes.cjs`).

## Shared Runtime

- `common/codexrCommonRuntime.js`
  - Global: `window.CodeXRCommonRuntime`.
  - Owns reusable UI helpers for CodeXR components: tooltip panels, camera-facing billboards, hitboxes, text compaction and entity creation.
  - Use this folder for logic that is useful to more than one component or future CodeXR graph.
  - **Scene helpers** (#844): `createEntity`, `sceneText` (3D label text folded to what the scene font prints, #664), `setNodeVisible` (object3D flag + attribute at once), `truncateText`, `trackResource`/`disposeTracked` (three.js resources on an owner's `disposables`), `isEditableTarget` (keyboard shortcuts skip text fields) and `prefersReducedMotion`. Agent Flow, forecast, drill-down, project evolution, dependency graph and voice call these instead of keeping copies (a one-line local alias keeps their call sites unchanged); `test/analysis/commonSceneHelpers.test.cjs` fails if a copy comes back. `prefersReducedMotion` is the OS query **or** the host's Reduce motion (#934: the Code-XR IDE writes `motion.reduce` into `#codexr-scene-preferences`, which the server refreshes on every load, and sends `scene-preferences` to the room on a change; VS Code has no such setting, so its scenes follow the OS). `onReducedMotionChange(listener)` reports both; while the host asks for it `<html>` carries `data-codexr-reduce-motion` for CSS. The render budget, the dependency graph (transitions, smell overlay) and the voice HUD ask it instead of the media query. Unit tests that run one of those runtimes in a `vm` sandbox load this runtime first with `installCommonRuntime(sandbox)` (`test/helpers/runtimeAssembly.cjs`). An export refreshes this folder with the analysis runtimes (`refreshRuntimeCopies`), so a refreshed consumer never sits next to a stale provider.
  - **Label placer** (`createLabelPlacer`, #611): any floating text (legend, tooltip, name tag, card) registers its home, size and priority; on a throttled check the placer looks at it from the viewer's eye (projected rectangles against the labels already placed, a few rays against the scene) and eases it to the nearest fully visible candidate spot when covered, back home when clear. Pure geometry in `solveLabelPlacements`; it clips a label crossing the near plane, counts only overlaps inside the viewport, measures `facing: 'fixed'` planes on their own axis, widens the default ring when nothing in it is clear, and never moves a label out of sight to clear a clash (close range, #651). The check is time-sliced (#675): at most ~2 ms per frame, resuming on the next tick, with the same final placement. Agent Flow uses it for legends, the step label, UFO name tags and planet plates. **Object legends** (#1140: the hover/click card of a building, district or station, in Agent Flow and the drill-down inspector) share `OBJECT_LEGEND`, `objectLegendHome` (just over the object's own top), the near ring only, `placer.labelOnRay` (the pointer resting on a card holds it), and `drawOverScene` + the placer's `overScene` + `buttonOnRay` (drawn over the scene like a HUD, so no neighbour in front cuts the card, it stays anchored, and its buttons take the pointer before any building). Details: `docs/agent-flow/label-placement.md`.
  - **Scene frames** (`requestSceneFrame(sceneEl, cb)` → cancel, `nextSceneFrame(sceneEl)` → Promise, #707): the one way a runtime waits for "the next frame". A standalone headset (Quest Browser) does **not** fire `window.requestAnimationFrame` while an immersive session presents; only the XR session's loop runs. The helper asks the presenting session (`sceneEl.xrSession`, else `renderer.xr.getSession()`), the window, and a 50 ms timer, and runs the callback once on whichever comes first. The dependency-graph transition, historical/evolution pipeline waits, the field-mapping corner loop and the forecast fly poll use it. The DOM scene does not load `common/`, so the virtual screen (`scheduleAnimationFrame`) and the DOM template (`afterSceneFrame`) keep local copies of the same rule. `test/analysis/sceneFrame.test.cjs` fails on any other bare `requestAnimationFrame` under `templates/`; the harnesses emulate a headset with `test/helpers/headsetEmulation.cjs` (window frames held for the session, A-Frame driven by a fake session loop).
  - **Camera flight** (`createCameraMover`, `flyCameraTo`, `frameBoundsPose`, #635): the one desktop camera mover of Code-XR (eased arc flight, soft follow, look-controls pitch/yaw write so manual control continues without a jump, hand-back on any viewer input, never in an immersive session, a cut under reduced motion, no per-frame allocations). The Agent Flow Director drives it every frame; voice "focus on", the smells list, the forecast top 10 and the evolution anomaly list use the one-shot `flyCameraTo`. Living here means no new scene asset: every A-Frame analysis scene already loads this runtime before the consumers. Details: `docs/xr/fly-to.md`.

- `common/codexrGitRefPickerRuntime.js`
  - Global: `window.CodeXRGitRefPickerRuntime`.
  - Shared Git-reference facility for the controller: the detection vocabulary (`describeSource`, `sourceCategory`, `filterByCategory`, type label/color) and an embeddable picker (`createPicker`) with two modes — `compare` (two slots + category tabs, e.g. historical comparison) and `sequence` (ordered multi-select with click-order badges, e.g. project evolution). Also `registerGitGatedMode` for the shared "disabled unless inside a Git repo" mode option. Historical comparison and project evolution both embed it.
  - Loads after `codexrCommonRuntime.js` and before the historical/project-evolution runtimes that consume it.
  - Keep graph-specific semantics, data models and protocol handling in the owning component.
  - Deliberately standalone: it keeps its own `doc()`/`createEntity()` instead of borrowing them from `codexrCommonRuntime.js`, although the load order would allow it. It must stay loadable in a bare `vm` sandbox that provides only `window` + `document` (the shape every `createPicker` test in `test/analysis/gitRefPickerRuntime.test.cjs` uses) and `require()`-able from Node for the sampler parity test. Do not de-duplicate those two helpers.

## CodeXR Runtimes

- `codexr/pointer-policy/codexrPointerPolicyRuntime.js`
  - Scene-level `codexr-pointer-policy` component: guarantees exactly ONE pointer raycaster is enabled at a time — mouse cursor on desktop, gaze cursor (`#gazeCursor` under `#head`) **only in a REAL immersive session without controllers** (mobile AR, sleeping controllers — A-Frame sets `sceneEl.xrSession` before `enter-vr`; simulated entries never do and keep the MOUSE as the pointer, since the user is still at a desk), and with controllers **the laser of whichever hand you last used** (trigger, grip or any button promotes it — never a thumbstick, which aframe-extras binds to walking (left) and turning (right), so walking must not move the laser; the press is applied synchronously and the promoted ray tests its objects at once, so the first trigger pull on the idle hand also clicks; right is only the initial default). The gaze cursor carries **no reticle geometry**: the white ring bothered headset users and was removed everywhere — hover feedback comes from the content itself. Babia's legend show/hide shares one implicit global, so a second live pointer corrupts it; this policy is what keeps legends hover-only and single-sourced. Re-neutralizes the inactive controller after every `laser-controls` cursor/raycaster injection. **A demoted controller keeps its `cursor` component** (inert while its raycaster is disabled): creating a cursor with `rayOrigin: entity` runs A-Frame's `cursor.resetRaycaster()`, which overwrites the raycaster's origin/direction with the bare entity axis — removing and re-adding cursors on handover is what re-aimed the laser ~40° above where a Touch controller points (found live in the WebXR emulator). Demotion also **sweeps the raycaster's rendered line one macrotask later**: A-Frame queues its line redraw with `setTimeout` on every intersecting tick and redraws without re-checking `showLine`, so the redraw queued just before a handover resurrects the beam permanently on the now-disabled raycaster (the "two lasers" ghost). And while the scene carries the **`codexr-screen-drag`** state (set by the virtual-screen runtime during a controller drag), `markUsed` hands nothing over: an active grab owns the pointer — stealing the laser mid-drag freezes the drag, and walking with the other stick during a grab is expressly supported.
  - **Raycast budget (#621)**, installed by the same file on load (`CodeXRRaycastBudget`): patches A-Frame's `raycaster` component so a still ray is re-tested every 100 ms and a moving one every 20 ms (explicit `interval` keeps A-Frame's rule); a press (capture-phase `mousedown`/`touchstart`/`triggerdown`/`gripdown`/`selectstart`) first replays the last skipped frame with the ray it had then, so clicks hit what the every-frame check would have reported; the auto-refresh observer watches only `class`, `id` and the selector's `[attributes]`. Also replaces `THREE.InstancedMesh.prototype.raycast` with an equivalent that skips instances whose (enlarged) bounding sphere the ray misses. Measurements: `docs/xr-performance/README.md` at the repository root.
- `codexr/immersive-rig/codexrImmersiveRigRuntime.js`
  - Rig-level `codexr-immersive-rig` component, four small jobs: (1) turns `fly` on for `movement-controls` for the duration of any immersive session (VR or AR) and restores it on exit — desktop stays ground-based; (2) saves the rig pose on **every** immersive entry and restores it on exit — VR and AR alike, because flying can strand the user mid-air or outside the room, from where desktop mode cannot recover; (3) on entering **AR** only, additionally recenters the rig at `(arX, arZ)` facing −Z, so the pedestal, controller and screens land in the user's own room instead of metres away; (4) on a **real WebXR session only** (detected via `sceneEl.xrSession`, which A-Frame assigns before emitting `enter-vr`; the simulate commands never set it), drops the rig's y to 0 so the device's `local-floor` pose supplies the eye height instead of stacking on the rig's desktop offset (1.75 + ~1.6 ≈ 3.35 m of floating, the first thing the WebXR emulator showed). Eye height otherwise lives on the scene template's rig position, which nothing in A-Frame rewrites — that is what keeps desktop, simulated and real entries at the same standing height. **Locomotion is not this component's business**: it is native `movement-controls`/`gamepad-controls` from aframe-extras (left stick walks, right stick turns, both by quaternion — no custom vector math). The runtime does ship two page-level compatibility patches for that native path: (a) aframe-extras gates all stick input on `gamepad.connected`, and Meta's Immersive Web Emulator leaves that flag `false` on session start (its runtime only syncs it inside a setter nothing invokes), so `gamepad-controls.isConnected` is taught to also trust the tracked-controls system's input-source list — which the WebXR Gamepads Module declares connected by definition; without it, lasers and triggers work in the emulator while both sticks are silently dead. (b) **`CodeXRStickGateRuntime`** (`claim(hand)` / `release(hand)` / `claimed(hand)`): a per-hand locomotion gate honoured inside a `getJoystick` patch — aframe-extras polls the gamepads directly, so events cannot intercept it. While a hand is claimed (today: the grabbing hand during a virtual-screen drag, whose stick pushes/pulls the screen), that hand's fixed locomotion role goes quiet (MOVEMENT reads the LEFT gamepad, ROTATION the RIGHT) and the other hand keeps working. The file also registers **`codexr-ar-fill-light`**: `aframe-environment-component` parents its hemisphere + directional lights under `#env`, which hides in AR (three.js does not descend into invisible nodes), leaving only the root ambient — every standard-material object (charts, pedestal, logo) went flat. Both scene templates declare a root-level directional light with this component: it idles at intensity 0 and only comes on (default 0.55) for `ar-mode` sessions, off again on exit, so desktop and VR looks are untouched. For the same AR sessions it also lifts the environment's **fog**, which `aframe-environment-component` writes onto the scene itself (`sceneEl.setAttribute('fog', …)`, ~84 m far on `forest`) and so survives hiding `#env` — without this every object fades toward a coloured horizon over the passthrough. Both the attribute and `scene.object3D.fog` are cleared on entry and the saved fog is put back on exit (or on `remove()` mid-session); VR keeps its fog.
  - Both scene templates declare `movement-controls` on the rig with its default `controls` list (must include `gamepad` — excluding it is what silently killed VR locomotion once) and provide the pointer entities by id (`#mouseCursor`, `#gazeCursor`, `#leftController`, `#rightController`) for `codexr-pointer-policy`.
- `codexr/analysis-table/analysisTableRuntime.js`
  - Owns the XR table, visual surface, table modes and chart containment.
  - The anchor pass centres the chart's PRIMARY bounds (bars, sectors) and then shifts it just enough to keep the CONTAINMENT bounds (axes included) on the usable tabletop; `getChartStatus()` reports `off-table` (with `overhangX/Z`) instead of `ok` while they stick out. Measurements recompute a geometry's bounding box whenever its position attribute changed (`refreshGeometryBoundingBox`): three.js never invalidates the cached box, and Babia axes rewrite their positions in place.
  - **Rebuild and reveal (1.2.1).** A chart that is being (re)built is hidden until its first fit: containment's `beginRebuild(reason)` hides `object3D` (on init, on a chart switch from `applyChartTypeToEntity`, and during a data transition whose new rows overflow the table, via `guardDataTransitionOverflow` in `tick`), the first `tryNormalize` fits without animating and calls `finishReveal()`, and a 6 s safety timer (`CHART_REVEAL_SAFETY_MS`) reveals it whatever happens. A chart whose source has zero rows (`resolveChartSourceRowCount`, read from the producer's NotiBuffer) enters an explicit empty state (`reason: 'no-data'`) instead of an axis error or an endless "rebuilding". The tabletop anchor rests the LOWER of the primary and containment floors on the table, so a scatter chart's axes no longer sink below its smallest bubble. `requestRenormalize` has a trailing edge, so the last request of a burst (the one that sees the finished geometry) always runs.
  - `babiaCompat.js` part: three BabiaXR compatibility patches (written for 1.3.4, still needed on 1.5.0), installed at load (before any entity initialises). (1) Axis lines are written directly instead of through `animation__<axis>axis`, which A-Frame 1.7.1 never applies to `line.end` (an axis otherwise keeps the length of its first build forever); every resize asks the enclosing containment for one re-fit. (2) A `babia-queryjson` with neither `data` nor `url` waits instead of fetching the empty URL (the page itself): generated scenes declare the row slice that way, so a row-budgeted chart's first build is already the slice. (3) `babia-pie`/`babia-doughnut` elements ignore a `removeChild` of a hover legend (`.babiaxrLegend`) that a rebuild already removed, which Babia's `mouseleave` otherwise turns into an uncaught error (CHARTS-16).
  - **Reveal in XR scene (#178)** (`sceneReveal.js` part, before `policyAndRegistration.js`): listens for the room message `reveal-in-scene` { path } (path relative to the analysed folder; sent by `core/server/analysis/sceneReveal.ts` when the editor asks) and, in the classic mode, finds the file's chart element (`babiaRawData.relativePath` on boats, `babia-name` on bars and cylinders, a bare file name as fallback), hangs a bobbing marker over it in world space for 8 s and fires `mouseenter` so Babia shows its legend; in the dependency-graph mode it asks the graph's `revealFile(relativePath)` (pins the node's card). Only a page on this machine reacts (`isLocalPage`), so a guest's view never jumps; it registers through `CodeXRCollaborationRuntime.getClient().onMessage` and exposes `CodeXRSceneReveal.reveal(path)`. A payload with `fly: true` (#635: the Code-XR IDE asks for it; VS Code's reveal does not) also flies the desktop camera, routed by mode like voice "fly to" (`CodeXRSceneReveal.flyTo`, `lastReveal()`); see `docs/xr/fly-to.md`.
  - **Show an agent turn in the scene (#541)** (`sceneHighlight.js` part, right after `sceneReveal.js`, whose path normalisation and local-page rule it reuses): listens for the room message `highlight-in-scene` (`{ action: 'set', files: [{ path, functions? }] }` with paths relative to the analysed folder, or `{ action: 'clear' }`; sent by `core/server/analysis/sceneHighlight.ts`, which defines the format) and outlines the matching elements: in the classic mode the chart elements of the files (`babiaRawData.relativePath`/`filePath`, `babia-name`) and of the named functions (`functionName` rows), in Agent Flow the buildings and function floors it reads from `CodeXRAgentFlowRuntime.highlightEntities()` / `highlightBox(index, floor)`. Steel outline, flat roof plate for files, a label each (capped at 12); no glow. Other analyses draw nothing. A once-a-second watch redraws when the city moved and clears on an analysis switch; Escape in the scene clears; exposes `CodeXRSceneHighlight.apply(payload)` / `.clear()`. Pinned by `test/analysis/sceneHighlight.test.cjs`.
  - Containment applies a per-chart fit strategy (`chartFitProfiles.js` part): `uniform` for circular charts (pie/doughnut stand rotated 90° — one factor on all axes so the disk stays circular), `planar-uniform` for row charts with flat axis labels or round geometry (x/z converge to the same scale value), per-axis for everything else.
- `codexr/xr-chart-mapping-ui/xrChartMappingUiRuntime.js`
  - Owns Field Mapping, live chart switching, contextual panel views and transactional metric mapping.
  - Feeds row-budgeted charts (everything except boats) from a top-N sliced `babia-queryjson` datasource (`chartDataSlice.js` part): ranked by the mapped magnitude, rows violating `numeric-positive` value rules filtered out, one row per Babia element key. Chart construction (rotation, base attributes, budgets) follows the generator-injected presentation profile (`#codexr-chart-base-config`), with a fallback mirror in `mappingProfiles.js`.
- `codexr/analysis-mode/analysisModeRuntime.js`
  - Owns mode switching between normal analysis, historical comparison and dependency graph.
  - **Mode lifecycle contract** (epic #72, S7). `changeAnalysis` cancels instead of queueing:
    a newer pick aborts the activation in flight (`activation.signal`, also on
    `activation.token.signal`; `token.isCurrent()` turns false) and starts at once. A lifecycle
    passes that signal to every `fetch` and returns early from `activate` when the token is no
    longer current. `activate` has a timeout (`activateTimeoutMs` on the lifecycle, default 45 s;
    project evolution declares 90 s); `captureState`/`restoreState`/`deactivate` are abandoned
    after 8 s. An abandoned activate that settles later is deactivated once more. A failure (throw,
    rejection or timeout) lands on the selector with the reason on its own status line and the
    failed option relabelled "Retry: …", does not become `requestedMode`, and sends
    `analysis-mode-selection` when the pick was local (not for a failure caused by the room's
    echo); the echo of the failed pick is ignored for 5 s. `openSelector` announces the selection
    only if no newer pick happened meanwhile. A mode reports opening progress with
    `setSelectorStatus(message, tone)`. `getState()` exposes `activation`, `lastError` and
    `selectorStatus`. A lifecycle whose data cannot load must reject (dependency graph and
    historical comparison do, through `applySharedState(snapshot, { signal, rethrow: true })`),
    never sit on an empty table that says "ready". Pinned by
    `test/analysis/analysisModeLifecycleContract.test.cjs`.
- `codexr/dependency-graph/dependencyGraphRuntime.js`
  - Owns the dependency graph visualization, layouts, filters, navigation and dependency-specific interaction.
  - Uses `CodeXRCommonRuntime` for tooltip presentation and billboard behavior.
- `codexr/agent-flow/agentFlowRuntime.js` (loads right after the dependency graph runtime)
  - Owns the Agent Flow mode (#319): an AI coding agent's session replayed or followed live on the table. See `docs/features/AGENT_FLOW_XR.md`.
  - Registers `codexr-city`, Code-XR's own city chart (layout and look modeled on babia-boats from BabiaXR, GPL-3.0): nested folder plates and instanced buildings, with an API (`getBuildingTop`, `setBuildingHeight`, `addScaffold`, `setRoofTint`, `demolish`, `raise`, `setFoundation`, `setHazard`, ...) that the worker and effect layer goes through instead of reaching into entities.
  - Draws one worker per actor (the main agent and each sub-agent), their actions (scan, radar, scaffold and crane, test tower, permission sign), the sub-agent airfield (control tower dock, hangar bays, radio links; airfield.js), the timeline and the controller view `agent-flow`. Persistent marks are recomputed from the playhead, so seeking is exact; live effects are capped at 40 and workers at 12; reduced motion draws everything static.
  - Director camera (#620, desktop only, off by default, `C` key): `directorPlanner.js` is the pure shot planner (step -> shot, hold, hysteresis, idle) and pose math; `directorCamera.js` eases the rig/look-controls to the shot each frame from `tickView`, hands back on any viewer camera input and never runs in an immersive session. See `docs/agent-flow/director.md`.
  - Code Forecast weather (#633, `forecastWeather.js`, after `mcpSky.js`): draws the server-joined `dataset.forecast` (no model in the browser) as instanced clouds and rain in the cloud band (`skyLayers.js` `cloudAltitude`, between the UFO lane and the legends), a lightning strike and a `risk` legend card when a write lands on a storm building, the turn summary line in the controller and the `Forecast` toggle; the Director makes a risky edit an urgent close-up. See `docs/agent-flow/forecast-weather.md`.
  - Record and share (#1128, `replayShare.js`, after `controllerPanel.js`): a DOM "Share" group at the top right on desktop screens (hidden in VR/AR): Record video (`canvas.captureStream` + `MediaRecorder`, WebM VP9/VP8, from the first step with the Director on, stops at the end), Export replay (`.codexr-replay.json`, privacy on by default) and Open replay (local viewer only, drawn on this screen, never sent to the room). Saves through the browser's download, or `CodeXRHostBridge.saveFile` in the IDE's scene view. The pure half mirrors `core/agent-flow/agentFlowReplay.ts`. See `docs/agent-flow/record-and-share.md`.
  - Room messages: `agent-flow-sources-request`, `agent-flow-open`, `agent-flow-close`, `agent-flow-delete` (#1139, an ended Claude Code chat, local viewers only) -> `agent-flow-sources`, `agent-flow-error`, `agent-flow-deleted`; shared entity `agent-flow`. `highlightBoxes.js` (#541) hands "Show in scene" its buildings and their world boxes (`highlightEntities`, `highlightBox`). `pointer.js` (#1141, `docs/agent-flow/pointing.md`) lights the building a `reveal-in-scene` names (`pointAt`, `clearPointer`). `hostPreferences.js` (#1154) starts the mode with the person's settings (`agentFlow` in `#codexr-scene-preferences`) and applies what changed of them on `scene-preferences`. Pinned by `test/analysis/agentFlowRuntime.test.cjs` and the harness `test/runners/run-agent-flow-harness.cjs`.
- `codexr/forecast/forecastRuntime.js` (loads right after the Agent Flow runtime)
  - Owns the Code forecast mode (#618): which files will change next and which will need a bug fix, learned from the project's Git history and drawn as weather over a city. See `docs/forecast/README.md` (repository root).
  - A squarified treemap of instanced plates and buildings coloured by risk; storm clouds with ribbon lightning and one shared flash light, rain as one line-segment buffer, a thin overcast, sun glints; the forecast panel (Bug-fix / Change tabs, top 10, back-test beside the naive baseline, Recompute) as controller view `forecast`; a hover card with both probabilities and the reasons. Draw calls do not grow with the city; reduced motion freezes the rain and keeps a steady bolt. The Knowledge layer (#640, part `knowledgeLayer.js`, after `controllerPanel.js`) recolours the same buildings by main owner (Okabe-Ito palette, initials by default), wraps orphaned files in one instanced ghost mesh, adds the truck-factor banner and the owner legend, and hides and stops ticking the weather. The Briefing tour (#646, part `briefingTour.js`, before `modeLifecycle.js`; docs/briefing/tour.md) fetches the entity's `briefingUrl`, walks the desktop camera through the briefing's items with `CodeXRCommonRuntime.flyCameraTo`, one caption card per stop, a DOM HUD and a panel button.
  - Room messages: `forecast-run` {force}, `forecast-state-request` -> `forecast-state`, `forecast-error`; shared entity `forecast` (with `datasetUrl`). Pinned by `test/analysis/forecastRuntime.test.cjs` and the harness `test/runners/run-forecast-harness.cjs`.
- `codexr/futures/futuresRuntime.js` (loads right after the Code forecast runtime)
  - Owns the Alternative futures mode (#1006, epic #997): the base city (the folder's classic analysis) and one city per future of the repository's newest futures session, side by side on the analysis table, on one ground plan the server computes over the union of paths (`src/core/futures/futuresScene.ts`), so a file stands on the same lot in every city. See `docs/futures/xr-mode.md` (repository root).
  - Parts: `configAndState.js`, `cityLayout.js` (the row of slots, pure), `cityScene.js` (four instanced meshes for every city at once: ground slabs, district plates, buildings, translucent ghosts of deleted files; draw calls do not grow with files or futures), `sceneOverlays.js` (a plaque behind each city with its numbers, tests mark and SUGGESTED / ADOPTED badge; the caption lectern with the task and the Okabe-Ito legend; the hover card with before -> after metrics), `controllerPanel.js` (controller view `futures`: sessions Older / Newer, one row per city with Focus and Adopt, best per criterion, the suggestion, Discard all, Overview; Adopt and Discard take two presses), `modeLifecycle.js`. Hover is polled from every `[raycaster]` (mouse and VR lasers); Focus flies with `CodeXRCommonRuntime.flyCameraTo` (a cut under reduced motion). Scene helpers come from the common runtime.
  - Room messages: `futures-state-request` -> `futures-state`, `futures-select` {sessionId}, `futures-adopt` {futureId} -> `futures-adopted`, `futures-discard` -> `futures-discarded` (adopt and discard from this machine only), `futures-error`; shared entity `futures` (with `datasetUrl`). Pinned by `test/analysis/futuresRuntime.test.cjs`, `test/futures/futuresScene.test.cjs` and the harness `test/runners/run-futures-harness.cjs`.
- `codexr/drill-down/drillDownRuntime.js` (loads right after the Alternative futures runtime)
  - Owns the drill-down navigation (#333): pick a building or a district of a boats chart, choose Analyze, and the table switches in place to the analysis of that file or folder, on the same server. See `docs/features/DRILL_DOWN_XR.md`.
  - Draws the inspector card (Analyze file / Analyze folder / Open in editor), the breadcrumb bar on the table's front edge (Back, Forward, Home, `project > folder > ... > current`, one status line) and the loading card; the drilled chart has its own root and namespaced tree uids, the classic chart is parked, never removed.
  - Room messages: `drilldown-open`, `drilldown-goto`, `drilldown-back`, `drilldown-forward`, `drilldown-home`, `drilldown-state-request` -> `drilldown-error`; shared entity `drill-down` (passive: it draws while the `drill-down` table mode is active). Pinned by `test/analysis/drillDownRuntime.test.cjs`.
  - **Notes on scene nodes (#591)** (`sceneNotes.js` part, right after `inspectorCard.js`, whose cards it adds to): a pinned card of a file or folder offers **Add note** to the Code-XR IDE's own scene (`CodeXRHostBridge.addSceneNote(note)`) and to pages on this machine (room message `scene-note` -> `scene-note-added` / `scene-note-refused`), never to a guest or an exported copy. A desktop gets a small DOM box for the text (Ctrl/Cmd+Enter adds, Escape cancels); inside an immersive session the note goes without text. The note is `{ kind: 'file' | 'folder', path, metrics, text }`, defined in `core/agent-prompts/sceneNotes.ts`. Follows the room's entity `scene-note-markers` (`{ paths }` relative to the analysed folder, written by `core/server/analysis/sceneNotes.ts`) and draws a stem and a small flat tag over each noted building of the classic or drilled chart, redrawn once a second while any is marked, for everyone in the room; the text never leaves the host (#1177). Cards with four buttons wrap them onto two rows. Pinned by `test/analysis/sceneNotesRuntime.test.cjs`.
- `codexr/voice/codexrVoiceRuntime.js` (loads right after the drill-down runtime, before the debug runtime)
  - Talk to the open AI chat (#1159, replaces the voice commands of #619/#682): push-to-talk (hold V, the microphone button, Y/B on a controller) and the typed box (`/`) send what the person said, as said, to the AI chat open on the scene's folder: Claude Code with the Code-XR plugin, or an open chat of the Code-XR IDE. Without such a chat the HUD row, the keys and the controller buttons do not exist. See `docs/voice/README.md`.
  - Parts, in order: `recognition.js` (worded errors), `localSpeech.js` (the local listener, below), `hud.js` (listening ring, typed box, notices, consent cards, the conversation for screen readers, in-headset notices), `agentLink.js` (polls `agent-voice-status`, sends `agent-voice-send`, over the collaboration room or `window.CodeXRAgentVoiceHost`), `agentSpeech.js` (`speakableText`: the answer's prose without code, diffs, tables, commands or links; read with Code-XR's own voice: `voice-tts` to the host, Web Audio playback of the PCM it returns, never `speechSynthesis`, #1164; toggle `codexr:voice:read-aloud`), `registration.js`.
  - Owns no scene state and runs no scene action: it only carries words to the chat and its answer back. The runtime loads in a bare `vm` sandbox without a document and mounts nothing there. Pinned by `test/analysis/voiceRuntime.test.cjs`; browser path `test/runners/run-voice-harness.cjs`.
  - Uses the browser's Web Speech engine only after an explicit consent card (stored as `codexr:voice:consent`); unsupported browsers get the typed box.
  - Host side: `core/server/analysis/agentVoiceBridge.ts` (local peers only) over the file mailbox `core/voice/agentVoiceMailbox.ts` (`~/.codexr/agent-voice/`). Listeners: the Agent Kit plugin (`apps/agent-kit/plugin/hooks/voice.js` + the app-only MCP tools of `apps/agent-kit/src/mcp/agentVoice.ts`) the IDE (`apps/ide/src/main/agentSessions/agentVoiceChats.ts`) and the Claude Code of VS Code's terminals (`core/server/analysis/terminalChats.ts`).
  - Local speech-to-text (#687, #1175), the only speech path in every browser: `localSpeech.js` (after `recognition.js`) records push-to-talk audio with `getUserMedia` (ScriptProcessor, no worklet module), downsamples it to 16 kHz as it arrives (`createResampler`, no edge between pieces) and streams quarter-second pieces of 16-bit PCM as `voice-stream` over the collaboration room (or to `window.CodeXRVoiceSpeechHost`); the host answers `voice-stream-text` with the text so far while recording and the final text after the release. `voice-speech` asks for the model's status or starts its one-time download after the model consent card. Host side: `core/server/analysis/voiceSpeechBridge.ts`, `core/voice/liveTranscript.ts`, `core/voice/localSpeech.ts`; the engine bundle is `dist/speech/recognizerEngine.js` with `dist/speech/sherpa-onnx/`. See `docs/voice/README.md`.
- `codexr/agent-call/codexrAgentCallRuntime.js` (loads right after the voice runtime)
  - The video call with the AI (#1165): in Agent Flow, with a chat on the table and nobody sharing, the main virtual screen shows the shared sessions' avatar in its own colours. It speaks while Code-XR's voice sounds, is still while the person talks and looks up while the chat works. See `docs/agent-flow/video-call.md`.
  - Reads only: `CodeXRAgentFlowRuntime.representedChat()`, `CodeXRVoiceRuntime.getPresence()`, `CodeXRAvatarRuntime.getAssetManager()`. The panel belongs to the virtual screen, which mounts it through `setIdleContent` / `setIdleContentActive`. Pinned by `test/analysis/agentCallRuntime.test.cjs`; browser path `test/runners/run-agent-call-harness.cjs`.
  - Host preferences `agentFlow.aiFace` / `agentFlow.aiRobot` (#1168), read with the common runtime's `embeddedScenePreferences()` and followed live with `onScenePreferencesChange(listener)`, which the voice runtime uses too.
- `codexr/agent-chat/codexrAgentChatRuntime.js` (loads right after the video call)
  - The conversation with the AI (#1202), a panel attached to the right edge of the main virtual screen (`setSidePanel` / `setSidePanelActive`): what was said or typed from the scene and what the chat answered. One canvas on one plane; presses are found by uv. The Markdown of the answers, tables and code included, is laid out by the runtime itself (`parseMarkdown`, `layoutMarkdown`), with no library. See `docs/agent-flow/video-call.md`.
  - Draws the room's `agent-chat` entity, written only by the server (`src/core/server/analysis/agentChatLog.ts`), and the words being said from `CodeXRVoiceRuntime.getState()`. The only place where the conversation shows. Scrolling is each viewer's own. Pinned by `test/analysis/agentChatRuntime.test.cjs`; browser path `test/runners/run-agent-call-harness.cjs --chat`.
- `codexr/historical-comparison/historicalComparisonRuntime.js`
  - Owns historical Git source selection and two-zone comparison rendering.
- `codexr/project-evolution/projectEvolutionRuntime.js`
  - Owns the project-evolution "movie": timeline source selection (embedding the shared picker in `sequence` mode), frame playback, the movie overlay and panel, and offline movie generation from an export's `gitData`.
  - Loads right after the historical-comparison runtime (both embed `CodeXRGitRefPickerRuntime`).
  - Measured complexity exception: `framePlaybackEngine.js` `applyBridgeFrameToChart` (CCN about 20) is a linear chain of async steps, each followed by a view-generation guard (`isEvolutionViewCurrent`). The count is guard depth, not branching; splitting it would scatter the guards. Leave it as it is.
- `codexr/virtual-screen/virtualScreenRuntime.js`
  - Owns a shared virtual screen and screen broadcast interaction. Also the base for screen subtypes: `contentKind: 'fixed'` + `registerContentProvider(id, build)` hosts immutable locally-rendered content (no video surface, no share button) while inheriting chrome, drag/resize, follow and the shared `screen` entity.
  - Collision bumpers: look-at, drag and resize stop at the room shell (bounds derived from the `codexr-room` entity, `collisionBounds` override) and at other screens; dragging slides along obstacles. `collisionEnabled: false` opts out. **In `ar-mode` the room-derived bounds are skipped entirely** (checked live, before the cache, so desktop/VR keep the cached shell exactly as before and an explicit `collisionBounds` override still applies): screens move freely in the user's own space instead of bumping into invisible walls. Screen-vs-screen obstacles stay on in every mode.
  - **Placement registry** (`placementRegistry.js` part, 1.2.1): the obstacles are other screens, every shown entity carrying `data-codexr-panel-obstacle` (a panel registers by carrying the attribute and releases by being hidden or removed: the project evolution playback overlay, the dependency graph's legend board) and `#codexr-analysis-table-geometry` extended upward by `tableChartHeadroom` (default 2.2 m, the standing charts). Obstacles are oriented boxes tested against the whole panel with the separating-axis test, not against sampled points (two screens crossing at an angle slipped between the points). **Placement** (`placeInFrontOfUser`: + Add screen, Bring) runs `findFreePlacement`: the front spot if free, else one screen size plus 0.25 m to the right, left, up, then further rings. A spot is also blocked when, seen from the viewer, its silhouette overlaps another screen or tagged panel (stacked in depth without touching still hides it; the table is not an occluder), and every spot is clamped into the room shell, so "nothing free" keeps the clamped target, never a spot through a wall (#103). **Non-screen panels** use the same registry through `CodeXRCommonRuntime.resolvePanelPlacement(panelEl, target, { size, viewer, avoidTable, preferUp })`: the evolution playback overlay each time it is shown, the field-mapping controller's corner every frame (`avoidTable: false`). **Follow** goes through the same bumper as drag. A screen whose current pose is already blocked moves and turns freely, so a panel appearing over it cannot freeze it. To make a new panel avoidable, tag its root entity; nothing else to register.
  - Drag depth ("grab and reach"): while a `move` drag is live, the mouse wheel steps the screen along the camera→screen axis (`dragDepthStep`), and the **grabbing controller's thumbstick** does the same continuously — the handler only records the deflection (thumbstickmoved fires on change, not while held) and the drag loop applies `controllerDepthSpeed` m/s per frame; stick forward pushes away, and stick x slides the screen sideways along `depthAxis × up` at the same speed. Depth works by shifting the interaction PLANE (that is what slides the ray-plane intersection along the ray); the lateral offset must shift ONLY the screen's reference position — a plane shifted parallel to itself leaves the intersection untouched, so routing lateral through the plane moves the screen by a tiny depth-coupled residual instead (observed live). The depth target is clamped (`dragDepthMaxLead` against bumper accumulation, `dragDepthMinDistance` so pulling stops before the user's head); the lateral target gets the same lead clamp. A controller drag also claims its hand in `CodeXRStickGateRuntime` (that stick stops walking/turning; the other hand keeps its role) and holds the scene state `codexr-screen-drag` so `codexr-pointer-policy` never hands the laser away mid-grab — both released on every endDrag path.
  - Media transport is chosen per viewer: same network → direct WebRTC; through the
    tunnel → frames relayed by the server (`relayTransport.js` part, VP8/Opus via
    WebCodecs, JPEG images where WebCodecs is missing). A viewer only reports `live`
    once a real frame is painted, and a direct connection that delivers nothing for
    6 s falls back to the relay.
  - The relay encodes **once** for the whole audience: extra viewers only ask for a
    keyframe. Quality follows the audience size (the same encoder is reconfigured,
    never duplicated) and three temporal layers let the server thin the stream for a
    congested viewer alone. There is no viewer cap — see `docs/features/CLOUDFLARE_REMOTE_ACCESS.md`
    for what it costs the host's uplink.
  - Ownership invariant: **only the sender publishes broadcast fields on the room's
    screen entity**; a viewer's connection failures stay its own. Viewers that join
    before broadcast-start are parked by the server (`viewer-waiting`) and served the
    moment it starts; a stuck viewer re-joins itself on a bounded watchdog.
  - **One screen, one broadcaster** (server-enforced: `broadcast-denied`). Role-aware
    chrome: Share only on a free screen, a green `Join · name` button on screens with
    a broadcast you are not watching, × leaves/stops per role. A leave sets a local
    `viewerOptOut` that sticks until Join (or the broadcast ends/changes hands);
    clicking shared content only shows a transient "who is sharing" note.
- `codexr/virtual-screen/codexrMultiScreenManagerRuntime.js`
  - Owns screen creation, placement and multi-screen controls.
- `codexr/collaboration/codexrCollaborationRuntime.js`
  - Owns shared presence, identity, avatars, pointers and collaboration entities.
  - One person, many views (#352, `selfView.js` part): every local view (IDE pane, `localhost` tabs) is the same
    participant; the view the person moves in sends `self-view`, the server relays it to their other local views and
    keeps it for a late one. A view never re-sends a camera it was given, its starting pose is not a move, and a view in
    a headset neither leads nor follows. See `docs/collaboration/same-device-views.md`.
  - **Shared interactions (#1177)** (`sharedInteractions.js` part): what a person does on purpose on the table (a click, a
    button) is seen by everyone; a hover, the camera and the pickers are private. `createSharedInteraction` (open cards, a
    switch) and `createSharedPlayback` (a replay or a movie) are the only way an analysis does it: `sharedTable.js` (Agent
    Flow), `sharedPins.js` (drill-down), `sharedSelection.js` (dependency graph), `sharedMovie.js` (evolution), `sharedMapping.js` (chart and axes), the guide's page and the DOM scene's
    open boxes. Share from
    the `...ByPerson` handler, never from the function that draws. BabiaXR's own click-pinned legends are shared for every
    chart that shows them. Contract, table and how to add one: `docs/collaboration/shared-interactions.md`; every control: `docs/collaboration/interaction-audit.md`.
    Buttons are made with `pressable`, and what only the host's computer may do goes through `hostRoute` / `askHost` /
    `openInEditor` (common runtime): no runtime keeps its own copy.
  - Terminal disconnects show a full-page screen (`disconnectScreen.js` part) and stop
    the reconnect loop: `session-ended` (host stopped the server) and `participant-kick`.
  - Reconnects back off exponentially (0.9 s doubling, 15 s cap, jitter), reset on open. A
    runtime that throws while applying a message or a snapshot entity is logged and isolated, so
    the rest of the snapshot still applies; the `analysis-view` entity is applied last.
  - **Passive mode-entity contract** (applies to EVERY analysis-mode runtime, present and future):
    a mode's shared entity (`dependency-graph`, `historical-comparison`, `project-evolution`, …)
    carries DATA, never intent. `applySharedState` stores the payload and renders only if its own
    mode is already active or activating (each runtime gates on its `is<Mode>ActiveOrActivating()`
    helper); it must never call `transitionTo` toward its own mode from an inactive state nor send
    `analysis-mode-activate`. The ONLY things that change the active mode are the authoritative
    `analysis-view` entity (published by the server, and by the export manifest) and explicit user
    actions. Rationale: entity snapshots replay on room joins and on offline-export boots, in
    arbitrary order — an entity that self-activates steals the table from whatever mode the user
    left active (the bug that made exported copies open in project evolution). Pinned by
    `test/analysis/dependencyGraph.test.cjs` (contract across all three runtimes) and behavior
    tests in `projectEvolutionRuntime.test.cjs`.
  - **Exported git data (`manifest.gitData`)**: when the export pre-analyzed the git timeline,
    the manifest carries a `gitData` section: synthesized references (every exported source plus
    `payloadUrl` + `itemCount`), `timelineSourceIds` (ascending), `suggestedSourceIds` (computed
    at export time with the SAME sampler), `maxFrames` and `workingCopyPayloadUrl`. Every payload
    carries BOTH identity keys (`comparisonKey` and `evolutionKey`), so one file per revision
    serves historical comparisons and movie frames alike. The git-mode runtimes gate on the
    PRESENCE of `gitData`, never on `schemaVersion`: with it, historical compares any pair
    locally (its `offlineGitData.js` part ports the server's delta counters) and evolution
    generates Auto/Range/Manual movies locally (`CodeXRGitRefPickerRuntime.sampleTimeline`, a
    parity-tested port of `gitTimelineSampler.ts`, lives in the shared picker runtime); without
    it, both fall back to replaying whatever was computed before export.
  - **Offline-export contract**: when the `/api/collaboration/session` probe fails, the client
    fetches `./codexr-export-manifest.json` (written by Export Analysis Folder into the copy,
    never into the live session folder). A valid manifest (`kind: 'codexr-export'`) makes the
    client the offline stand-in for the session: `getSessionInfoAsync()` resolves with the
    manifest's `capabilities` (same field names the live session API uses, so every mode's
    availability gate works unchanged), the manifest's `entities` are injected through the same
    `applySharedState`/`pendingEntities` path a room snapshot uses (entities carrying a
    `resultUrl` are fetched first), and no WebSocket is ever opened. `isOfflineExport()` and
    `getOfflineExportManifest()` expose the flag; the dependency/historical/evolution runtimes
    use it to turn server-only actions into notices, and project evolution flips its frame-URL
    preference to each frame's own pre-generated file (`frame.url`) ONLY in this mode — the
    online bridge preference is untouched.
- `codexr/text-font/codexrTextFontRuntime.js` (multi-part: `fontAtlas.js` + `textFont.js`)
  - Owns the scenes' text font (#664): a Roboto MSDF atlas covering Latin-1 and Latin Extended-A plus `– — ‘ ’ “ ” … € • →`, inlined as base64 and installed from in-memory blob URLs, so text renders offline and over `file://`. It sets A-Frame's `text` schema default `font` (the one shared setting; every `a-text`/`text` without an explicit `font` uses it) and hooks `getFontImageSrc` for the atlas page. The font blob URL carries a `#codexr-latin-msdf.json` fragment because A-Frame only picks its `msdf` shader for URLs containing `-msdf.`.
  - It also wraps `initMesh` so every text geometry measures as EMPTY while it has no positions: three-bmfont-text's `computeBoundingBox`/`computeBoundingSphere` read `attributes.position.array` unguarded, and an `a-text` with no value joins the scene before it has one, so any `Box3.setFromObject` over it threw (the analysis table's bounds pass, caught by `test:xr-chart-bounds-harness` once the font stopped being fetched from a CDN the harnesses block).
  - `CodeXRTextFont.displayText(value)` keeps covered characters, folds the rest to their base letter (NFD) or `?`. Runtimes that build text from user data (author names, translated cards) go through it; the forecast runtime's `sceneText` delegates to it and keeps an ASCII fallback for when the runtime is absent.
  - `fontAtlas.js` is GENERATED by `scripts/fonts/build-text-font-atlas.mjs` — regenerate, never hand-edit; `text-font/README.md` has the steps and `OFL.txt` the licence. Must load first, before any runtime creates text.
  - Owns avatar rendering, the bundled glTF avatar asset (auto-fitted to a human
    height), per-player colour tinting and the billboarded name tags.
- `codexr/xr-room/codexrRoomRuntime.js`
  - Owns the CodeXR room shell and local room texture assets.
  - **In AR the room must be functionally GONE, not just hidden**: `hide-on-enter-ar` only clears `object3D.visible`, and A-Frame raycasters ignore `visible` — the invisible walls kept truncating lasers and stealing hover. On entering `ar-mode` every `[data-codexr-room-part]` drops `babiaxraycasterclass` (with a `[raycaster] → refreshObjects()` sweep, since A-Frame does not watch class mutations); exiting restores the class. `rebuildRoom` re-applies the current mode, so a schema update mid-AR cannot resurrect the invisible colliders. The screen bumpers ignore the room shell in AR separately (see the virtual-screen entry).
- `codexr/guide-screen/guideScreenRuntime.js`
  - Owns the in-room user guide: a fixed-content SUBTYPE of the virtual screen (well-known id `guide`, content provider `codexr-guide`). The parent contributes chrome, drag/resize, follow/look-at, minimize and the room-shared `screen` entity; this runtime contributes the immutable guide content (the same declarative model rendered as the served `guide.html`) plus its own interactions (tabs, Guide/Data glossary toggle, pagination — local per participant).
  - Must load after `virtual-screen/virtualScreenRuntime.js` and the multi-screen manager.
- `codexr/logo/codexrLogoRuntime.js`
  - Owns the 3D CodeXR mark floating over the analysis table while it is EMPTY (table mode `selection`, which is also the transit hop while an analysis is being prepared). Extrudes contours generated offline from `resources/icon.svg` (`logoContours.js`; regenerate rather than hand-edit — `AFRAME.THREE` ships no `SVGLoader`), assembles the frame and the X/R letters on entry and takes them apart on exit.
  - Decoration only: no raycaster class (it must never swallow a click) and it lives outside `#codexrAnalysisSurface`, so the selection sweep does not own it. It reads the table's mode from `componentchanged` on `#codexrAnalysisTable` and goes completely still when `CodeXRRenderBudgetRuntime` reports `static` (also how reduced-motion arrives).
- `codexr/render-budget/renderBudgetRuntime.js`
  - Owns local FPS/render quality monitoring.
- `codexr/dependency-visual-budget/dependencyVisualBudgetRuntime.js`
  - Owns dependency graph visual density budgeting.
- `codexr/debug/codexrDebugRuntime.js`
  - Owns `CodeXRDebug` diagnostics, status, watch and HUD.
- `codexr/xr-chart-debug/xrChartDebugRuntime.js`
  - Owns legacy chart debug helpers for positioned XR charts.
- `codexr/dom-scene/codexrDomSceneCollaborationRuntime.js`
  - Owns DOM-scene collaboration glue.

## Recommended Load Order

1. `codexr/text-font` first (it changes A-Frame's text default, so it must run before any text is created). Room, collaboration, avatars and virtual screens; the `guide-screen` runtime right after the virtual screen + manager (it is a virtual-screen subtype); `codexr/logo` with the room (scene decoration, no dependencies of its own).
2. `common/codexrCommonRuntime.js`, then `common/codexrGitRefPickerRuntime.js` (before the Git analyses that embed it).
3. `codexr/pointer-policy/codexrPointerPolicyRuntime.js` (scene-level pointer arbitration, before anything that assumes pointers), then `codexr/immersive-rig/codexrImmersiveRigRuntime.js` (fly toggle + pose save/restore + AR recenter + the gamepad-connected compatibility patch; must be registered before the user can enter an immersive session).
4. CodeXR charts, mapping UI, chart debug and analysis table.
5. Analysis mode and mode-specific runtimes (historical comparison, then project evolution).
6. Render budgets before visualizations that consume them.
7. Dependency graph and other CodeXR graphs (agent flow, drill-down), then `codexr/voice` (calls the others' APIs only at command time), then `codexr/agent-call` (reads Agent Flow, the voice and the virtual screen) and `codexr/agent-chat` (the same three and the room).
8. Debug runtimes last.

Generated scene filenames are intentionally flat (`codexrCommonRuntime.js`, `dependencyGraphRuntime.js`, etc.) so existing analysis output remains simple and self-contained — multi-part runtimes are assembled back into these flat names at injection time.

## The DOM scene does not load `common/`

`templates/xr/html/dom-visualization-template.html` loads exactly eight runtime
scripts: text font (first), avatar, collaboration, virtual screen, multi-screen manager, pointer
policy, immersive rig and DOM-scene collaboration. `codexrCommonRuntime.js` is
not among them, so those runtimes must stay self-contained and must not call
`CodeXRCommonRuntime`. This is why `cloneVector` exists in four runtimes
(avatar, collaboration, DOM scene, virtual screen) — and the four copies are
not interchangeable anyway: avatar takes a fallback, DOM scene returns a zero
vector and coerces with `Number()`, collaboration and virtual screen return
`null` and keep only finite numbers. Leave them separate.

## Live channel runtime (`live/`)

`live/liveChannel.js` defines `window.CodeXRLiveChannel`, the only code in a
page that opens a live WebSocket (`/codexr-live` on the page origin, `wss:`
behind HTTPS). It reconnects with exponential back-off (1 s to 30 s, +20%
jitter), replaces a socket silent for three server heartbeats (45 s), and calls
the page's `onResync` once when the greeting after a reconnect shows a missed
update (revision) or a restarted server (epoch). Its constants mirror
`src/core/server/live/liveChannelProtocol.ts`; `test/servers/liveChannelHub.test.cjs`
keeps them in step. It is not an A-Frame runtime and is not injected through
`scene-assets`: `src/platform/liveReloadScripts.ts` prepends it to the XR and
DOM live reload scripts (`templates/xr/live/`) that ship as the scene's
`main.js`, and `LivePanelParser` bundles it first, ahead of `livepanel/`.

## Shared LivePanel components (`livepanel/`)

Files under `livepanel/` are bundled by `LivePanelParser` (alphabetical order,
after the live channel runtime) ahead of each LivePanel template's own script/stylesheet: `charts.js|css`,
`dataTable.js|css`, `dependencySummaryPanel.js`, `historicalPanel.js|css`, and
`panelShell.js|css` (theme toggle, the live client `createLivePanelLiveChannel` and its
status indicator, notifications, the DataTable registry and shared formatters).
