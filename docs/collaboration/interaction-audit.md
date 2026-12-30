# Audit of every interaction of the XR scene

Issue [#1177](https://github.com/Code-XR-Project/Code-XR/issues/1177). Each control, gesture, key and screen a person can use inside a scene, what the other people in the room see of it, and where the code decides it. The rule and the common component are in [`shared-interactions.md`](shared-interactions.md); this page is the inventory that proves nothing was left out.

Paths are below `apps/vscode-extension/templates/components/codexr/` unless they start with `src/`.

## How to read the tables

- **Seen by**: *Everyone*, *Me* (only the person who does it) or *Host* (offered only on the computer that runs Code-XR).
- **How it travels**: *shared* is a facet of `createSharedInteraction` or `createSharedPlayback`; *server* is a request the analysis server turns into a server-owned entity; *screen* is the `screen` entity with its gesture lock; *presence* is the avatar stream.

What is true of each way of travelling, so the tables do not repeat it:

| | Joins late | Two people at the same moment | Connection lost and back | Guest without permission |
|---|---|---|---|---|
| **shared** | Gets the state with the room snapshot; tried again until the scene can draw it | The server's order wins and comes back to both; entries (cards, axes) merge one by one | What was done offline is sent, except what somebody else changed meanwhile: there the room's table counts. A server that started again gets it back from the pages | Any guest may do it |
| **server** | Gets the entity with the snapshot | Last request wins; graph filters and metrics merge one by one | The page asks nothing again; it takes the snapshot | Refused by the server with the reason shown on the panel that asked |
| **screen** | Gets every screen with the snapshot | Only the fields that changed travel, so two changes stay; one person drags or resizes at a time | The snapshot replaces what the page had | Any guest may do it; a live share only by who shares |
| **presence** | Appears when they join | Each person their own | The avatar leaves and comes back | Any guest |

**Pointers.** Mouse, touch, controller laser and hand laser all end in the same `click` on the same element: `pointer-policy/codexrPointerPolicyRuntime.js` owns the rays and `pressable()` (`../common/codexrCommonRuntime/`) makes a button of a plane. No button of the tables below has a path of its own for one pointer. Gestures that do depend on the device say so.

## Moving and looking

| Interaction | Devices | Seen by | Travels | Code |
|---|---|---|---|---|
| Walk, turn, fly (WASD, arrows, vertical keys, thumbsticks) | keys, controllers | Me; others see the avatar move | presence | `immersive-rig/`, `collaboration/codexrCollaborationRuntime/presenceAvatars.js` |
| Drag to look, wheel, touch look | mouse, touch | Me | presence | A-Frame look-controls; `watchViewerTakeover` in `../common/codexrCommonRuntime/` stops any automatic camera |
| Same person, second view on their own computer | | Me | presence (own views) | `selfView.js`, [`same-device-views.md`](same-device-views.md) |
| Pointing (cursor or ray) | all | Everyone sees the ray | presence | `presenceAvatars.js` |
| Waving goodbye (#1563): no control of its own yet, `client.wave()` | the page | Everyone sees the avatar wave, and the AI waves back on each page | `avatar-wave`, passing: who arrives later does not see it | `avatar/`, `agent-call/`, `src/core/server/collaboration/waves.ts` |
| Resting the pointer on anything (hover card, highlight, help text) | mouse, lasers | Me | no | each runtime's `mouseenter` handler |
| Enter or leave VR, AR | headset | Me | no | A-Frame |

## Choosing the analysis and its chart

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Picking an analysis | Everyone | server | `analysis-mode/analysisModeRuntime/selectorAndPanel.js`, `src/core/server/analysis/analysisMessageRouter.ts` |
| Opening the "Analyses" menu | Everyone goes to the empty selector (decided, see below) | server | `selectorAndPanel.js`, message `analysis-mode-selection` |
| Showing or hiding the controller panel, changing its page | Me | no | `xr-chart-mapping-ui/xrChartMappingUiRuntime/dimensionAndViews.js` |
| Chart type | Everyone | shared, `mapping:<context>` | `sharedMapping.js`, `panelUi.js` |
| Field of an axis | Everyone | shared, `mapping:<context>`, one entry per axis | `sharedMapping.js`, `pendingValidation.js` |

Each table (classic, drill-down, evolution, comparison) keeps its own mapping. A field that the chart cannot draw goes back on the page that chose it, and the room gets the previous one.

## Classic city and drill-down

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Click on a building: its card stays open | Everyone | shared, `drill-down:pins` | `drill-down/drillDownRuntime/sharedPins.js` |
| Enter, breadcrumbs, Back, Forward, Home, Analyze | Everyone | server | `breadcrumbBar.js`, `inspectorCard.js`, `src/core/server/analysis/drillDownBridge.ts` |
| Open in editor | Host | no | `openInEditor` in `../common/codexrCommonRuntime/` |
| Add a note | Host: what it says goes to their AI chat | no | `sceneNotes.js`, `src/core/server/analysis/sceneNotes.ts` |
| The mark over a building with a note | Everyone | server, entity `scene-note-markers` | the same |
| Click on the other seven charts | Nothing to open | no | only `babia-boats` has cards |

## Dependency graph

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Layout, external modules, node metrics, relation filters, edges, flow size and speed | Everyone | server, only what changed | `dependency-graph/dependencyGraphRuntime/scalesAndControls.js`, `src/core/server/analysis/dependencyGraphBridge.ts` |
| Scope: open a folder or a file, go to the parent | Everyone | server | `tooltipsAndSelection.js`, `dependencyGraphBridge.ts` |
| Click on a node or an edge: its card stays open | Everyone | shared, `dependency-graph:pins` | `sharedSelection.js` |
| Architecture smells: on, focused smell, page of the board | Everyone | shared, `dependency-graph:smells` | `sharedSelection.js`, `architectureSmells.js` |
| Reset view | Cards close for everyone, the camera only moves for me | shared | `scalesAndControls.js` |
| "Detail" (how much this computer draws) | Me | no | `scalesAndControls.js` |

## Agent Flow

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Timeline, Prev turn, Back, Play, Next, Next turn, speed, Real time, Follow live | Everyone | shared, `agent-flow:playback` | `agent-flow/agentFlowRuntime/sharedTable.js`, `tableTimeline.js`, `controllerPanel.js` |
| Click on a building, a floor, a station: its legend stays open | Everyone | shared, `agent-flow:pin` | `sharedTable.js` |
| Turn card opened or closed by hand | Everyone | shared, inside `agent-flow:playback` (a card belongs to its step) | `sharedTable.js`, `turnSummary.js` |
| Metro map: a click on a station (the playhead), on a turn (its card) | Everyone | shared, `agent-flow:playback` and the turn card | `metroView.js` |
| Metro map: pointing at a station | Only you | private | `metroView.js` |
| View of the table (city, metro map) and its switches (trail, wake, heat, blast radius, rings, see-through) | Everyone | shared, `agent-flow:view` | `sharedTable.js`, `sceneViews.js` |
| Open a chat, Close, Delete | Host; everyone sees the result | server, this computer only | `datasetAndProtocol.js`, `src/core/server/analysis/agentFlowBridge.ts` |
| Page of the list of chats, Refresh | Me. A guest only ever gets the open chat | no | `controllerPanel.js`, `agentFlowBridge.ts` |
| Director camera (button, C key) | Me | no | `directorCamera.js` |
| Building the chat or the editor points at, Escape to clear it | Host | no | `pointer.js`, `analysis-table/.../sceneHighlight.js` |
| Record a video, export or open a replay, metrics | Me; the last two only on the host | no | `replayShare.js`, `replayShareMenu.js`, `metricsExport.js` |
| Refactor with the hands: hold (mouse, touch, trigger), grip or pinch a floor, carry it, let it go | Done by the host; everyone sees the floor, its way and the building under it | shared, `agent-flow:carry` | `handsRefactor.js`, `sharedTable.js` |
| Its card: impact, Send, Cancel | Host | no | `handsRefactor.js` |
| The frames of proposals still waiting | Everyone | server, entity `scene-refactor-markers` | `handsRefactor.js`, `src/core/server/analysis/handsRefactor.ts` |

## Project evolution and historical comparison

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Play, pause, speed, step, timeline | Everyone | shared, `project-evolution:playback` | `project-evolution/projectEvolutionRuntime/sharedMovie.js` |
| Jump to an anomaly | Everyone moves to the frame; the camera flight is mine | shared | `anomalyMarkers.js`, `sharedMovie.js` |
| Generate a movie | Everyone | server | `playbackControlsAndMessages.js`, `src/core/server/analysis/projectEvolutionBridge.ts` |
| Cancel, Clear movie | Everyone; the host or this computer only | server | the same, `HOST_ONLY_MESSAGES` |
| Compare two commits | Everyone | server | `historical-comparison/.../compareFlowAndMessages.js` |
| Cancel a comparison | Everyone; the host or this computer only | server | the same |
| Pickers of commits and branches | Me until I press the button | no | `../common/codexrGitRefPickerRuntime.js` |
| Click on a building or a district: its card stays open | Everyone | shared, `drill-down:pins` | `drill-down/drillDownRuntime/sharedPins.js` |
| Open a file or a folder, breadcrumbs, Back, Forward, Home | Everyone; the movie keeps its frame and goes on playing | server | `breadcrumbBar.js`, `inspectorCard.js`, `src/core/server/analysis/drillDownBridge.ts` |
| Click on a building when the analysis is of one file: its legend stays open | Everyone | shared, `charts:pins` | `collaboration/codexrCollaborationRuntime/sharedInteractions.js` |

## Screens and the guide

| Interaction | Devices | Seen by | Travels | Code |
|---|---|---|---|---|
| Add, minimize, expand, bring, remove a screen | all | Everyone | screen | `virtual-screen/codexrMultiScreenManagerRuntime.js` |
| Move and resize | mouse, touch, lasers; depth with wheel or thumbstick | Everyone | screen, gesture lock | `virtual-screen/virtualScreenRuntime/pointerAndDrag.js` |
| Look at me | all | Everyone; it looks at each person | screen | `followAndTransform.js` |
| Follow me | all | Everyone; it follows who pressed it | screen, `followPeerId` | `followAndTransform.js`, `releaseScreensOf` in `src/core/server/collaboration/roomSharedState.ts` |
| Share a screen, stop | all | Everyone | screen and the broadcast socket | `signalingAndRemote.js` |
| Legend and header of a screen, audio unlock, stop watching | all | Me | no | `visibilityAndLayout.js` |
| Fold and open the Virtual screens panel (#1560) | all | Me | no | `virtual-screen/codexrMultiScreenManagerRuntime.js` |
| Guide: section, Guide or Data, page | all | Everyone | shared, `guide:page` | `guide-screen/guideScreenRuntime/guideScreen.js` |

## People

The panel beside the main screen (#1228), [people-panel.md](people-panel.md). All in `people-panel/codexrPeoplePanelRuntime.js`; the server checks each order.

| Interaction | Who | Seen by | Travels |
|---|---|---|---|
| Change one's name | Everybody, their own | Everyone | `POST /api/collaboration/name` |
| Expel, let back in, make administrator, new code | Administrators | Everyone sees who is in; the rest, administrators | room messages, answered by the server |
| Who waits, their code, where each person comes from, who was expelled | Administrators | Administrators | `people-admin`, sent to them only |
| Show, Hide, Manage, the pages of the list | Everybody | Me | no |
| Silence a person, their volume | Everybody | Me | no |

## Voice

| Interaction | Seen by | Code |
|---|---|---|
| Microphone (V, Y/B on a controller, the button), typed box (`/`), next message (N), Escape, language, which chat | Host | `voice/codexrVoiceRuntime/hud.js`, `registration.js` |
| What the chat says, read aloud (#1191) | Everyone hears it, guests too; talking again, Escape and Next stop it for everyone | `voice/codexrVoiceRuntime/agentSpeech.js`, `src/core/server/analysis/voiceOutputBridge.ts` |
| The conversation with the chat beside the main screen (#1202) | Everyone on the local network; guests from other networks only with `/code-xr share chat on` | `src/core/server/analysis/agentChatLog.ts`, `remote/guestView.ts` |
| Reading it back: arrows and wheel | Me | `agent-chat/codexrAgentChatRuntime.js` |
| "Mute sound" on a screen: what somebody shares there and, on the main one, the chat's voice | Me | `virtual-screen/virtualScreenRuntime/sourcesAndChrome.js` |

What the chat does because of it reaches everyone as steps of Agent Flow.

## DOM scene

| Interaction | Seen by | Travels | Code |
|---|---|---|---|
| Rotate, Collapse, Expand | Everyone | peer entity `dom-scene-control` | `dom-scene/codexrDomSceneCollaborationRuntime.js` |
| Click on a box: its HTML stays open | Everyone | shared, `dom:open-boxes` | the same |

## What was wrong and how it is fixed

| # | Found | Fixed with |
|---|---|---|
| F1 | Something done while the connection was down was lost, or undid what others did meanwhile | The common component remembers what the room has not confirmed |
| F2 | A screen that follows somebody was placed by every page at once and trembled | Only the page of the person it follows publishes where it is; it stays put when they leave |
| F3 | A chart or a field reached the others only after it was checked, and a late check could overwrite somebody else's choice | `sharedMapping.js`: shared at once, one entry per axis |
| F4 | The guide showed each person a different page | `guide:page` |
| F5 | The page of the architecture smells was private while the focused smell was not | Part of `dependency-graph:smells` |
| F6 | Two people who changed two axes at once lost one | Entries merged by the server |
| F7 | Two people who changed two graph settings at once lost one | Only the change travels |
| F8 | Eight copies of "make this a button", four of "is this the host's computer" and three of "open in the editor" | `pressable`, `hostRoute`, `askHost`, `openInEditor` in the common runtime |
| F9 | Every change of a screen sent the whole screen: two changes at once diverged, and a plain update could take the gesture lock away | Only changed fields travel, and the server answers who missed a change |
| F10 | More cards than the scene can show stayed in the room and in nobody's scene | `maxItems`: the room keeps the newest |
| F11 | DOM scene: boxes opened by one person, and the state after Collapse, were not the same for everyone | `dom:open-boxes` |
| F12 | A guest saw a Close button in Agent Flow that the server refuses | Drawn only where it works |
| F13 | A refused Cancel or Clear left the panel saying "Cancelling..." | `onRefused`: the panel shows the reason |
| F14 | Adding a private note closed the cards of everybody | The cards stay open |
| F15 | "Open in editor" failed when another building was in front of the card | A shadowed name in `clickOnLegend` |
| F16 | On any table but the first, what was done offline was lost: the page did not know yet which table it was on | `handleSnapshotEntities`: the whole room is known before it is applied |
| F17 | A card of a function opened in a scene of one file never reached a guest: only the folder of the file was taken for the project, so the project's own folder kept its real path and theirs did not match | The guest view starts at the outermost folder a scene names (`projectRoot` in `httpServer.ts`) |
| F18 | On Windows, paths without the drive letter reached guests with every folder name above the project, the user's among them | The guest view matches a path with and without its drive |
| F19 | The repository above the analysed folder, by itself, reached guests with its real path | `foldersAbove` in `guestView.ts` |
| F20 | A device of the local network got the real paths from the extension and the IDE, and not from `/code-xr` | One rule for every place: whoever is not on this computer gets the guest view |
| F21 | The marks of notes and of waiting proposals were lost for who joined later or reloaded | Entities of the room instead of messages |
| F22 | A turn card opened while the replay was being paused stayed on one page only | The card travels with the step it belongs to, inside `agent-flow:playback` |
| F23 | When a connection came back, or the analysis was refreshed, the controller went back to the first chart and fields (or to the ones from the last time the city was left) while the table kept the others | `performTransition` in `selectorAndPanel.js` restores a saved state only when coming from another analysis |
| F24 | Two changes in a row by one person, the first crossing with somebody else's: the first came back after the second was made, and that person's page stayed at the first | The server sends the second one back too (`commitEntity` in `roomSharedState.ts`) |
| F25 | With many legends open in the evolution and then in a comparison, the server refused new ones, which stayed on one page only | Only the charts on the table travel, and past the limit the oldest entries go instead of refusing the newest |
| F26 | DOM scene: a collapse could undo a turn somebody made at the same moment | The angle is rounded, so only a real turn travels as one |
| F27 | Evolution, comparison: after a reconnection, or when the analysis was refreshed, the charts were drawn again without the legends the room has open | The missing legends are opened again (see F30) |
| F28 | Evolution: when two people moved the movie at the same moment, one page could stay on another frame, or name a frame that was not the one drawn | The last frame the server answered always wins, and a frame overtaken by a newer one never counts as drawn nor stops the newer one |
| F29 | Evolution: somebody who joined while the movie was paused could stay on its first frame, when the last person to move it did so just before the pause | Who arrives goes to the room's frame even if it was still on its way, and whoever moved the movie last says once more where it really stopped |
| F30 | Drill-down: opening again the folder that was already open closed its cards on some pages only | The common component looks once a second whether a page still shows what the room has (`strayed`), and applies it again. F27 uses it too, and the cards of the dependency graph |
| F31 | Agent Flow: who got the connection back could stay at another step than the room, paused, when the session was drawn again after the step was applied | The same check on the replay and on the movie of the evolution |
| F32 | A field, a switch or a card changed offline while somebody else changed another one was not sent, but stayed on that page alone | What was done offline is compared with the room entry by entry: only what somebody else changed is dropped |
| F33 | Drill-down: a card opened offline stayed on that page alone when the others went to another folder and came back | Once a second the common component closes the cards of a table the room has left, on any page |
| F34 | On cylinders, bubbles and pies, picking a field that is zero everywhere left that person's chart broken, without a word and without telling the room | The pick is refused and the panel says why |
| F35 | Drill-down: going quickly from a folder to a file raised an error on the page, because the folder's city received the rows of the file | The city ignores rows that have no path (`babiaCompat.js`) |
| F36 | Evolution and comparison opened on a file: the card of a function that a guest opened did not appear to the host, because the card was found by the signature, which guests do not receive | It is found by the name of the function and, when the file repeats it, by which one it is |

F17 to F20 were found with a check that now runs on every step of the harness: nothing a guest receives, over HTTP or a WebSocket, may name the folder above the project or say what a note says.

F22 to F35 were found by the `crowd` section of the harness: in every analysis, all the people do random things at the same moment, twice, then once more with one of them offline, and when they stop every page, the one that came back and somebody who joins then have to show the same. The common component has the same test without a browser (`sharedInteractions.test.cjs`); 300 random orders ended the same for everybody.

## Decided by the maintainer

- Opening the "Analyses" menu keeps taking everyone to the selector.
- The mark of a note is seen by everyone, its text only by who wrote it.
- What somebody carries with their hands is seen by everyone; sending it stays with them.

## Not covered

- **Code Forecast and Alternative Futures**: paused (#1113), their scenes cannot be opened. They keep their own code, untouched. When they come back they need a facet each.
- **A real headset and a real Cloudflare tunnel**: tested with Chromium and a stand-in tunnel.
