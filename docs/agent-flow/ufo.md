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
| UFOs and their name tags | `ufoAltitude(v)` = skyline + 0.18 m |
| City | `skylineY(v)` = highest roof of the session (final, current or growing-to height, plus `v.skyExtra`) |

The main UFO flies at `ufoAltitude`; subagents fly 3, 6 or 9 cm lower (three
layers), so saucers crossing each other never meet. The name tag sits over
the dome and the thought bubble / permission sign beside it, all under the
legend layer.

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
