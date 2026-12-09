# Agent Flow: agents as UFOs

Story: Code-XR#420 (epic #319). Proposed by Adrián on 2-dec.

## Why

The worker used to hop from roof to roof. On a dense city it disappeared behind
taller buildings and every move was a jump. A UFO that cruises above the
skyline is always in sight, and its beam says which building it works on even
from far away.

## The sky layers

`agentFlowRuntime/skyLayers.js` (shared with the legends work) splits the air
above the city, in table-local Y:

| Layer | Height |
|---|---|
| Legends (step label, legend cards) | `legendAltitude(v)` = skyline + 0.45 m, bottom edge |
| UFOs and their name tags | `ufoAltitude(v)` = skyline + 0.12 m |
| City | `skylineY(v)` = highest roof of the session (final, current or growing-to height, plus `v.skyExtra`) |

The main UFO flies at `ufoAltitude`; subagents fly 3, 6 or 9 cm lower (three
layers), so saucers crossing each other never meet. Subagents take off from
and land in the hangar beside the control tower, where the main UFO docks while
it delegates ([hangar.md](hangar.md)). The name tag sits over
the dome and the thought bubble / permission sign beside it, all under the
legend layer.

### Heights (2-dec, Adrián: fly at the viewer's height)

The table top is 0.935 m up and A-Frame's camera stands at 1.6 m. Buildings
are capped at 0.55 m (`AGENT_FLOW_TABLE.maxHeight` in core and `CITY.maxHeight`
in the runtime, kept equal; a dataset built with taller buildings is scaled
down by `fitHeights` in `timelineModel.js`), so roofs end around 1.5 m and the
main UFO cruises about at eye height (~1.6 m). The harness checks the main
UFO is within 0.2 m of eye height and takes `20-ufo-eye-level.png`.

## Behaviour

- `spotForStep` returns the cruise point over the target plus `ground`: what
  the UFO beams down on (`file` and roof for a file step, the tower deck for a
  run, no beam for a multi-file search or a rejected permission).
- Flights glide at altitude (`hopControl` in `agentEffects.js` only rises a
  little in the middle) and the saucer banks towards the direction of travel.
- The beam (cone + roof halo + a light ring running down) fades in once the
  UFO stops and out when it leaves. It reads the roof every frame, so a write
  growing the building keeps it lit. On a read it takes the read colour and
  replaces the old scanning cone; the sweep band down the facade stays.
- Function floors, see-through neighbours and blast radius are untouched: the
  UFO only changes who points at the building.
- Reduced motion: no spin, no bobbing, no banking, a static beam.
- Low frame rate: the scene's render budget may report `static` (a slow
  laptop on battery, a 30-48 Hz panel). Agent Flow keeps flying then: only
  the system's reduced-motion setting stops the hops, because a UFO that
  jumps from file to file loses the story it tells. While buildings grow,
  turn rings, delta caps, legend leaders and the step label follow the roofs
  about 11 times a second (plus a last pass when they stop), not every frame.

## Skins: one outfit per action (Code-XR#423)

Hull, dome, rim ring, rim lamps and glow take the action's colour (Adrián,
2-dec); the agent keeps its own colour on the name tag's stripe, so several
agents still read apart. Each leg of the trail is drawn in the colour of
the action the UFO flew there to do (`actionColor`), live and after a seek.

| Action | Colour | Accessory |
|---|---|---|
| Read | cyan | round reading glasses |
| Search | violet | magnifying glass, sweeping |
| Edit | orange (green when it creates the file) | construction hard hat |
| Run | green (red when it fails) | rotating beacon |
| Think | light grey | thought orbs circling the dome |
| Waiting for permission | amber | hourglass turning over |
| Delegate | white | two antennas, blinking |
| Idle | the agent's colour | none |

`skinFor` / `setWorkerSkin` / `buildOutfit` / `tickSkin` in
`constructionSite.js`; accessories are built once per worker and kind and
hang off the saucer's body, so they bank with it. The colour blends in
320 ms, the accessory pops in. Contact sheet:
`/mnt/project-files/agent-flow/ufo/skins/ufo-skins.png` (harness shots
`19-skin-*.png`).

## Code

- `templates/components/codexr/agent-flow/agentFlowRuntime/constructionSite.js`:
  saucer model (`createWorker`), sky spots (`cruiseAltitude`, `spotForStep`,
  `startSpot`), flight and beam (`tickWorkers`, `tickBeam`).
- `agentFlowRuntime/skyLayers.js`: the layer contract.
- Shared runtime: the VS Code extension and the Code-XR IDE load the same
  assembled `agentFlowRuntime.js`, no host code changed.

## Checks

`test/runners/run-agent-flow-harness.cjs` asserts three UFOs above the
skyline and below the legend layer mid-session, and the beam of a UFO over a
building; screenshots `17-ufo-beam.png` and `18-ufo-sky-layers.png`.

## Sharing a spot (#609)

UFOs whose spots fall within a saucer's gap (`CROWD_GAP`, 0.22 m: a main
saucer is 0.17 m wide, so the rims never touch) of each
other on the table form a group (`crowdGroups`, chained). A group lines up
in a row across the line of sight from the viewer to it (`spreadGroup`,
`viewerRight(v, from)`), one gap apart, at the altitude of its highest UFO
(`laneActor` keeps that lane when a building opens underneath). Each keeps
its beam target. The name tags alternate above and below the saucers
(rank 0 above, 1 below, 2 above...) and the tags of one row sit side by
side in rank order round the crowd's centre (`crowdTagLayout`), so no two
texts cover each other. Stacking them upward, the first version, climbed
into the legend band and covered the file card. Before this, a sub-agent only flew a 3 cm
layer lower and 1.5-3 cm aside, less than a saucer's width: they stacked.

