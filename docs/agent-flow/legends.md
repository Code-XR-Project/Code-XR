# Agent Flow legends: above the city, building and floor, click to pin

Story Code-XR#419 (epic #319). Proposed by Adrián on 2026-12-02 after testing the function floors (#413): the hover card stood 0.3 m over the roof of its building, in the middle of the skyline, and hid the buildings around it.

## Sky bands

`agentFlowRuntime/skyLayers.js` splits the air above the table (table-local Y):

| Band | Height | Used by |
|---|---|---|
| Skyline | `skylineY(v)`: highest roof of the session (final, current or growing height) + `v.skyExtra` | reference |
| UFO lane | `ufoAltitude(v)` = skyline + 0.18 | the worker's saucer (UFO thread, PRs #421/#422) |
| Legends | `legendAltitude(v)` = skyline + 0.45 | bottom edge of every legend card and of the current-step label |

The skyline counts every building at its tallest, so the bands do not jump while the playhead moves. A layer that lifts geometry above the roofs (the floor accordion, #412) sets `v.skyExtra` to push the bands up.

## Cards

Same chrome as every other Code-XR card (`CodeXRCommonRuntime.createTooltip`): dark panel, accent frame and bar, two-column metric grid. A legend is a wrap (scale 0.42) holding:

- **Building card**: file name, folder (prefixed "Pinned" when pinned), LOC, delta, reads, writes, searches, functions standing / total, turns, dependents, scope.
- **Floor card** (only when a floor is pointed), stacked on top: `name()`, "Floor n of N  Lstart-end", lines, origin (new in the session or existing), reads, writes, last action. Its accent is the colour of the last action (cyan read, orange write).

A leader line with a marker drops from the card's bottom edge to the pointed floor's middle, or to the roof.

## Interaction

- Hover: unchanged (pointer poll every 90 ms over the instanced buildings and floors).
- Click on a building or floor (mouse cursor or XR controller ray, `click` on the buildings entity): pins that legend with the clicked floor.
- Hover elsewhere while pinned: a second, transient card; none over the pinned building itself.
- Click on the pinned building: unpins. Click on another building: the pin moves.
- The pin refreshes its values on every render (step, seek, toggle) and is dropped with the view (new session, mode change).

## Layout

`layoutLegends(v)` places, in order, the step label, the pinned legend and the hover legend, each over its own target at `legendAltitude`, and lifts an item above an earlier one it would overlap (horizontal distance under the two half widths). Cards and label face the camera by yaw only.

## Tests

`test/runners/run-agent-flow-harness.cjs` drives the real mouse: hover a floor, check the bands and that the card is above the skyline, click to pin, hover a neighbour, seek, click again to unpin. Screenshots `16-legend-hover-floor`, `17-legend-pinned-and-hover`.
