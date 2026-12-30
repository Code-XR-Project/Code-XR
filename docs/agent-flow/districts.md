# Agent Flow: the districts

Story #1545 (epic #319). Every folder of the Agent Flow city is a district. Parent folders are the ground, and each subfolder is a terrace one step above its parent, like the quarters of BabiaXR's code city.

BabiaXR tells districts apart by height alone. That says how deep a folder is, but not which folder it is, and from above or from far away the steps disappear. Here each question has its own answer:

| Question | Answer |
|---|---|
| How deep is it? | **Height**: one step per level. The ground is also a little lighter on each level |
| Which branch of the tree is it in? | **Hue**: a folder and its subfolders share a family of colours, and neighbouring folders get distant ones |
| Where does it end? | **Kerb and street**: a bright line round each terrace, and the parent's ground seen between two siblings |
| What is it called? | **Street name** along its front edge, without the part its parent already says |
| What is inside, and what did the agent do there? | **The card**, on hover |

## Why these colours

The hues follow *Tree Colors: Color Schemes for Tree-Structured Data* (Tennekes and de Jonge, IEEE TVCG 20(12), 2014). The colour circle is shared out among the top folders, in proportion to how many folders each one holds. Each folder shares its part among its subfolders, and keeps a margin so that cousins do not touch. The colour comes only from the paths, so old replays have it too.

The ground is muted on purpose. The bright colours of the city already mean what the agent did (read, write, search), and they belong to the buildings.

## The card of a district

Rest the pointer on the ground of a district for a moment: its boundary lights up and its card opens above it. Click to keep both; click again to let them go. It is the same legend as the buildings, the airfield and the MCP planets (see [legends.md](legends.md)):

- Name, path, level, parent folder and subfolders.
- Files, lines, reads, writes and touched files, subfolders included, **at the playhead**.
- One card kept at a time, and the click is seen by everybody in the room. Hovering is private.

Buildings, floors and turn rings in front of the ground win the pointer. The ground waits 0.22 s, because the pointer crosses it all the time on its way between two buildings. Dragging the view does not count as a click.

The strip on the right, with the files the analysis does not cover, is not a folder. It has its own colour and card.

## How it is drawn

- `src/core/agent-flow/agentFlowLayout.ts` plans it. The BabiaXR spiral places the blocks, and each district keeps ground round its content, measured in metres: a front strip for the name, the sides and a street. With many folders that ground shrinks, so the buildings keep at least 70 % of the scale they would have without it. A step is 32 mm, or less in deep projects: the whole hill never rises more than 17 cm. The dataset says the step in `plateHeight`; without it, the runtime reads it from the districts.
- `codexrCityRuntime/cityGround.js` draws it, and `agentFlowRuntime/cityDistricts.js` adds the boundary and the card: the terraces are one `InstancedMesh` (the kerb is drawn by the shader), the names one text batch and the lit boundary one mesh. A district is a station of the legends, `district:<path>`.

## Limits

- Replays saved before this change keep their old plan: they get the colours and the card, with thin steps and few names, since they left no room for them.
- The files of the project's root folder stand on the base, which is not a district.
- The other analyses have the same districts since #1567 ([shared-city.md](shared-city.md)).

Tests: `test/analysis/agentFlowDistricts.test.cjs` and `node test/runners/run-agent-flow-harness.cjs --districts`.
