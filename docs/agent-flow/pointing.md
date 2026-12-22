# Claude points at a building

Story #1141 (epic #1100). In a chat that opened the scene with `/code-xr`, when
an answer is mainly about one file, Claude lights up that file's building in
Agent Flow. It only points: the camera never moves (Adrián's choice after
trying it, 21 December 2026).

It goes one way only. The chat sends the scene **which file** to point at; no
metric or other analysis data goes back to the agent (the data tools stay
paused, #1120).

## What the person sees

- A slim yellow beam of light over the building and a ring at its foot. When
  Claude names a function, the ring is around that function's floor.
- The building's legend, pinned, as if they had clicked it.
- The mark ends when Claude points at something else, on their next prompt, on
  Escape, or when they click the building (or pin another one).

Their camera stays where it is, on a desktop screen and in a headset; with the
Director on, the Director keeps it.

The one exception is theirs: `/code-xr focus <file>` (#1148), typed by the person,
marks the building and flies the desktop camera to it (`moveCamera` in the message),
switching the Director off. Claude has no way to ask for that.

## The chat's side

`focus_file` (shared contract, `core/agent-context/agentActions.ts`):

| Argument | Meaning |
|---|---|
| `path` | the file, absolute or relative to the project |
| `function` | optional: the function talked about |
| `open` | also open the browser; default **false**, so pointing never opens tabs |

The answer is `{ url, path, function, opened, viewers }`, where `viewers` is
how many pages showed the scene; with none, the text says nobody saw it. With no
scene open from this chat the answer is not an error: Claude just answers.

Claude learns when to call it from the MCP server's instructions and from a
short note the plugin leaves in the chat when `/code-xr` opens the scene
(`POINTING_NOTE`, #1144; it is read with the person's next message). When
Claude itself runs the command (the fallback), step 4 of it says the same. That
fallback pre-approves the tool only for its own
turn, so **the first time Claude points in a later turn, Claude Code asks for
permission**; choose "don't ask again" to keep it allowed in that project.

## Turning it off (#1168)

`/code-xr config pointing off`, or `Claude Points at Buildings` in `/config`.
Claude gets no note when the scene opens, and `focus_file` answers that the
person turned pointing off (not an error). `/code-xr focus <file>`, typed by
the person, keeps working.

## The way to the scene

1. `KitRuntime.focusFile` checks that the file is in the analysed folder and
   calls `revealInScene(file, [server], { by: 'Claude', function })`.
2. The server sends `reveal-in-scene` to the scene's room.
3. `sceneReveal.js` (analysis-table runtime) routes it by the analysis on show;
   only pages on this computer act on it. The other analyses keep the reveal
   they had (cone and ring, or the node's card).
4. In Agent Flow, `CodeXRAgentFlowRuntime.pointAt` (`pointer.js`) draws it.

The request is kept by path, so it survives live refreshes that rebuild the
city. One made while the session loads waits up to 20 s. "The next prompt" is
told by the turn's start time, not by the number of turns: the dataset runs
some seconds behind the chat, and the turn Claude points from often arrives
after the request.

**VS Code and the Code-XR IDE** share all of the scene side: "Reveal in XR
scene" now marks the building in Agent Flow too (before, it did nothing there).
It never flies here, also when the IDE asks for it (`fly: true`). An editor's mark ends after 8 s.

## Tests

- `test/analysis/agentFlowRuntime.test.cjs`, `test/analysis/sceneReveal.test.cjs`,
  `test/servers/sceneReveal.test.cjs`, `test/ai_agents/agentActions.test.cjs`,
  `test/ai_agents/agentDataTools.test.cjs`, `apps/agent-kit/test/`.
- `node test/runners/run-agent-flow-harness.cjs --pointing`: the camera stays, floors,
  one beacon at a time, refresh, next prompt, Escape, and `moveCamera` moving it.
