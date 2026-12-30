# Agent Flow: the wake

Story #1547 (epic #319). The **Wake** switch of the Agent Flow panel draws the turns of the session in the air over the city, with height as time. The UFOs keep their place over the roofs, and what they already did rises behind them and fades.

## What it shows

| In the air | In the session |
|---|---|
| White line | The way of the main agent in a turn |
| Coloured line | The way of a sub-agent, in its colour |
| Bead | A stop: one or several steps in a row on the same place. Its colour is the most important thing done there so far (failed, write, run, read, search) |
| Number on a bead | The order of the stop in its turn; only the last nine of the turn being played |
| Thin vertical line | Which building a stop belongs to; only in the turn being played |
| Pane of glass with a name | One turn (`Turn 5, now`) |

- **The older, the higher**, inside a turn and between turns. The newest stop is always at the UFO.
- Only the turn being played and the two before it are there. The third past turn fades out as a new one begins. In the prototype, with a 12-turn session, the lines crossed 56 times on average from eight viewpoints with every turn drawn, and 6 with the wake.
- Waiting for permission, sending a sub-agent and calling an MCP server are not stops: the UFO is not over the code then.

## Using it

- Press **Wake** in the panel, or in the Director's bar. It is on at the start; switch it off to see only the city and the comet trail. Everybody in the room sees it change.
- It follows the playhead: play, step, go back or follow a live session. A position looks the same however it was reached.
- With it on, the step label goes above the turn being played, the MCP planets go above everything, the card of a turn stands at the right of the city, and the comet trail and the arcs at the end of the session hide (they draw the same moves).
- **Blast radius** needs the same air: while it is on, the wake waits, and comes back after it.
- It belongs to the city. In the metro map it is not there, and the switch is greyed out.
- Reduced motion: the turns change at once, without the climb.

## Where it is

Shared runtime, so it is the same in VS Code, the IDE and `/code-xr`, on a screen or with a headset. `agentFlowRuntime/turnWake.js`:

- `wakeStops` and `wakeLayers` are the plan, with no drawing: the stops of a turn, and how high and how solid each turn is for a playhead. Both depend only on the playhead.
- A turn is built once (one tube mesh, one instanced mesh of beads and one of drops) and then only moved, so a long turn costs the same per frame as a short one.
- `wakeTop` (used by `skyLayers.js` and `turnSummary.js`) is the height that anything else in the sky must clear. The step label is the exception: it goes at `wakeNowTop`, over the turn being played, because at `wakeTop` it was in the band of the planets and pushed their name plates aside.
- Checks: `test/analysis/agentFlowWake.test.cjs` (the plan) and `node test/runners/run-agent-flow-harness.cjs --wake` (the real scene).

## Limits

- Past turns have no drops to the roofs: which building a past stop belongs to is read by looking down from it.
- It has not been measured with people, nor tried on a headset.
