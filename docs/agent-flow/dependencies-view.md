# Agent Flow: the dependencies of the project

Story #1548 (epic #319). The city says where a file is and how big it is. It does not say what stands on it. This view of the table does: files are stars, joined by who uses whom, and the agents work on that picture.

It answers one question better than the city: **the agent changed this file, who has to know, and did it look at them?**

It is a view of [scene-views.md](scene-views.md): **View > Dependencies** in the panel. The timeline, the turns, the playback, the tower, the hangar and the MCP planets are the same ones.

## What means what

| In the scene | Meaning |
|---|---|
| Place of a star | The place of the file in the city: what was learnt there still holds. The ground keeps the folders and their names |
| Height | What the file stands on. A file that uses nothing is at the bottom; any other is one level over the highest file it uses. Files that use each other in a circle share a level |
| Size | Lines of code, by area, at the playhead |
| Link | A dependency. The wide end is the file that uses, the thin end the one used |
| Muted colour | The folder branch, as its district. The agent has not touched the file |
| Bright colour | What the agent did last there: read, changed, created, found |
| Amber, with a ring | The file uses one that was changed, and the agent has not opened it. Finding it in a search is not opening it |
| Small star on the ground | A file without dependencies |

Because users are over what they use, a change shakes what is **above** it.

## The agents

The UFO is the city's, with its skins, trail, beam and name. It hovers a constant distance over the centre of its star and flies in the three directions.

| Action | On the stars |
|---|---|
| Read | A ring runs down the star, and light comes along the dependencies it uses |
| Change, create | A ring runs up the star, and light goes along the dependencies to the files that use it |
| Search | A sight closes on every file found |
| Delete | The star goes out and its links with it; the lot stays, darker |
| Run a command | As in the city, at the test tower. While a run that failed is the step, the files changed in that turn have a red ring |
| Functions | Beads round the star being worked on. The ones the step touches are lit |

## Looking

- Pointing at a star names its nearest neighbours: up to six files it uses (blue) and six that use it (orange, or amber when nobody told them of a change). Clicking keeps it for everybody in the room; pointing is private.
- The card adds **Uses**, **Used by**, **Reaches** (every file a change there can get to, step by step) and **Level**.
- **Heat** colours the stars as it does the buildings. **Blast radius** steps back everything but the changed files and the ones that use them. The other switches change nothing here and are greyed out.

## How it is drawn

- The dataset carries `dependencies`: `[user, used]` pairs of file indexes, once each (`fileDependencies` in `agentFlowMetrics.ts`). They come from the `dependency-graph.json` every analysis writes as it opens, so nothing new is computed. When the graph ends after the session was opened, `AgentFlowService.dependenciesChanged()` builds the dataset again.
- `dependencyModel.js` is pure: levels (strongly connected components, without recursion), places, reach, and what each dependency has to say at a step.
- `dependencyStars.js` draws it. Everything is instanced, so the draw calls do not grow with the project. More than 12,000 dependencies are not drawn: the ones of the most used files are kept.
- `dependencyAgents.js` has the props of the agents and the names.
- `dependencyView.js` registers the view and turns the step into colours. While it is up, `v.city.state.places` makes the city answer with the star when somebody asks where a building is, so UFOs, beams, legends, leaders and the Director need to know nothing.
- All of it comes from the step, so jumping, playing and stepping back give the same picture. `node test/runners/run-agent-flow-harness.cjs --dependencies` checks it in a browser, with the session of `test/manual/agent-flow/dependencySample.cjs`.

## Limits

- The dependencies are the ones of the project **now**. At an old step, a dependency that was added or removed later is drawn as it is today, and a file that was deleted has none.
- Only what the analysis can resolve is a dependency: imports between files of the project, not packages.
- Replays saved before this change have no dependencies: the button is greyed out.
- The function a hand is moving ([hands-refactor.md](hands-refactor.md)) belongs to the buildings: its frames wait for the city to come back.
