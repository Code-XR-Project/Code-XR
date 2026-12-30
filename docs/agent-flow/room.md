# Agent Flow: the room around the table

Issues #1556 to #1560 and #1130 (epic #319), from the study of the room of
2026-12-29. The table is where the session is read, so what is used while
reading it is at the table, and what is not used stays folded.

## Where the scene opens (#1556, #1557)

- `ARRIVAL_Z` (`configAndState.js`): 2.35 m nearer the table than the other
  analyses. The mode asks for it when it opens, through `placeArrival` of
  `codexr-immersive-rig`, which refuses once the person has walked or is in a
  headset. The other analyses open where they did.
- Guests stand beside the others (`presenceAvatars.js`, #1208). Two who join
  at the same moment choose before they see each other, so for 15 s the one
  with the later id gives way to somebody on the same place, unless they have
  already walked.

## Controls (#1558)

- `lecternControls.js`: Prev turn, Back, Play, Next, Next turn, Live and View
  on a lip between the timeline and the edge of the table. It hangs from the
  lectern, so every view of the table keeps it.
- They call the same functions as the panel (`playbackByPerson`,
  `setSceneViewByPerson`), so they are the room's.
- Live goes to the last step and on with the agent. Pressed there, the table
  stays while the agent goes on. It reads Last in a session that is over.
- View goes to the next view that this session can be shown with.
- The panel keeps every setting. While Agent Flow is open it stands further
  out and higher beside the table (`PANEL_DOCK`, `setPanelDock` of the mapping UI).

## The table warns (#1130)

`tableAlert.js` turns the edge of the table amber and shows a sign over the
timeline. It neither blinks nor sounds, and goes by itself.

| Sign | When |
|---|---|
| `<agent> is waiting for your permission` | A permission or sandbox prompt is open |
| `<agent> is waiting for your answer` | It asked a question |
| `<agent> is waiting for you` | Claude Code says that it waits, but not for what |
| `A test failed` | The step on the table is a test run that failed |

- Claude Code writes what it waits for in `sessions/<pid>.json` of its config
  folder, not in the transcript. `claudeCodeSessionWaiting` reads it every
  2 s and `AgentFlowEntity.waiting` takes it to the room, guests included.
  It is an internal file of Claude Code: without it, or with other words in
  it, there is no sign.
- A menu that the person opened in the terminal is not the agent waiting.
- The chats of the Code-XR IDE already have a `wait` step while they wait.
- Codex and Gemini do not say it anywhere that Code-XR reads: only the failed
  test warns there.
- A replay opened on one screen (#1128) never says that somebody waits.

## What starts folded (#1560)

- The guide is hidden and the panel Virtual screens is two lines, each with a
  Show button. The guide opens at its Agent Flow section.
- The guide is the room's: who opens or folds it does it for everybody
  (`presentationChosen` in the state of the screen), and no page that opens
  later folds it again. Folded because of the analysis, it is not told to the
  room: each page works it out (`restAs`).
- The panel Virtual screens is each person's.
- Leaving Agent Flow gives back what nobody touched.

## The call (#1559)

The buttons of the screen (sound, language, chat) are above it. Under it, the
MCP planets and the tallest buildings covered them and took the click.

## Checks

`agentFlowTableAlert`, `agentFlowCore` (#1130), `agentSessionStores` (#1130),
`immersiveRigRuntime` (#1556), `collaborationRuntime` (#1557),
`virtualScreenRuntime` (#1559, #1560), `multiScreenManager` (#1560) and
`guideScreenRuntime` (#1560), all in `apps/vscode-extension/test/analysis/`.
Manual test: [test-guide.md](test-guide.md#the-room-around-the-table-1556-to-1560-1130).
