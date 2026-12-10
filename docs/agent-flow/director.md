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

A small badge with a clapperboard icon at the bottom of the screen names the current shot, for example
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
  `Director off · you have the camera (C to resume)` for a moment.
- **Never in an immersive session.** Entering VR/AR (`enter-vr`, the scene's
  `vr-mode`/`ar-mode` states, or a presenting WebXR renderer) turns it off; it
  refuses to turn on while immersive.
- Switching away from Agent Flow turns it off.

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
  cur, goal, subject }`.
- `__testing`: `DIRECTOR`, `createDirectorPlanner`, `directorShotForStep`,
  `directorPose`, `directorEase`, `directorFlightMs`.

## Not done (follow-ups)

- A "highlights" reel at the end of a replay (the N most eventful moments).
- Collision avoidance: a flight may pass through a tall building.
- Shots on the specific floor being written (the close-up frames the roof).
