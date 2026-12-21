# Fly to: the shared desktop camera flight

Story #635 (epic #617). On a desktop screen, every "take me there" in Code-XR flies the camera smoothly to what was asked for, instead of leaving the viewer to search for a highlight:

| Entry point | Where | What it frames |
|---|---|---|
| Voice "focus on / fly to / take me to `<name>`" (EN/ES) | classic analysis, dependency graph, Code forecast, project evolution | the file's element, node, building or building of the current frame |
| A row of the architecture-smells list (#624) | dependency graph | every module of the smell as drawn (a cycle's whole loop, both ends of an unstable dependency, the hub) |
| A row of the forecast top 10 (#618) | Code forecast | that building, from higher up and farther back so its street stays in the picture |
| A row of the evolution anomaly list (#622) | project evolution | the responsible buildings together (the centre of their boxes), once the anomaly's frame is on the table |

The Agent Flow Director camera (#620) moves with the same mover, so there is one implementation of the flight in the codebase.

In the **Code-XR IDE** every reveal from the IDE flies too: "Reveal Active File in XR Scene" (command palette, editor and Explorer menus), the risk lens's "Show in XR" and the Project Briefing's "Show in XR" (see "The IDE" below).

## Rules

- **Desktop only.** In an immersive session (VR or AR) the headset owns the head pose: the flight declines (`{ flown: false, reason: 'immersive' }`) and every entry point keeps its old behaviour, the mark (reveal cone and ring, pinned card, white building, anomaly beacons). Entering VR mid-flight ends it.
- **Any input of the viewer's own hands the camera back at once**: a movement key (WASD, QE, arrows, PageUp/PageDown), the wheel, a drag of more than 4 px, a touch move, or anything else that moved the rig or the look-controls since the flight's last write. The camera stays where it was when the viewer took over.
- **Seamless hand-back.** The orientation is written into look-controls' pitch and yaw objects, so the next drag continues from the new view without a jump. A rig tilted by hand (`rotation="-16 8 0"`) is levelled to its yaw; look-controls carry the pitch.
- **Reduced motion cuts.** Under `prefers-reduced-motion` (or the forecast's own motion switch) the camera jumps to the final pose in one frame.
- **Local only.** A flight moves this viewer's camera; nothing is shared with the room. Only a click or a command of this viewer flies, never a shared-state update from another peer.

## The flight

From the camera's current pose to the goal in an eased cubic in-out, 900 to 2400 ms depending on the distance (700 ms + 450 ms per metre), with an arc that lifts the camera by `min(0.8, 0.18 x distance)` metres at mid-flight (0.6 for the Director). The look point is interpolated with the position, so the camera turns while it travels. Nothing allocates per frame.

## Framing maths (`frameBoundsPose`, pure)

Given world bounds `{ minX..maxZ }` and the viewer's eye:

- aim at the box's centre;
- keep the viewer's horizontal heading towards it (come in from the side the viewer is already on, never swing round the target); a viewer straight above it comes in from +z;
- stand `elevation` radians above the horizon (default 0.6, forecast 0.85);
- at the distance where the box's bounding sphere, times `margin` (default 2, forecast 3.2), fills the narrower of the vertical and horizontal fields of view: `distance = radius x margin / sin(half fov)`, clamped to `[minDistance, maxDistance]` (1.2 to 14 m; forecast 2.4 minimum);
- never lower than `minY` (0.3 m, or 15 cm above the box's floor).

## Where it lives

`apps/vscode-extension/templates/components/common/codexrCommonRuntime.js`, section "Camera flight": every A-Frame analysis scene already loads this runtime early (load order step 2 in `templates/components/COMPONENTS.md`), so the feature needs no new scene asset, no parser change and no HTML change, and the IDE gets it with the runtime. `window.CodeXRCommonRuntime` exposes:

| Function | Purpose |
|---|---|
| `frameBoundsPose(bounds, eye, options, out)` | the framing maths above (pure, writes into `out`) |
| `cameraFlightEase(t)`, `cameraFlightMs(distance)` | the default pacing |
| `cameraRig(scene)` | `{ head, body, look }`: the camera entity, the entity that moves (its rig) and its look-controls |
| `isImmersiveScene(scene)` | VR / AR session or a presenting XR renderer |
| `createCameraMover({ ease, flightMs, followMs })` | the mover: `read(rig, space)`, `start(reduced, { ms, arcMax })`, `advance(dt)`, `apply(rig, space)`, `movedByViewer(rig)`, `invalidate()`; poses in the space of an optional Object3D (the Director flies in Agent Flow table-local metres) |
| `flyCameraTo(bounds, options)` | the one-shot flight: `{ flown, reason }` with `reason` one of `flying`, `cut`, `immersive`, `no-camera`, `no-target`; options are the framing options plus `reduced`, `ms`, `arcMax`, `label`, `onEnd(reason)` |
| `flyCameraToObjects(objects, options)` | the same, on the world bounds of several entities / Object3Ds |
| `cancelCameraFlight()` | ends a flight (voice "reset view" calls it) |
| `getCameraFlightState()` | `{ active, reason (landed / manual / immersive / replaced / cancelled / cut), label, flights, handBacks, moves, t, target, goal, cur }` |

Entry points:

- `CodeXRSceneReveal.focus(path)` (analysis-table runtime, `sceneReveal.js`): the "Reveal in XR scene" marker plus the flight, framing the element together with the cone over it; `{ shown, flight }`. The editor's own "Reveal in XR scene" (`reveal-in-scene`) only marks, unless the host asks for a flight (`fly: true`, the IDE).
- `CodeXRSceneReveal.flyTo(path)`: the voice routing for a reveal with `fly: true` (focus in the classic analysis and the dependency graph, `flyToFile` in the forecast, `flyToFiles` in the evolution movie); `CodeXRSceneReveal.lastReveal()` is the last reveal the room asked for, `{ path, mode, fly, shown, flown }`.
- `architectureSmells.js` `flyToSmell` (dependency-graph runtime), after the row's reveal.
- `CodeXRForecastRuntime.flyToFile(path)` / `listFiles()` and the top-10 row click (`controllerPanel.js` `focusRow`; unpinning a row does not fly). A click on a building does not fly: the building is already under the pointer.
- `CodeXRProjectEvolutionRuntime.focusAnomaly(anomalyOrRank)` (the row click), `flyToFiles(paths, label)`, `listFiles()`; `getAnomalyState().lastFlight`.
- Voice `runFocus` (`executor.js`) routes by mode to the three above; the toast says "Flying to <path>" when the camera flies, "Focused on <path>" when it only marks (a headset).
- `CodeXRAgentFlowRuntime.pointAt({ path, functionName, by, fly })` (`pointer.js`, #1141, [pointing.md](../agent-flow/pointing.md)): the reveal in Agent Flow, and where the chat's agent points.
- Agent Flow `directorCamera.js`: `directorMover()` creates the shared mover with the Director's own ease, flight length and 420 ms follow; its planner and shots are unchanged.

## The IDE (#635 port)

The Code-XR IDE's scene pane is a desktop view, so the IDE asks every reveal to fly:

- `RevealInSceneOptions.fly` (`core/server/analysis/sceneReveal.ts`): the server adds `fly: true` to the `reveal-in-scene` payload; `revealOptionsOf` passes it through. The IDE's IPC handler (`apps/ide/src/main/ipc.ts`, `analysisRevealInScene`) always sets it; VS Code's reveal does not, and keeps marking only.
- In the scene, `fly: true` without a mode routes like voice "fly to"; with `mode: 'forecast'` (risk lens, briefing) `CodeXRForecastRuntime.reveal(path, { fly })` flies at once when the city is on show, or switches to the forecast and flies **once the city has settled**: a new city is still being mounted on the table, so the flight waits until the building's world bounds hold still for five frames (at most ~4 s).
- **Several local views, one camera (#352).** The IDE's pane and a localhost browser tab share one camera (`self-view`). Both receive the reveal and both fly; when one view's camera is handed to the other, the collaboration runtime dispatches `codexr-self-view-applied` on the window and that view's flight ends as **`followed`** (not a hand-back), then follows the leader to its pose. The event keeps the collaboration runtime free of `common/` names (it also loads in the DOM scene). A follower ends on the leader's framing, which can differ from its own (another aspect ratio; in the force-3d dependency graph each view lays out its own nodes).

## Tests

- `apps/vscode-extension/test/analysis/cameraFlight.test.cjs`: the framing maths (centre, heading, field-of-view fit, clamps, no allocation), the pacing, the mover (eased arc lands exactly, capped lift, soft follow, reduced-motion cut, look-controls write, own writes vs the viewer's), and `flyCameraTo` (lands on the framing pose; W, a moved rig, the wheel and entering VR hand back; nothing moves after a hand-back; declines in a headset; reduced motion cuts; invalid bounds decline).
- `test/analysis/voiceRuntime.test.cjs`: the focus routing per mode and the "Flying to" messages.
- Harnesses (Playwright), with the shared checks in `test/helpers/cameraFlightHarness.cjs` (the flight landed, the camera's real world pose is on the goal within 2 cm and looks at the target, W mid-flight hands back and nothing moves afterwards):
  - `node test/runners/run-voice-harness.cjs`: "focus on server" in the dependency graph flies and frames; "fly to analysis" + W hands back.
  - `node test/runners/run-xr-mode-cycle-harness.cjs`: the smells-list row of the `log.ts` hub frames `log.ts`; `CodeXRSceneReveal.focus` + W hands back.
  - `node test/runners/run-forecast-harness.cjs`: a top-10 row frames its building (target = the building's box centre); W hands back; unpinning does not fly; `flyToFile`; reduced motion cuts.
  - `node test/runners/run-project-evolution-harness.cjs`: the anomaly row jumps to the frame and frames the centroid of the responsible buildings; W hands back.
  - `node test/runners/run-agent-flow-harness.cjs --director`: the Director on the shared mover, unchanged.
  - `node test/runners/run-forecast-harness.cjs --tour`: the Briefing tour (#646, [briefing/tour.md](../briefing/tour.md)), one `flyCameraTo` per stop framing the stop and its card; W mid-flight and any input during a stop end the tour.
- `test/analysis/sceneReveal.test.cjs` (`fly: true` routing per mode, a plain reveal never flies), `test/analysis/forecastRuntime.test.cjs` (fly on open), `test/servers/sceneReveal.test.cjs` (`revealOptionsOf`), `test/analysis/collaborationRuntime.test.cjs` and `cameraFlight.test.cjs` (`followed`).
- Acceptance in the real IDE: `ide-fly-to` (`node acceptance/run.mjs --scenario ide-fly-to`), and row 3.10 of `docs/ide/tauri-test-guide.md`.

## Known limits / follow-ups

- The framing does not test for occlusion: a tall neighbour between the camera and a small building can hide part of it (the forecast framing comes from higher up for that reason).
- The anomaly flight frames the boxes as drawn when the frame is applied; a chart still animating its heights can end slightly off the final centre.
- In a headset nothing moves (by design); a teleport-style "go there" for VR is a separate story.
- The classic analysis's flight goes through `CodeXRSceneReveal`, whose chart lookup needs Babia's `babiaRawData` / `babia-name`; the mode-cycle harness's fake charts carry neither, so that path is covered by the dependency-graph run of the same function, not by a classic-chart harness run.
- `directorPlanner.js` still owns its own `directorEase` / `directorFlightMs` (passed into the mover); they equal the shared defaults and can delegate once the parallel Agent Flow work lands.
