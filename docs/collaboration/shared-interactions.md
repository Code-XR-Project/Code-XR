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
| **Agent Flow**: a turn card opened by hand, the view of the table, a station or a turn of the metro map, the view switches (trail, see-through...) | x | |
| **Agent Flow**: a replay file opened on this screen, a building the chat or the editor points at | | x |
| **Agent Flow**: a function carried with the hands, and over which building | x | |
| **Agent Flow**: the card to send that move to the AI | | x |
| **Classic city and drill-down**: cards clicked open (up to the scene's limit) | x | |
| **Classic city and drill-down**: the mark of a building with a note | x | |
| **Classic city and drill-down**: what a note says | | x |
| **Dependency graph**: cards of nodes and edges, architecture smells shown, focused, and the page of their board | x | |
| **Project evolution**: play, pause, speed, frame, the anomaly somebody jumps to | x | |
| **Project evolution and historical comparison**: legends BabiaXR keeps open after a click | x | |
| **Every chart**: its type and the field of each axis | x | |
| **DOM scene**: rotation, collapse and expand, the HTML boxes clicked open | x | |
| **Room**: where a screen is, its size, whether it looks at people or follows somebody; the section and page of the guide | x | |
| **Room**: who is in and what they are called ([people-panel.md](people-panel.md)) | x | |
| **Room**: folding the People panel or the Virtual screens panel, silencing a person or their volume | | x |
| **Voice of the AI agent**: hearing it, and stopping it by talking again (#1191) | x | |
| **Voice of the AI agent and sound of a shared screen**: mute | | x |
| Analysis on the table, graph settings, drill-down target, comparison jobs (shared before #1177) | x | |

Every control of the scene, one by one, with what happens to who joins late, to two people at once and after a lost connection: [`interaction-audit.md`](interaction-audit.md).

When somebody else changes the table, a short notice says who and what ("Ana moved the session"). A person with two views of their own (desktop and headset) gets no notice of themselves.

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

**A lost connection.** The page remembers what the room has not confirmed. When it is back, that is sent, except what somebody else changed meanwhile: there the room's table counts (each entry by itself; a playback as a whole). If the room went to another table meanwhile, it is dropped and leaves this page too. If the server started again and knows nothing, the pages tell it.

**Playback.** Every page runs the Agent Flow replay by itself. The page whose person acted last leads and says every two seconds where it is, so the others correct a drift of more than three steps. Project evolution frames come from the server, so there only the leading page runs the timer. When the leader disappears, another page takes over in 8 to 18 seconds. A page whose tab is hidden (it draws nothing, so its replay stands still) or that is recording a video gives up the lead (`mayLead`); what is done while recording stays on that page, and when it ends the page goes back to where the others are (alone, the room goes to where the page is). Without a leader, any page tells where the playback ended.

### Files

| File | What it does |
|---|---|
| `src/core/server/collaboration/sharedInteractions.ts` | The `shared-interaction` message: merge, versions, ticks, limits (32 facets per room, 64 entries and 16 KiB per facet: of more entries, the newest). Peers cannot write the entity any other way. |
| `collaboration/codexrCollaborationRuntime/sharedInteractions.js` | The common component of the scene: `createSharedInteraction`, `createSharedPlayback`, `tableEpoch`, and the BabiaXR legends (`charts:pins`), which need nothing from an analysis. |
| `agent-flow/agentFlowRuntime/sharedTable.js` | `agent-flow:playback`, `:pin`, `:view`, `:carry`. A turn card goes away with its step, so it travels inside `:playback` |
| `drill-down/drillDownRuntime/sharedPins.js` | `drill-down:pins` |
| `dependency-graph/dependencyGraphRuntime/sharedSelection.js` | `dependency-graph:pins`, `:smells` |
| `project-evolution/projectEvolutionRuntime/sharedMovie.js` | `project-evolution:playback` |
| `xr-chart-mapping-ui/xrChartMappingUiRuntime/sharedMapping.js` | `mapping:<context>`: the chart is the value, each axis an entry |
| `guide-screen/guideScreenRuntime/guideScreen.js` | `guide:page` |
| `dom-scene/codexrDomSceneCollaborationRuntime.js` | `dom:open-boxes` |

Screens are not facets: they are `screen` entities with a gesture lock, because somebody drags them. `sendEntityState` sends only the fields that changed, and the server answers a writer who missed somebody else's change with the merged state (`commitEntity` in `src/core/server/collaboration/roomSharedState.ts`).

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

When one click changes several entries (a new card that takes the oldest one's place), keep what `items()` said before and call `pins.shareItemsSince(before)`. With `maxItems`, the room keeps only as many entries as the scene can show.

A scene that is drawn again by itself (a refresh, a connection that came back) loses what was open on it. Give `strayed(state)`: whether this page could show the room's state and does not. It is asked once a second, so keep it cheap, and when it says yes the state is applied again. In a playback, answer only while both are paused.

1. Share from the handler of the click or button (the `...ByPerson` functions), never from the function that draws. What came from the room calls the drawing function, so it cannot be sent again.
2. Name things so every page understands them: a path below the project, not an index, an element id or an absolute path.
3. Make the button with `CodeXRCommonRuntime.pressable(el, onPress)`. What only the computer that runs Code-XR may do goes through `askHost`, and its button is drawn only when `hostRoute` is not null. A request the server may refuse listens with `client.onRefused(types, listener)`.
4. Return `null` as `context` while the page shows something only its person sees.

## Guests from other networks

What travels is positions, indexes, switches and paths below the project, never words of the chat. Room messages also go through the guest view (`core/server/remote/guestView.ts`), which rewrites the folders above the project for whoever is not on this computer, the local network included. BabiaXR's element ids hold the absolute path **without its first slash**, which that rewriting does not recognise, so legends travel by their path below the chart's root.

Guests can move the table, as they already could change the analysis or the mapping. Opening or closing a chat is still only for the host's machine.

## Tests

- `test/analysis/sharedInteractions.test.cjs`: the real room server with several real browser clients.
- `test/manual/collaboration-e2e/shared-interactions.cjs`: the host, a LAN guest and a tunnel guest (stand-in tunnel) in Chromium over a real analysis, each acting in turn, with a real mouse for the hover and the click, somebody joining late and a lost connection. Its `crowd` section has all of them doing random things at the same moment, in every analysis. `--in extension|claude|codex|gemini|ide` opens the scene from each host.
- Not covered: a real Cloudflare tunnel, a headset.
