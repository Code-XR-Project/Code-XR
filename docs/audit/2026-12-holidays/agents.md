# `/code-xr` and the AI agents: holiday audit

Story #1253, epic #1249. Area: `apps/agent-kit`, `core/agent-context`, the readers of agent chats and `core/voice/agentVoiceMailbox`.

## Round 1: windows, processes and files

| Issue | What the user saw | Test |
|---|---|---|
| #1260 | After a crash, `status`, `open` and `stop` spoke of a scene that was gone, and `stop` could signal another program with the same process number | `sceneStop`, `sceneRecord` |
| #1261 | A second window opening or closing made Claude's tools say that no analysis was open | `sceneRecord`, `sceneStop` |
| #1262 | Two windows typing `/code-xr` at once made two scenes | `projectScene`, `sceneRecord` |
| #1263 | A suspended or hung window blocked the commands and the Tab of the others | `projectScene`, `sceneLink` |
| #1264 | After a prompt that was cut short, `/code-xr turn` stopped working (a stale Git lock) | `turnSnapshots` |
| #1265, #1267 | Agent Flow lost chats: sub-agents without their name, chats in a subfolder, projects with many Codex chats | `agentTraceReaders` |
| #1266 | Very long transcripts were not followed at all; a rewritten one repeated its turns, and its prompts counted twice in experiment mode. The scene's half (`agentFlowService.ts` clearing its events when told) comes with the Agent Flow round | `agentTraceReaders` |
| #1268 | Each `/code-xr` left about 4 MB on disk for ever; the log grew without limit | `leftovers` |
| #1278 | A closed scene went on watching the folder | `leftovers` |
| #1280 | A window undid the settings that another one had changed; the Tab waited for the analysis | `sceneLink`, `sceneRecord`, `host` |
| #1281 | Claude took the turns of another chat for its own | `agentDataTools` |
| #1283 | Claude Code refused to load the plugin's hooks: no Tab, no voice, no dialogs. It came with the cleanup (#1247), not with `feature/agent-kit` | `plugin` |
| #1296 | After `/clear` or `/resume` the scene lost the chat until Claude Code was started again | `voice` |
| #1297 | With Claude busy for more than 45 s the chat vanished from the scene, and what was said was lost | `voice` |
| #1298 | After Esc or a failure the scene waited ten minutes for an answer | `voice`, `agentVoice` |
| #1304 | After `/clear` Agent Flow stayed on the chat that was over | `followChat` |

#1283 and #1296-#1298 were found, and their fixes checked, in a real Claude Code 2.1.358 against a local stand-in for the model.

An independent review found seven cases that the first version of these fixes did not cover (a slow disk while two windows ask at once, settings put back by the window that has the scene, a busy process taken for a dead one, folders of a suspended window). They are fixed here too, each with its test.

### Numbers

| What | Before | After |
|---|---|---|
| Listing chats, 25 of Claude and 300 of Codex | 43-47 ms each time | 20 ms the first time, then 2-3 ms |
| Sibling chats offered | 1 of 25 | 25 of 25 |
| Transcript of 552 MB, 60,000 steps | not followed | followed, 2.3 s to open |
| Transcript of 151 MB, 20,000 steps | 0.9 s to open, 268 MB of memory | 1.2 s, 534 MB (see below) |
| Transcript of 138 MB, 20,000 steps, read in 1 MB parts (round 2) | 1.1 s to open, 496 MB of memory | 0.7 s, 466 MB |
| Left on disk by each `/code-xr` | 3.7-4 MB | 0 |

Measured on Linux, 4 cores, with generated transcripts.
