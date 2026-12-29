# Agent Flow: the Director camera

Story: Code-XR#620 (epic #617, Night 10-Dec).

## What it does

On a desktop screen, the Director flies the camera on its own to wherever the
action is while a session replays or runs live, so the session can be watched
(and recorded) like a film:

| Shot | When | Framing |
|---|---|---|
| Establishing | Turned on, and after 7 s with no new step | The whole city from the viewer's side, drifting slowly from side to side |
| Follow | A read, a search, a permission wait, any other step | Behind and above the UFO that is working, splayed outwards so the city stays in view |
| Close-up | A write (create, edit) | The building being written, at roof height |
| Demolition | A step that deletes a file | The building coming down, a little wider |
| MCP | A call to an MCP server with a planet | Low in front of the city, tilted up at the planet |
| Hangar | A delegate, a sub-agent's first step (take-off) | The hangar mouth / the sub-agent's launch pad |
| Test tower | A command run | The control tower and its deck; a failed run is urgent |

A small badge with a clapperboard icon at the top centre of the screen names the current shot, for example
`Director · Following main agent → reading parser.ts` or
`Director · MCP → main agent calls github · create_pull_request`.

## Turning it on and off

- Off by default, never persisted.
- The `Director (C)` button in the Agent flow controller (next to Refresh), or
  the `C` key anywhere on the page (ignored while typing in a field, with a
  modifier, or when Agent Flow is not the active mode).
- **Any camera input of the viewer's own hands the camera back at once**: the
  mouse wheel on the scene, a drag on the scene (more than 4 px; a plain click
  on a button does not count), a touch move, a movement key (WASD, QE, arrows,
  PageUp/PageDown), or anything else that moved the rig or turned the
  look-controls since the director's last write (movement-controls, a gamepad,
  another runtime teleporting the rig). The badge then says
  `Director off · you have the camera (C to resume, Q / E to go down / up)`
  for a moment, and the camera stays where the viewer took it.
- **Turned off on purpose, it takes you home (#679).** When the Director is
  turned on it remembers the camera's world pose
  (`CodeXRCommonRuntime.readCameraPose`); turned off with `C`, its button, the
  bar's `Exit Director (C)`, a command or by closing the session, the camera
  flies back there with the shared fly-to (`flyCameraToPose`, a low arc; a cut
  under reduced motion). The desktop rig walks on its own plane
  (`movement-controls="fly: false"`), so before this a shot high above the city
  left the viewer stranded up there.
- **Vertical flight on the desktop (#679).** In every XR analysis scene,
  `E` / `PageUp` raise the camera and `Q` / `PageDown` lower it while held
  (2.5 m/s, never below 0.4 m nor above 40 m); job 5 of
  `codexr-immersive-rig`. Ignored while typing, with a modifier and inside an
  immersive session (the sticks fly there).
- **Never in an immersive session.** Entering VR/AR (`enter-vr`, the scene's
  `vr-mode`/`ar-mode` states, or a presenting WebXR renderer) turns it off; it
  refuses to turn on while immersive. Turned off that way, the rig goes back
  at once to where it stood when the Director took it (#767): the last shot
  can hang over or sit inside the table, and `codexr-immersive-rig` keeps the
  pose a session starts from as the one to restore on exit
  (`CodeXRCommonRuntime.restoreRigPose` + the rig's `adoptEntryPose`). The
  Briefing tour does the same when a session ends it.
- Switching away from Agent Flow turns it off.

## On-screen controls (#681)

While the Director runs, a compact bar under the badge (top centre) offers
the controller's controls: Prev turn, Back, Play/Pause, Next, Next turn, Real
time, the speed presets, the view toggles (Trail, Wake, Heat, Blast radius, Turn
rings, See-through, Forecast) and `Exit Director (C)`. Each button calls
exactly what the in-scene panel's button calls and reflects its state
(`aria-pressed`). The bar is DOM outside the scene element, so pressing it is
never camera input: the Director keeps the camera. It is hidden when the
Director is off (`directorControls.js`).

## A clear shot (#680)

Five times a second the Director gives the shared panel ducker
(`CodeXRCommonRuntime.createPanelDucker`) the camera's eye, the shot's subject
and the view direction. Every floating panel (the controller panel and its
toggle, the virtual screens' wall controls, the drill-down bar, or anything
marked `data-codexr-ui-panel`) whose world box the eye-to-subject segment or
the centre line crosses before the subject, or that holds the eye, is ducked:
hidden and moved to a layer that neither the camera nor any raycaster sees
(A-Frame's raycaster ignores `visible`, so a hidden panel would still take
clicks). A ducked panel stays out until the Director is turned off, so a
follow shot never makes it blink; then every panel comes back as its own
runtime last left it.

## How it decides (directorPlanner.js, pure)

`directorShotForStep(timeline, index, files, mcpServers)` maps the step at the
playhead to a shot `{ key, kind, subject, priority, label }`. Shots with the
same `key` look at the same thing (`worker:<actor>`, `building:<file>`,
`planet:<server>`, `hangar`, `tower`, `city`): moving between them only
changes the caption, never cuts.

`createDirectorPlanner()` decides when to cut (times in `DIRECTOR`):

- **Minimum hold**: a shot stays at least `holdMs` (2.6 s; the opening wide
  shot `establishMs`, 3.2 s).
- **Hysteresis**: a new subject must stay wanted `confirmMs` (350 ms) before it
  cuts; going back to the subject on screen drops whatever was waiting
  (A, B, A stays on A). A waiting shot is only replaced by a less important
  one once it is `staleMs` (1.6 s) old.
- **Interrupts**: an urgent shot (priority 3: an MCP call, a demolition, a
  failed run) cuts in after `interruptMs` (1.1 s) instead of the full hold.
- **Idle**: no new step for `idleMs` (7 s) brings back the wide shot.

`directorPose(kind, x, y, z, drift, out)` writes the camera spot and aim for a
shot in table-local metres into a reused object.

All of it is unit-tested in `test/analysis/agentFlowDirector.test.cjs`,
including a fast replay that never cuts faster than the interrupt hold.

## How it moves (directorCamera.js)

- Each frame (from `tickView`, before the camera-facing passes so labels turn
  to the new camera) it resolves the subject in the scene (a UFO's group, a
  building's roof from the city state, a planet's spot, the hangar, the
  tower), computes the goal pose and eases the camera there:
  - on a cut, a flight from where the camera is to the **live** goal (a UFO
    that moves on is still met) with ease-in-out and a gentle upward arc,
    0.9-2.4 s depending on the distance;
  - between cuts, a soft exponential follow (time constant 420 ms).
- The pose is written onto the rig (position) and, when the camera has
  enabled look-controls, onto look-controls' pitch/yaw objects, so the
  viewer's next drag continues from the director's view with no jump. Without
  look-controls (the harness) the rig itself is turned.
- No allocations per frame: poses are plain reused objects, two reused
  `THREE.Vector3`s do the table-to-world conversions.
- Since #635 the mover itself (reading the camera, the flight, the follow,
  the look-controls write, telling its own writes from the viewer's) is the
  shared `CodeXRCommonRuntime.createCameraMover`, also used by every "fly
  to" ([docs/xr/fly-to.md](../xr/fly-to.md)). The Director passes it its own
  `directorEase`, `directorFlightMs` and 420 ms follow, so its behaviour is
  unchanged; `directorCamera.js` keeps the subjects, the badge and the
  on/off rules.
- **Reduced motion** (`prefers-reduced-motion` through the render budget):
  every cut is a jump to the new shot, and the camera stays still between
  cuts. No drift.

## Hosts

The code lives in the shared runtime (`templates/components/codexr/agent-flow/
agentFlowRuntime/`), so the VS Code extension's scenes and the Code-XR IDE's
scene pane get it alike. In a collaborative room the director moves only the
local camera; the local "self view" sync (#352) mirrors it to the person's
other local views, like any other camera move.

## API

- `CodeXRAgentFlowRuntime.setDirector(enabled)`, `toggleDirector()`.
- `getState().director`: `{ enabled, reason, shot, cuts, flying, moves, badge,
  homing, hud: { controls, ducked, duckedIds }, cur, goal, subject }`
  (`homing`: how the last turn-off went home, `flying`, `cut` or `kept`).
- `__testing`: `DIRECTOR`, `createDirectorPlanner`, `directorShotForStep`,
  `directorPose`, `directorEase`, `directorFlightMs`.

## Not done (follow-ups)

- A "highlights" reel at the end of a replay (the N most eventful moments).
- Collision avoidance: a flight may pass through a tall building.
- Shots on the specific floor being written (the close-up frames the roof).
