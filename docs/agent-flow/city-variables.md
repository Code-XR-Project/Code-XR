# Agent Flow: the variables of the city

Story #1573 (epic #319). The panel **City data** says what the area, the height and the colour of the buildings are, and changes them on the spot. It opens from the **City data** button of the Agent Flow panel (the View row) and is attached to its side, on the edge away from the table.

| Dimension | Default | The others |
|---|---|---|
| Area | Lines | Complexity, Functions, Dependents, All the same |
| Height | Lines | Complexity, Functions, Dependents |
| Color | AI activity | Lines, Complexity, Functions, Dependents, Language |

With the defaults the city is the one the server lays out, unchanged.

## What does not change

These tell the work of the AI, and the panel says so in its last lines:

- A floor is a function.
- A lit window is where the AI has been.
- The edge of the roof is read, written or created.
- The file (or the floor) of the current step has the colour of its action, whatever the colours mean.
- **Heat** and **Blast radius** paint over the variable. Choosing a colour puts the heat away.

## Rules

- A choice is for everybody in the room (`agent-flow:view`, key `city`; see [shared-interactions.md](../collaboration/shared-interactions.md)) and is kept when somebody changes the analysis and comes back. Opening the panel, or one of its tabs, is private.
- A variable this session has no data for is dark, and pressing it says why. If it was chosen before, the default is drawn until the data comes: dependents, for example, need the dependency graph.
- The ground is laid out with the numbers from before the session. A plan that followed each edit would move the whole city while the AI works. Files outside the analysis stay in their strip.
- Lines and functions follow the playhead in the height and in the colour. Complexity and dependents are known only as they are now, so they stay still along the replay.
- Colours go from green (low) to red (high) with the scale of the shared city, between its percentiles 25 and 95. Grey: nobody measured the file. The panel draws the scale with its two ends.
- The change is animated with the movement of the shared city, which never leaves the table. The playback waits for it. With reduced motion it is immediate.

## The code

All in `agentFlowRuntime/`:

- `cityVariables.js`: pure. `withCityVariables(dataset, choice)` gives the dataset with the rectangles, the heights and the colour scale of the choice; `plain` keeps the one it came from. `heightAt` and `cityVariableColor` are the height and the colour at the playhead.
- `cityChange.js`: the way from the old city to the new one (`CodeXRCityRuntime.transitionAt` for each building and terrace), `setCityVariables` and what a person's choice tells the room.
- `cityPanel.js`: the panel.

`CodeXRAgentFlowRuntime.setCityVariable('color', 'complexity')` does the same as the button. To add a variable: `CITY_DIMENSIONS`, `CITY_VARIABLE_LABELS`, and its number in `cityValue`.
