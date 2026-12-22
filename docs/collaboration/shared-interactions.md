# Shared interactions: what one person does, everyone sees

Issue [#1177](https://github.com/Code-XR-Project/Code-XR/issues/1177), part of the collaboration epic #355. It works the same in the VS Code extension, the Code-XR IDE and the Agent Kit (`/code-xr`): they serve the same scene from the same room server.

## The rule

An interaction is **shared** when somebody does it on purpose and it changes what the table shows: a click, a button. It is **private** when it only helps the person who does it look: a hover, their camera, a menu they are choosing from.

| Interaction | Everyone | Only me |
|---|---|---|
| Resting the pointer on a building, a node or a step (hover) | | x |
| The camera, the Director, the headset, moving around the room | | x |
| Menus and pickers (which chat, which commits), the page of a list | | x |
| **Agent Flow**: timeline, Prev turn, Back, Play, Next, Next turn, speed, Real time, Follow live | x | |
| **Agent Flow**: a legend clicked open on a building, a floor or a station | x | |
| **Agent Flow**: a turn card opened by hand, the view switches (trail, see-through...) | x | |
| **Agent Flow**: a replay file opened on this screen, a building the chat or the editor points at | | x |
| **Classic city and drill-down**: cards clicked open (up to the scene's limit) | x | |
| **Dependency graph**: cards of nodes and edges, architecture smells shown or focused | x | |
| **Project evolution**: play, pause, speed, frame, the anomaly somebody jumps to | x | |
| **Project evolution and historical comparison**: legends BabiaXR keeps open after a click | x | |
| Analysis on the table, chart mapping, graph settings, drill-down target, comparison jobs (shared before #1177) | x | |

When somebody else changes the table, a short notice says who and what ("Leia moved the session"). A person with two views of their own (desktop and headset) gets no notice of themselves.

Somebody who joins later finds the table as the others have it: the same step or frame, the same open cards.

## How it works

One entity per **facet** (one kind of interaction, `<analysis>:<what>`) in the room, of the kind `interaction`:

```
{ context, version, value, items, source, byPeerId, tick, updatedAt }
```

- `context` says what the change is about: the session, the folder and visit of the table, the movie. A page showing something else ignores it, and the first change of a new context starts from nothing.
- `value` is a whole state (where the replay is). `items` is a set merged entry by entry (open cards), so two people opening two cards at once keep both.
- `version` grows with every action. A playback that is running sends **ticks** ("I am at step 40") that carry the version they follow: a tick that arrives after somebody acted is dropped by the server.

**The server's order wins.** A change is sent back to its sender too, and until it returns the sender skips older changes of others. Two people who press at the same moment end up with the same table.

**Playback.** Every page runs the Agent Flow replay by itself. The page whose person acted last leads and says every two seconds where it is, so the others correct a drift of more than three steps. Project evolution frames come from the server, so there only the leading page runs the timer. When the leader disappears, another page takes over in 8 to 18 seconds.

### Files

| File | What it does |
|---|---|
| `src/core/server/collaboration/sharedInteractions.ts` | The `shared-interaction` message: merge, versions, ticks, limits (32 facets per room, 32 entries and 16 KiB per facet). Peers cannot write the entity any other way. |
| `collaboration/codexrCollaborationRuntime/sharedInteractions.js` | The common component of the scene: `createSharedInteraction`, `createSharedPlayback`, `tableEpoch`, and the BabiaXR legends (`charts:pins`), which need nothing from an analysis. |
| `agent-flow/agentFlowRuntime/sharedTable.js` | `agent-flow:playback`, `:pin`, `:turn-card`, `:view` |
| `drill-down/drillDownRuntime/sharedPins.js` | `drill-down:pins` |
| `dependency-graph/dependencyGraphRuntime/sharedSelection.js` | `dependency-graph:pins`, `:smells` |
| `project-evolution/projectEvolutionRuntime/sharedMovie.js` | `project-evolution:playback` |

### Adding one to an analysis

```js
var pins = client.createSharedInteraction({
  facet: 'my-analysis:pins',
  context: function () { return ready ? 'folder@' + client.tableEpoch() : null; },
  items: function () { return everyOpenCard(); },   // only for facets made of entries
  apply: function (state) { return draw(state.items); }, // false: not ready, try again
  describe: function () { return 'changed the open cards'; }
});
pins.shareItem(key, 1);    // where the person's click is handled, and nowhere else
```

1. Share from the handler of the click or button (the `...ByPerson` functions), never from the function that draws. What came from the room calls the drawing function, so it cannot be sent again.
2. Name things so every page understands them: a path below the project, not an index, an element id or an absolute path.
3. Return `null` as `context` while the page shows something only its person sees.

## Guests from other networks

What travels is positions, indexes, switches and paths below the project, never words of the chat. Room messages also go through the guest view (`core/server/remote/guestView.ts`), which rewrites the folders above the project. BabiaXR's element ids hold the absolute path **without its first slash**, which that rewriting does not recognise, so legends travel by their path below the chart's root.

Guests can move the table, as they already could change the analysis or the mapping. Opening or closing a chat is still only for the host's machine.

## Tests

- `test/analysis/sharedInteractions.test.cjs`: the real room server with several real browser clients.
- `test/manual/collaboration-e2e/shared-interactions.cjs`: the host, a LAN guest and a tunnel guest (stand-in tunnel) in Chromium over a real analysis, each acting in turn, with a real mouse for the hover and the click, and somebody joining late.
- Not covered: a real Cloudflare tunnel, a headset.
