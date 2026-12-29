# Agent Flow: the views of the table

Story #1549 (epic #319). The table can show the same session in more than one way. The **View** row of the Agent Flow panel chooses which one; the city is the first, and the one a session opens with.

A view draws, and nothing else. The timeline, the turns, the speed, the metrics and the turn cards are one for all, so changing the view never moves the playhead.

- The choice is for everybody in the room, like the other switches (`agent-flow:view`, key `sceneView`; see [shared-interactions.md](../collaboration/shared-interactions.md)). It is kept when somebody changes the analysis and comes back.
- A view can say that it does not fit a session. Its button is greyed out, pressing it says why, and the city stays on the table. It is asked again when the session grows.
- The switches (trail, heat...) that change nothing in a view are greyed out, in the panel and in the Director's bar.

## Adding a view

One file in `agentFlowRuntime/`, after `sceneViews.js` in `manifest.json`, that calls:

```js
registerSceneView({
  id: 'metro',               // what travels in the room and in the saved state
  label: 'Metro map',        // the button; there is room for five
  toggles: ['trail'],        // the switches that change something in it; leave out for all of them
  available: function (v) { return ''; },                        // or why this session cannot be shown so
  enter: function (v, animate) {},                               // it is on the table from now on
  leave: function (v, animate) {},                               // another one was chosen
  render: function (v, cityState, animate, options) {},          // the playhead moved
  refresh: function (v) {},                                      // fresher data on the same city plan
  tick: function (v, dt, now, camera) {},                        // every frame
  destroy: function (v) {},                                      // the scene goes away while it is shown
  files: false,              // it does not show the files: whoever has to show one goes back to the city
  cardHome: function (v) { return { x: 1.45, y: 0.12, z: 0.85 }; }, // where the turn card goes; then it opens only by hand
  shot: function (v) { return { x: 0, y: 1.25, z: 0, label: 'Metro map' }; } // what the Director frames
});
```

Only `id` and `label` are needed. The metro map ([metro-map.md](metro-map.md), `metroView.js`) is the example to read. What to know:

- `v` is the scene of the open session (`v.dataset`, `v.timeline`, `v.files`, `v.root`...). A session that changes its plan builds a new `v`: `destroy` on the old one, `enter` on the new one.
- `enter` can come before the first step is drawn, when `v.cityState` is not there yet. `render` follows at once.
- `render` is called as the flight to the new step starts, not when it lands.
- With `files: false`, pointing at a building from the chat or "Show in scene" puts the city back on the table for everybody first.
- The selector hides nothing. A view hides what it does not use in `enter` and brings it back in `leave`. Rays hit hidden entities too, so what is hidden must also stop being a target (`babiaxraycasterclass`).
- `state.sceneView` is the view somebody chose, and `v.sceneView` the one on the table. They differ while the chosen one is not available.
- What a person does with a click in a view is seen by everybody; what they only point at is private.
