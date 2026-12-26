# Agent Flow: the floor accordion

Exploration requested by Adrián on 2026-12-01: "when the agent works on a
building, pull it out like an accordion so its floors spread in height; try it
and decide whether it helps comprehension; if it does, implement it, if not,
discard it".

It builds on the per-function floors (one floor per function, split evenly over
the building's height, bicolour slate, lit when the agent reads or writes it).
Floors are drawn by the floors parts (`floorModel.js`, `cityFloors.js`); the
accordion is a separate part, `floorAccordion.js`, that only reads floor
rectangles and hands the city per-floor Y offsets.

## What was tried

Prototype on the sample session (`tooltipsAndSelection.js`, 12 functions,
0.53 m tall, step 15 "Edit +14 -3" on `showTooltip`). Screenshots and a video
in the project files, `agent-flow/accordion/` (`screenshots/` the prototype,
`final/` the implementation on the real floors).

| Variant | What it does | Result |
|---|---|---|
| Compact floors (no accordion) | Floors stacked inside the building box | Floors are ~4 cm tall: a label per floor does not fit, the lit floor is visible but its name is not. Half the building is hidden by its neighbours. |
| In-place accordion | Gaps open between floors, the stack grows from the building's own foot | Names fit, but the lower floors (often the ones being worked on) stay behind the neighbouring buildings. |
| Focus-only accordion | Gaps open only around the active floor | Barely distinguishable from compact floors; still occluded. Discarded. |
| **Extracted accordion** | The stack lifts above the neighbours' roof line, then opens | Every floor visible and named, the worker hovers above the stack and beams down onto it, and the tall stack points at "where the agent is" from the overview. |

## Verdict: it helps, in the extracted form

What the extracted accordion answers at a glance that the plain city does not:

1. **Which function** the agent is working on, by name, without hovering.
2. **Where it sits in the file** (floors are in source order, bottom to top).
3. **What else in the file was touched** this session (read and written floors
   keep their tint), so "it edited two functions and read three others" is
   visible.
4. **Where the agent is** from far away: the opened stack stands above the
   skyline, so it does not need the neighbours to turn translucent to be seen.

Costs, and how the implementation contains them:

- The building's height stops encoding size while it is open. It is open only
  while the agent works on it, the four corner lines (the "bellows") keep it
  tied to its own plot, and it folds back as soon as the agent moves on.
- A file with many functions would become a mast. The opened stack is capped
  at 0.65 m (the building's own height plus every gap) and the lift at 0.3 m.
  When the floors must share that span, the gaps round the worked floors get
  six times the share of the rest, so the stack opens like a fan where the
  agent works, and only the worked floors and two neighbours each side keep
  a label.
- Only one building is open at a time: the one of the current step. With
  several workers (subagents) it follows the playhead.

## Behaviour

- Opens on a `read`, `write` or `search` step on **one** file that has at least
  two floors. Commands, multi-file steps and files without function data never
  open it.
- A thinking step between two steps on the same building keeps it open.
- Moving to another building closes the old one at once and opens the new one
  (650 ms, ease in-out). A step that opens nothing folds it (450 ms).
- Seeking, a static redraw and reduced motion snap, no tween.
- Lift: the bottom floor clears the highest roof within 0.6 m by 6 cm (at most
  0.3 m of lift); no lift when nothing around is taller than the building's
  foot.
- The worker (the UFO) keeps cruising above the skyline: while the stack is
  open the sky layers are pushed up by `v.skyExtra` (stack top minus skyline),
  so the UFO lane and the legends band clear the opened stack, and the beam
  ends on the stack's top instead of the folded roof.
- The floating file label sits just above the opened stack.
- The scaffold and roof tint of the folded building are hidden while its
  floors are out, and the read cone and stacked write slabs are not drawn on
  it: the lit floor carries the action.
- A floor built after the step lands (a new function growing in) re-lays the
  stack out.

## Code

- `templates/components/codexr/agent-flow/agentFlowRuntime/floorAccordion.js`:
  pure model (`accordionTargetAt`, `accordionLayout`, `accordionLabelSet`) and
  scene side (`syncAccordion` per render, `tickAccordion` per frame).
- City contract used: `getFloorRects(i)` (visible floors, folded, bottom to
  top), `setFloorOffsets(i, offsets|null)` (indexed by floor index),
  `getFloorMidY(i, floor)` (one floor's middle with its current offset),
  `setScaffoldVisible(i, bool)`, `setRoofVisible(i, bool)`.
- Legend leaders (#1137): a hovered or pinned legend's line ends on its floor
  as it stands now, and a roof leader (step label, building card) on the
  opened stack's top (`legendCards.leaderEndY`). Every offset write marks
  `v.overlaysDirty`, and `tickView` re-lays the legends at `OVERLAY_FOLLOW_MS`
  while the stack opens or folds, plus one last pass when it stops: the lines
  follow the floors without per-frame work.
- Hooks: `viewController.renderAt` / `tickView`, `constructionSite.tickBeam`
  (`accordionTop`) and the read/write props of `workerProps` (`accordionOwns`), `skyLayers`
  (`v.skyExtra`), `sceneOverlays.updateFloatingLabel`.
- Tests: `test/analysis/agentFlowRuntime.test.cjs` (target, layout, labels) and
  the harness (`test/runners/run-agent-flow-harness.cjs`, accordion shots).
