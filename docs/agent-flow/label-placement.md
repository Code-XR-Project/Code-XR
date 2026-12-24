# Readable labels: the shared label placer (#611)

Adrián (2026-12-09): a name tag under a UFO could graze a building, and every label had its own hand-made rule to avoid others. He asked for one general system that any legend, tooltip, name tag or card can use: detect whether the text is covered, from the viewer's point of view, by another label or by the scene, and if so move it by itself to a nearby spot where it reads fully, without covering another label.

## Where it lives

`CodeXRCommonRuntime.createLabelPlacer(options)` in `apps/vscode-extension/templates/components/common/codexrCommonRuntime/` (`labelSolver.js`, `labelPlacer.js`). The common runtime is loaded by every XR scene in both hosts (VS Code extension and Code-XR IDE), so any analysis can use it with no host code. The pure geometry (`solveLabelPlacements`) takes plain `{x, y, z}` and is unit tested without three.js (`test/analysis/labelPlacement.test.cjs`).

## Contract

```js
const placer = CodeXRCommonRuntime.createLabelPlacer({
  camera: () => sceneEl.camera,        // default: the a-scene camera
  occluders: () => [root.object3D],    // what can cover a label (labels themselves are skipped)
  intervalMs: 150, maxRays: 320, easeMs: 180,
  budgetMs: 2,                         // per frame; a check resumes on the next tick (#675)
});
placer.add('my-label', { el, width, height, pivot: { x: 0.5, y: 0 }, priority: 10,
  allowBelow: false, candidates: null /* or 'near' or [[dx, dy], ...] */, facing: 'viewer' /* or 'fixed' */,
  onPlace: (at) => redrawLeader(at) });
placer.setHome('my-label', { x, y, z });   // every time your layout moves it, instead of setting position
placer.tick(timeMs, dtMs);                 // every frame
placer.remove('my-label'); placer.dispose();
placer.settle();                           // harnesses: run a whole check now, in one go
```

Sizes and home are in the label's parent coordinates. `pivot` says where the entity's origin sits in its rectangle (0.5/0.5 centre, 0.5/0 bottom middle). `facing: 'fixed'` is for a plane that does not turn to the viewer (the Code forecast's file card and truck-factor banner): the placer measures it, and steps it sideways, along its own right axis, read from its world matrix.

## How it decides

Every `intervalMs` (or at once when a label is added or jumps more than 5 cm), in priority order (lower first):

1. The label is seen as a rectangle facing the viewer by yaw (or on its own axis when `facing: 'fixed'`), projected (depth-divided) onto the viewer's frame. A rectangle that crosses the viewer's near plane (a card beside the camera after a close fly-to) is clipped there and keeps the bounds of its part in front; one wholly behind the viewer is left alone.
2. Its spot is **taken** when that rectangle overlaps the rectangle of a label already placed (with a small angular margin), whatever their depths: two cards that line up from the eye cover each other. Only the part inside the camera's viewport counts (the adapter passes it from the camera's fov and aspect): two labels that meet off screen do not move. When the bounds meet, the projected shapes themselves are intersected (one grown by the margin): a plane seen at an angle is a slanted quadrilateral far smaller than its bounds, and bounds alone made cards step aside, or out of sight, from banners they never touched.
3. Its spot is **covered** when a ray from the eye to one of 7 sample points (centre, inset corners, side middles) hits scene geometry first. Ignored: hidden objects, lines, points, sprites, `colorWrite: false` pick shells, materials under 0.35 opacity (see-through ghosts) and additive glows, beams and halos (light, not matter), plus anything flagged `userData.codexrLabelIgnore`.
4. Home clear: home. Else the spot it already holds, if clear (no jitter). Else the first clear candidate, nearest first: up, sideways, further up, a wider ring for big covers; below only with `allowBelow`. With the default candidates, when no spot of that ring is clear the ring is walked again at 2 and 3.2 times its steps (`LABEL_WIDER_STEPS`): close up a label fills much of the view and one or two of its own sizes do not take it clear (#651). `candidates: 'near'` and custom lists are never widened, so a name tag stays next to what it names. With the viewport known, a spot only counts if it shows at least half the viewport area home showed (`minViewShare`): a label is never pushed out of sight to clear a clash. Nothing clear (or the ray budget ran out): it stays where it is, or goes home when the spot it held has left the view; its status then says `clear: false` / `overlaps > 0`, which a scene can act on (the forecast hides the banner's text behind its card).
5. The move is eased (about 180 ms); `onPlace` lets the caller redraw what hangs off it (leaders).

Cost: the centre ray goes first and the first covered sample settles a spot, so a blocked candidate costs one or two rays, an overlapped one none. A check is capped at `maxRays`; the hot path between checks is three additions per label.

### Time slicing (#675)

A full check of the Agent Flow city cost 8-11 ms in one frame on a desktop CPU, more than half a Quest frame at 72 fps. The check is therefore cut into small units (`createLabelSolve`): one unit is a label's home (and the spot it holds), or one candidate spot, a handful of rays at most. The placer runs units until `budgetMs` (2 ms) of the frame is spent and resumes on the next tick where it stopped.

- **Same result.** A pass reads the camera, the viewport and every label's home and size once, when it starts, and the units run in exactly the order of a one-go check; the result is applied whole when the pass ends. With the same inputs the placement is identical, however the work is sliced (unit tested on randomised crowded scenes). The occluder list is gathered once per pass; mesh bounding spheres are refreshed once per slice, so a mesh that moved between two slices is culled where it is now.
- **Labels coming or going** (`add`, `remove`) drop the pass in flight; the next tick starts a fresh one. After `maxRestarts` (3) drops in a row the pass runs to its end anyway, so a label that flickers every frame cannot starve the check.
- **A home that jumps, a new size or `refresh()`** do not drop the pass: they start the next one as soon as it ends.
- **Latency:** a check now lands a few frames after it starts (about five at 72 fps for the Agent Flow city). Passes still start every `intervalMs`, or at once after a change.
- `budgetMs: Infinity` restores the one-go check. `placer.settle()` runs a whole check now (the forecast harness's `settleOverlays` uses it). `placer.stats()` gives `{ passes, restarts, lastSlices, running }`.

Measurements: `docs/perf/label-placer-slicing.md`.

## Object legends (#1140)

The card a picked object shows on hover or click (an Agent Flow building or station, a building or district of the classic city's drill-down inspector) follows one set of rules, so it behaves like the other labels in every analysis:

- `objectLegendHome(top, { gap, lift })`: home just over the object's own top (`OBJECT_LEGEND.gap`, 5 cm; `lift` adds half the height of a centred card), never over the whole skyline or chart.
- `candidates: OBJECT_LEGEND.candidates` (`'near'`): covered, the card steps aside by about its size and is never widened (#651's wider ring is for labels that may travel); a viewer walking up to the object walks up to its card.
- `placer.labelOnRay(origin, direction, ids)` → `{ id, distance }` or null: whether a pointer ray (mouse, gaze, controller; A-Frame's `raycaster.raycaster.ray`) rests on a shown card, measured on the same rectangle the placer places. A card does not catch the pointer, so without this the ray reaching for it lands on what stands behind and swaps or closes it. The scenes hold the card while the ray is on it, unless a building is nearer than the card. Pure test: `labelRayHit(origin, direction, rect, width, height, margin)`.

- **Drawn over the scene** (follow-up, Adrián's test of 2026-12-21: on its roof, the taller neighbours between the viewer and the card cut through its lower half and its "Open in editor" button). `drawOverScene(object3D, base)` puts every mesh of the card in three.js's transparent queue with `depthTest`/`depthWrite` off and a `renderOrder` from `OBJECT_LEGEND.renderOrder` (1000; the city uses 0-3), in the card's own back-to-front order (an entity's meshes, then its child entities in document order: A-Frame adds a button's plane after its label entity, so `children` order would draw the plate over its text). A `material` component resets `depthTest`/`transparent` on every update, so the adapters apply it again every frame (it writes only what differs; a flip of `transparent` recompiles once). This is the HUD way, the same as the step label and the risky-edit card get for free by flying above the skyline: lifting the card over the roofs in the way was rejected (it would move with the viewer, the jitter #1140 removed), and the see-through ghosts (#408) only clear the sight line to the building, while a card is several buildings wide, and the classic city has none.
- `overScene` (placer label option, `OBJECT_LEGEND.overScene`): a label drawn over the scene casts no rays (no building can cover it) and moves only to part it from another label. The card stays anchored on its roof (harness: 0.000 m while the eye sidesteps behind the neighbour).
- **The pointer goes with what is drawn on top**: a ray on a card holds it even with a building nearer than the card (`pointerOnLegend`, `pointerOnCard` no longer compare distances). A cursor still hands its click to the nearest raycastable object, the building in front; the scene's click handler sees the ray on the card and gives the click to the button under the ray, found by `buttonOnRay(raycaster, buttonEls)` (Agent Flow `clickOnLegend`, drill-down `cardButtonOnRay`), or to nothing on the card's face. Desktop cursor and XR laser alike: both deliver their click through A-Frame's cursor. The laser line itself still ends on the building in front.

Adapters: Agent Flow `layoutLegends` / `pointerOnLegend` / `drawLegendOverScene` / `clickOnLegend` (legendCards.js and legendLayout.js; pinned 1000, hover 1500), drill-down `cardPlacer` / `cardHome` / `pointerOnCard` / `drawCardOverScene` / `cardButtonOnRay` (inspectorCard.js; pinned cards by age, the preview on top). Tests: `test/analysis/objectLegendPlacement.test.cjs`, `agentFlowOpenInEditor.test.cjs` (the click through a nearer building), harness `--legend-approach` (`neighbours-*`).

## Agent Flow adoption

`labelPlacer(v)` / `placeLabel(v, id, el, spec, home)` in `legendLayout.js`; occluders = the whole mode root (city, UFOs, planets, airfield). Priorities (`LABEL_PRIORITY`): pinned legend 10, hover legend 11, step label 12, UFO name tags 20 (`UFO_TAG_CANDIDATES` in `constructionSite.js`: the near ring and the spots under the saucer, then a few spots further out under and beside it, because from the overview the step label's card, three tags wide, lines up with the saucer below it and no near spot clears it, #611), planet plates 30. The existing layouts still give the homes (legend band and sideways packing, crowd tags alternating above and below, planet card over its plate); the placer only moves a label when it is actually covered. Leaders follow the card through `onPlace`.

## Tests

- `test/analysis/labelPlacement.test.cjs`: clear home, covered home, below only when allowed, priority between labels, depth-independent overlap, hysteresis and return home, ray budget, behind the viewer, the three.js adapter on a stand-in (easing, `onPlace`, transparent covers, hidden labels).
- `test/analysis/labelPlacementSlicing.test.cjs` (#675): a solve cut after every unit, or at random, ends with the one-go placement (randomised crowded scenes, with and without a ray cap); the placer spreads a check over several ticks and applies it whole; a label added or removed mid-pass restarts it, a home or size change waits for the next pass; flickering labels cannot starve it; `settle()`.
- `test/runners/run-agent-flow-harness.cjs` (MCP section): a wall put between the eye and a planet plate moves the plate to a clear spot (`27-label-placement-moved`), and it returns home when the wall goes.
