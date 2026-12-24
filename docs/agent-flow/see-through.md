# Agent Flow: see-through neighbours

When an agent works on a building in the middle of the city, the buildings in
front of it hide the work. See-through fades exactly those buildings, from the
viewer's point of view, while the work lasts.

## Which buildings fade

A line-of-sight test, not a radius. Sight lines run from the viewer's eye
(the camera, in city-local metres) to sample points on every building an agent
works on right now: its axis at three heights and its four edges at two. Any
other building whose box (grown by 6 mm) crosses one of those lines fades.

- A building beside the focus but off the sight line keeps its colour; a tall
  one several streets away that stands in the way does fade.
- The test reruns every 120 ms while the eye moves or heights animate, and at
  once when the focus changes. Walking round the table changes the faded set;
  each building eases in and out over 260 ms, so nothing pops.
- Focus buildings: the files of every active worker's step (reads, writes,
  creations, narrow searches of up to three files). Commands, thinking and
  broad searches have no single building to reveal, so nothing fades.
- The eye inside a building (walking through the city in XR) never fades it.

Toggle: **See-through** in the controller, on by default, saved with the rest
of the view state.

## The two looks we compared

Both were prototyped on the same ghost layer and captured from the same
cameras (screenshots in the project's shared folder, `agent-flow/see-through/`):

| Look | Ghost alpha | Outline | Result |
|---|---|---|---|
| Transparent | 0.07 | light, 55 % | The focus keeps its full colour behind any number of ghosts; the outline keeps the block readable as a building. |
| Translucent (frosted glass) | 0.42, tinted toward slate | faint | Keeps volume, but ghosts stack: behind three of them the focus is washed out, which defeats the purpose. |

**Transparent is the default.** The translucent style stays defined in
`cityGhosts.js` (`SEE_THROUGH_STYLES`) so it can be compared again with
`city.setSeeThroughStyle('translucent')`.

## How it is drawn

- `cityGhosts.js`: a second instanced mesh, `agentFlowGhostBuildings`, one slot
  per file. It is transparent, writes no depth and draws after the opaque
  city, so whatever stands behind a ghost stays visible. Each ghost has its
  own alpha (an instanced attribute patched into the standard material). A
  faded building's opaque instance and roof cap are zero-scaled; its matrix
  goes to the ghost slot. An outline (`agentFlowGhostEdges`) is rebuilt when a
  ghost moves or fades.
- City API: `setFadeTarget(i, alpha)`, `getFade(i)`, `fadedIndexes()`,
  `setSeeThroughStyle(name)`, and `state.onFadeChange` listeners called with
  `(index, fade)` on every fade step, so other per-building layers (function
  floors, the accordion extrusion) can follow a fade without touching this
  code. A layer that draws over a building should hide or ghost itself while
  `getFade(i) < 0.999`.
- `seeThrough.js`: `focusFilesOf`, `occludersOf`, `segmentHitsBox` (pure,
  unit-tested) and the throttled per-frame driver `tickSeeThrough`.

Ghosts are not raycast targets: pointing through a ghost reaches the building
behind it.

The runtime is the same in the VS Code extension and in the Code-XR IDE (both
serve the scene from the shared templates), so the feature needs no host code.
