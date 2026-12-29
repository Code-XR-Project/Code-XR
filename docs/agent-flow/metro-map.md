# Agent Flow: the metro map

Story #1550 (epic #319). **View > Metro map**, in the Agent Flow panel, changes the city for a board with the steps of each turn drawn as a metro line. The city answers *where* the agent worked; the map answers *how*: in what order, who at the same time, and where it had to go back.

## What it shows

| On the map | In the session |
|---|---|
| Line in the colour of an agent | That agent, along the turn |
| Station | A step, or several in a row on the same file (`Edit x3`); its colour is the kind of step |
| Branch that leaves the line and comes back | A sub-agent, from the step that sends it to the end of its work |
| Red station and red line that goes round | The tests fail, and what the agent does until they pass |
| Saucer | Where each agent is now |
| Dim line | What is still to come |
| Small lines above and below | The turn before and the turn after |

- A turn longer than the board has parts (`Part 2 of 3`), and the board goes to the part being played.
- Two steps in the same column do not mean the same second. A column is an order: what is to the right came later, for the agents that share it.
- A station joins only steps of one agent, one kind and the same file. A permission the agent waited for belongs to the step it was for.
- A red detour needs a failed run of the tests with a step after it in the same turn. If the tests never pass, the line stays red to the end, with `Tests still fail`.

## Using it

- Point at a station: a card with the step, the file and the lines. Only you see it.
- Click a station: the playback goes to it. Click the heading of a turn: its card opens. Everybody in the room sees both.
- The timeline, the speed, Follow live and the Director work as over the city.
- The switches (trail, heat...) are greyed out: they paint the city.
- Whatever has to show a building (the agent points at a file, "Show in scene", a file of a turn card) puts the city back on the table.

## Where it is

Shared runtime, so it is the same in VS Code, the IDE and `/code-xr`, on a screen or with a headset.

- `metroMap.js`: the plan, with no drawing in it. `metroModel(dataset, timeline, turn, columns)` gives stations on a grid (column = order, lane = agent or detour) and the lines that join them.
- `metroView.js`: the board, the saucers, the pointer. It registers the view (see [scene-views.md](scene-views.md)). The city goes on underneath, hidden, so the pace of the playback is the same.
- Checks: `test/analysis/agentFlowMetro.test.cjs` (the plan) and `node test/runners/run-agent-flow-harness.cjs --metro` (the real scene).

## Limits

- It says nothing about the size or the place of a file. That is what the city is for.
- It has not been measured with people. The study that proposed it found one small experiment in favour of a similar graph (five people), which is not enough to claim that it is easier to read.
