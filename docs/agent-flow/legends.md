# Agent Flow legends: above the city, building and floor, click to pin

Story Code-XR#419 (epic #319). Band lowered on 2026-12-02 after Adrián's test (cards too high), together with the UFO lane and the lower building cap. Proposed by Adrián on 2026-12-02 after testing the function floors (#413): the hover card stood 0.3 m over the roof of its building, in the middle of the skyline, and hid the buildings around it.

## Sky bands

`agentFlowRuntime/skyLayers.js` splits the air above the table (table-local Y):

| Band | Height | Used by |
|---|---|---|
| Skyline | `skylineY(v)`: highest roof of the session (final, current or growing height) + `v.skyExtra` | reference |
| UFO lane | `ufoAltitude(v)` = skyline + 0.12 | the worker's saucer (UFO thread, PRs #421/#422) |
| Clouds | `cloudAltitude(v)` = skyline + 0.21 | Code Forecast's weather over the city ([forecast-weather.md](forecast-weather.md), #633) |
| Legends | `legendAltitude(v)` = skyline + 0.3 | bottom edge of every legend card and of the current-step label |

The skyline counts every building at its tallest, so the bands do not jump while the playhead moves. A layer that lifts geometry above the roofs (the floor accordion, #412) sets `v.skyExtra` to push the bands up.

## Cards

Same chrome as every other Code-XR card (`CodeXRCommonRuntime.createTooltip`): dark panel, accent frame and bar, two-column metric grid. A legend is a wrap (scale 0.36) holding:

- **Building card**: file name, folder (prefixed "Pinned" when pinned), LOC, delta, reads, writes, searches, functions standing / total, turns, dependents, scope.
- **Floor card** (only when a floor is pointed), beside the building card on the viewer's right (side by side, bottoms level, never stacked): `name()`, "Floor n of N  Lstart-end", lines, origin (new in the session or existing), reads, writes, last action. Its accent is the colour of the last action (cyan read, orange write).

A leader line with a marker drops from the card's bottom edge to the pointed floor's middle, or to the roof. Both are read as they stand now: while the floor accordion has the building out, the line ends on the lifted floor (or the opened stack's top) and follows it while the stack opens and folds (#1137, [accordion.md](accordion.md)).

## Interaction

- Hover: unchanged (pointer poll every 90 ms over the instanced buildings and floors).
- Click on a building or floor (mouse cursor or XR controller ray, `click` on the buildings entity): pins that legend with the clicked floor.
- Hover elsewhere while pinned: a second, transient card; none over the pinned building itself.
- Click on the pinned building: unpins. Click on another building: the pin moves.
- The pin refreshes its values on every render (step, seek, toggle) and is dropped with the view (new session, mode change).
- Open in editor (#526): each pinned card (building and, with a floor pinned, function) carries an "Open in editor" button in a footer it reserves; the building opens the file, the function opens it at `lineStart` (a function the session removed opens the file without a line, a deleted file gets no button). Same contract as the drill-down inspector (#16): `CodeXRHostBridge.openInEditor({ path, line })` in the Code-XR IDE, else the room message `open-in-editor` to the analysis server, only from a page on this machine and never in an offline export. Paths are relative to the analysed root, which both hosts resolve and check. Hover cards have no button; only the button carries the raycaster class, and only while it shows. Unit test: `test/analysis/agentFlowOpenInEditor.test.cjs`.

## History, not the end state

The timeline is a time machine (Adrián, 2026-12-02): every number on a card is the value at the playhead. Reads, writes, searches, turns and the floor's reads/writes come from `stateAt`; lines of code too: `stateAt` carries `loc` per file (the pre-session size, then the write plan's share after each write, the same curve the height follows), and Delta is `loc - baseLoc` ("none" before the first write). A created file reads "not yet" before it is written. Dependents and a floor's line range are the analysed values (no history for those).

## Kept in sight (see-through)

A pinned or hovered legend's building joins the see-through focus (`legendFocusFiles` in `seeThrough.js`), ahead of the agent's buildings: whatever stands between the viewer and it fades to a ghost, and the building itself never fades. Adrián asked for it after testing see-through (2026-12-02). Moving the pointer away or unpinning restores the ghosts.

## Layout

`layoutLegends(v)` places, in order, the step label, the pinned legend and the hover legend, each over its own target at `legendAltitude`. One that would overlap an earlier item (horizontal distance under the two half widths) slides sideways, across the viewer's line of sight (right, left, then further), so the band stays one card high; it stacks upward only when no side slot is free. The leader then runs slanted from the card to its target. `followViewer` relayouts when the viewer walks round the table (about 10 degrees). Cards and label face the camera by yaw only. That layout gives each card its home; the shared label placer (`label-placement.md`, #611) then moves a card off it only when a building, UFO, planet or another label covers it from the viewer's eye.

## Tests

`test/runners/run-agent-flow-harness.cjs` drives the real mouse: hover a floor, check the bands and that the card is above the skyline, click to pin, hover a neighbour, seek, click again to unpin. Screenshots `*-legend-hover-floor`, `*-legend-pinned-and-hover`.
