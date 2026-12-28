# Agent Flow legends: on the roof, building and floor, click to pin

Story Code-XR#419 (epic #319). Band lowered on 2026-12-02 after Adrián's test (cards too high), together with the UFO lane and the lower building cap. Proposed by Adrián on 2026-12-02 after testing the function floors (#413): the hover card stood 0.3 m over the roof of its building, in the middle of the skyline, and hid the buildings around it.

## Sky bands

`agentFlowRuntime/skyLayers.js` splits the air above the table (table-local Y):

| Band | Height | Used by |
|---|---|---|
| Skyline | `skylineY(v)`: highest roof of the session (final, current or growing height) + `v.skyExtra` | reference |
| UFO lane | `ufoAltitude(v)` = skyline + 0.12 | the worker's saucer (UFO thread, PRs #421/#422) |
| Clouds | `cloudAltitude(v)` = skyline + 0.21 | Code Forecast's weather over the city ([forecast-weather.md](forecast-weather.md), #633) |
| Legends | `legendAltitude(v)` = skyline + 0.3 | bottom edge of the current-step label and of the risky-edit card (building cards stand on their roof since #1140) |

The skyline counts every building at its tallest, so the bands do not jump while the playhead moves. A layer that lifts geometry above the roofs (the floor accordion, #412) sets `v.skyExtra` to push the bands up.

## Cards

Same chrome as every other Code-XR card (`CodeXRCommonRuntime.createTooltip`): dark panel, accent frame and bar, two-column metric grid. A legend is a wrap (scale 0.36) holding:

- **Building card**: file name, folder (prefixed "Pinned" when pinned), LOC, delta, reads, writes, searches, functions standing / total, turns, dependents, scope.
- **Floor card** (only when a floor is pointed), beside the building card on the viewer's right (side by side, bottoms level, never stacked): `name()`, "Floor n of N  Lstart-end", lines, origin (new in the session or existing), reads, writes, last action. Its accent is the colour of the last action (cyan read, orange write).

A leader line with a marker drops from the card's bottom edge to the pointed floor's middle, or to the roof. Both are read as they stand now: while the floor accordion has the building out, the line ends on the lifted floor (or the opened stack's top) and follows it while the stack opens and folds (#1137, [accordion.md](accordion.md)).

The ground has a card too, the one of its folder: [districts.md](districts.md).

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

**Since #1140 (Adrián's test, 2026-12-21) a building's card stands on its own roof, not in the band.** In the band over the whole skyline it was far from a short building, and the pointer moving up to it (mouse, gaze or controller ray) passed through it onto the buildings behind: the card swapped to one further back, or closed, as he reached for it, so he could never read it. It now follows the shared object-legend rules (`CodeXRCommonRuntime.OBJECT_LEGEND`, [label-placement.md](label-placement.md)): home just over the roof as it stands (the opened accordion's top), the placer's near ring only, and the pointer on a card holds it (`pointerOnLegend`): the hover poll keeps the card while an enabled ray crosses it before any building, and a click on a card's face pins nothing behind it. A building in front of the card still takes the pointer. The card is **anchored**: nothing in its home depends on where the viewer stands (it no longer slides across the line of sight to clear other cards, which made the card of a marked building, e.g. one Claude points at (#1141), jump as the camera moved); two cards that meet are parted by the shared placer. The step label and the risky-edit card keep the band. Harness `--legend-approach`: the pointer reaching for the card keeps it, the pinned card stays put to the centimetre while the camera glides from 6 m to 1.2 m and while it walks 140 degrees round the building (before the fix it jumped 0.87 m in one frame there), and it grows on screen at 6, 4, 2.5 and 1.5 m (`legend-approach-*`). The see-through focus ghosts whatever stands between the viewer and the legend's building.

**Drawn over the city (Adrián's second test, 2026-12-21).** On its roof the card still had the taller neighbours between the viewer and it cut through its lower half and its "Open in editor" button: see-through only clears the sight line to the building, a card is several buildings wide, and the toggle can be off. The building and function cards (pinned and hover) are now drawn over the scene like a HUD (`drawOverScene`, [label-placement.md](label-placement.md)): after the city, no depth test, the hover card over the pinned one, applied again every frame by `faceLegends`. The placer no longer moves them for buildings (`overScene`), only off another label, so they stay anchored. The pointer follows what is on top: a ray on a card holds it even with a building in front, and a click the cursor hands to that building goes to the card's button under the ray (`clickOnLegend`), or to nothing on the card's face. The step label and the risky-edit card keep the band and the depth test. Harness `--legend-approach`, second part: a short building pinned with a taller neighbour between the eye and the card (see-through off, the worst case; the neighbour stands in front of 11 of 16 samples on the card): every sample shows (rendered with and without the card), every card mesh has no depth test and draws after the city, the card moves 0.000 m while the eye sidesteps, and a real mouse click on the button opens the file without hovering or pinning the neighbour (`neighbours-*`).

`layoutLegends(v)` places, in order, the step label (at `legendAltitude`), the pinned legend and the hover legend (each over its own roof). One that would overlap an earlier item (horizontal distance under the two half widths) slides sideways, across the viewer's line of sight (right, left, then further), so the band stays one card high; it stacks upward only when no side slot is free. The leader then runs slanted from the card to its target. `followViewer` relayouts when the viewer walks round the table (about 10 degrees). Cards and label face the camera by yaw only. That layout gives each card its home; the shared label placer (`label-placement.md`, #611) then moves a card off it only when a building, UFO, planet or another label covers it from the viewer's eye.

## Tests

`test/runners/run-agent-flow-harness.cjs` drives the real mouse: hover a floor, check the bands and that the card stands on its building's roof, move the pointer up onto the card and check it stays (`16b-legend-pointer-on-card`, #1140), click to pin, hover a neighbour, seek, click again to unpin. `--legend-approach` adds the walk up to a pinned card and the card behind a taller neighbour (`legend-approach-*`, `neighbours-*`). Screenshots `*-legend-hover-floor`, `*-legend-pinned-and-hover`.
