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
| #1266 | Very long transcripts were not followed at all; a rewritten one repeated its turns, and its prompts counted twice in experiment mode. The scene's half came with the Agent Flow round (#1326) | `agentTraceReaders` |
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

A second independent review of those corrections proved four more cases, with the round 2 fixes below (#1334-#1337).

## Round 2: long chats, big repositories and what a second window does

| Issue | What the user saw | Test |
|---|---|---|
| #1310 | Chats of a project with a very long path, or written in another case (Windows), were not found | `agentTraceReaders` |
| #1314 | A failed analysis was told after 5 minutes and without its reason; one that took more than 5 minutes ended the server | `analysisFailure` |
| #1328 | In a repository with many files that Git does not follow, the first prompt waited past the hook's 10 s and copied all of them; `/code-xr turn` told old files as new | `turnSnapshots` |
| #1330 | The `focus` that `/code-xr hotspots` suggests did not find its file when two files share their name | `launcherCommands` |
| #1331 | `/clear` typed twice left Agent Flow on the chat that was over | `followChat` |
| #1332 | Closing Claude Code during a call left the scene, its files and its internet link behind | `lifecycle` |
| #1334 | After one refused write of `scene.json` (an antivirus on Windows) the project got a second scene | `projectScene` |
| #1335 | A setting typed while another window makes the scene never reached it | `sceneLink` |
| #1336 | `/clear` dropped without a word the sentences said in the scene | `voice` |
| #1337 | `/clear` during the analysis left the voice and Agent Flow with the chat that was over | `clearWhileMaking` |

A fresh independent review of round 2 proved eight cases that its first version did not cover or had made worse (the main ones: `turn` left out source files that Claude had edited, and a chat resumed in another window lost its scene). They are fixed here under the same issues, each with its test.

### Numbers

| What | Before | After |
|---|---|---|
| Listing chats, 25 of Claude and 300 of Codex | 43-47 ms each time | 20 ms the first time, then 2-3 ms |
| Sibling chats offered | 1 of 25 | 25 of 25 |
| Transcript of 552 MB, 60,000 steps | not followed | followed, 2.3 s to open |
| Transcript of 151 MB, 20,000 steps | 0.9 s to open, 268 MB of memory | 1.2 s, 534 MB (see below) |
| Transcript of 138 MB, 20,000 steps, read in 1 MB parts (round 2) | 1.1 s to open, 496 MB of memory | 0.8 s, 371 MB (with #1326) |
| First prompt with 400 files of 1 MB that Git does not follow | 11.8 s, 394 MB copied | 0.7 s, 20 MB |
| A failed analysis | told after 5 minutes | at once |
| Left on disk by each `/code-xr` | 3.7-4 MB | 0 |

Measured on Linux, 4 cores, with generated transcripts.

Where the memory of a long chat goes: the events of the 20,000 steps hold 16 MB, and the reader alone went from a peak of 296 MB to 180 MB with parts of 1 MB. The rest is `agentFlowService` building the whole Agent Flow dataset again for each new event (about 450 ms each time in a chat of that size). That is in the Agent Flow area, which has the profile.

Measured and left as they are: the prompt hook (0.1-0.25 s with 1,000 to 20,000 files; the first one with 4,000 files outside Git, 1.9 s) and the Tab in a project of 20,000 files (4-7 ms per key).

## Round 3: real analyses and many of everything

| Issue | What the user saw | Test |
|---|---|---|
| #1344 | Files with accents in their name never had recent commits: no light in the city, and `hotspots` ranked them too low | `backend/tests/heat_metric` |

Tried with real runs, without a new failure:

- Every command on projects with spaces, accents, `#`, `[ ]` and `&` in their path, an empty one, one without source code, a worktree, a subfolder, a linked folder, and one with broken, huge and looping files.
- 20 idle windows on one project: ready in 1.4 s, 85 MB and 0.6 % of a core each, all closed in 41 ms.
- `/code-xr clean-chats` with 3,000 chats: 0.5 s to count them, 1.2 s to delete them. The other 400 projects were not touched.

A fourth independent review, of the corrections of round 2, proved five rare cases (among them: `turn` told left-out files as changed when they were only added to `.gitignore`, and `/clear` twice while Agent Flow comes up left the scene on the chat that was over). Fixed under #1328, #1331, #1336 and #1337, each with its test. The full test suite found one more before it was pushed: a chat read from its end lost the first line added after it (#1266).

## Round 4: first use, damaged files and load

| Issue | What the user saw | Test |
|---|---|---|
| #1354 | Closing Claude Code while the Python environment was being created left it half made for ever: every analysis ran without its packages, and nothing said so | `mcp` |
| #1355 | Of two answers told to the scene at the same moment, only one arrived | `agentVoice` |

Tried without a new failure:

- This repository (2,424 files): scene in 45 s; each question of Claude's tools 1-20 ms, with odd arguments too; `hotspots` 0.24 s.
- Four projects at once with files edited, renamed, deleted and created: a change reaches the answers in 0.25-0.4 s, and the counts are right at the end.
- Six chats that listen at once, 120 sentences: all taken once and answered, 0.4 s each.
- Each of the 13 files that `/code-xr` keeps, emptied or filled with eight kinds of rubbish: every command goes on working.
- Two projects that create the Python environment at the same moment.
- `/code-xr config` with values out of range, unknown or written in another case.

A fifth independent review, of round 4, proved four cases, fixed under the same issues: `/clear` and `/resume` back while the scene switches could stop the server for good (nearly impossible to meet, but severe), `turn` told ignored build output as changed, a log that grows was copied whole at each prompt (300 MB: 9 s and 287 MB before, 0.15 s and 1 MB now), and new files beyond 10,000 were missing from the second `turn`.

## Round 5: old chats, odd repositories and long sessions

| Issue | What the user saw | Test |
|---|---|---|
| #1366 | `/code-xr` in an old chat that was resumed opened the scene on another chat, when the project had more than 25 newer ones | `agentTraceReaders`, `followChat` |

Tried without a new failure:

- `/code-xr turn` in 17 kinds of repository: without commits, SHA-256, shallow, sparse, worktree, submodule, separate Git folder, in the middle of a merge, index version 4, split index, `autocrlf`, filters.
- Malformed, empty, very long and cut messages to the MCP server; every command of `codexr` from a terminal; Ctrl+C.
- A full disk: each command says so and works again once there is space.
- 637 prompts in 80 s with the scene open: 62 ms each at the median, memory from 177 to 290 MB (it holds the chat's history), 12 MB on disk.
- A real Claude Code 2.1.358 with a cut-short set-up: it asks again, analyses, takes sentences before and after `/clear`, and `/code-xr` commands make no model request.

An independent review of round 5 proved four cases with files over 2 MB in `turn` (#1328), fixed: none was kept for a chat that started in the middle of a merge with one in conflict, or after a folder became a file; one written again unchanged was told as changed; and in a project that is a subfolder of its repository they were still copied (40 files of 10 MB: 12.2 s and 400 MB before, 0.13 s and 18 KB now).

## Round 6: a real two-hour chat, a real Codex and a real Gemini

Codex 0.180 and the Gemini CLI 0.74 ran against a local stand-in of their model.

| Issue | What the user saw | Test |
|---|---|---|
| #1370 | Agent Flow left out the `cd` of a shell line: buildings in the wrong folder or of files outside the project, and wrong names for Claude. In a real chat, 72 of the 96 files of its turn were wrong; now none | `agentFlowCore` |
| #1372 | The commands of a line had no order: `mv Foo.ts tmp.ts && mv tmp.ts foo.ts` left `tmp.ts` standing (found by the Agent Flow audit) | `agentFlowCore` |
| #1371 | A project opened through a link had no chats (found by the Agent Flow audit) | `agentTraceReaders` |
| #1379 | `/prompts:code-xr` no longer exists in Codex: nothing could be started from it. The command is `$code-xr` now | `manifests` |
| #1380 | Codex chats had false turns and no MCP planets, and a sub-agent could take the place of the chat | `agentTraceReaders` |

Tried without a new failure:

- Gemini: the extension is linked, `/code-xr` analyses, opens and stops.
- Codex and Claude Code on one project: they share the scene, each `/code-xr` brings it to its own chat, and each is told when the turns are of the other one.
- `/code-xr` from the installed plugin (marketplace and install, not `--plugin-dir`): Tab completion, scene and `/exit`, 0 model requests, no process left.

An independent review of round 6 proved five cases of a line of shell commands (variables, `~`, loops, one file by several names), fixed under #1370 and #1372.

## Round 7: what the shell lines of real chats look like

| Issue | What the user saw | Test |
|---|---|---|
| #1370, #1372 | Folders written with variables, `~` and loops were not followed; a line of 6,000 commands took 20 s (0.1 s now), one of 3,000 `git mv` 45 s (0.12 s now), and `R=$R$R` in a row threw (never in a release: both were in the first version of the correction) | `agentFlowCore` |
| #1391 | When a background task ended and Claude only answered with words, that was one more turn, empty | `agentTraceReaders` |
| #1392 | A chat followed before its first prompt never got its name | `agentTraceReaders`, `followChat` |

An independent review proved ten cases (temporary files, reads lost by a write to the temporary folder, `git restore --staged`, `git checkout -b`, variables with two values and the numbers above), all fixed with their tests.

## Round 8: exports, `/clear` and changes of branch

| Issue | What the user saw | Test |
|---|---|---|
| #1393 | A scene exported into the project came up as 31 buildings of the city | `directorySnapshotRuntime`, `test_directory_scan_utils` |
| #1392 | After `/clear`, the chat was called "/clear" for ever | `agentTraceReaders` |
| #1395 | `/code-xr status` said the number of files from launch, also after a change of branch | `sceneRecord` |

A change of branch 100 commits back with the scene open (2,469 files to 2,371): the city follows in 14 s and has no building of a file that is gone.

Two independent reviews of round 8 proved fourteen cases of a line of shell commands (a file made and removed by the same line, a variable used again, PowerShell blocks, `> /dev/null`, a file the session made before the scene was opened), fixed under #1370 and #1372 with their tests.

## Rounds 9 and 10: the real scene in a real browser

The real server and a real Chromium, with chats written as Claude Code writes them. No new failure in either round. Tried:

- The 27 settings, the 8 charts, `/clear`, folders made and removed, `refresh`, reload, `focus`, `stop` and opening again.
- A guest over the local network: joins, follows, is out after `share off`, and the old link is refused.
- Talking to the chat from the scene: sent, working messages, answers, after `/clear`, and with no chat.
- A burst of 4,000 steps, and a real chat of 24 MB (892 steps, 957 files, 4 of them inexact).
- `/code-xr` updated or removed while its scene is open; Node 20, 22 and 24; an exported scene.
- Two projects at once, each with its page: nothing crosses. After a server is killed, the open page comes back by itself when `/code-xr` is typed again.

## Seen and not fixed

- Two `codexr analyze` or `serve` from two terminals on one project make two scenes; `codexr stop` and `status` know only the last one. The first ends with Ctrl+C.
- With four windows starting at once after a crash and a slow disk, 4 of 158 tries made two scenes; none with two or three windows.
- Codex chats older than about 60 days with activity are not listed.
- Right after `/clear`, the scene shows "/clear" as the name of the chat until its first message.
- `get_agent_turns` can miss what was written in the last second or two: Agent Flow reads the chat every 0.9 s.
- A file removed by one command and brought back by `git checkout` in the next one stays without its building until it is written again: the reader of a line does not know the earlier ones.
- `Set-Content a.ts,b.ts` gives only the first file, and a variable given a second value inside a second `( … )` is not followed.
- What the sub-agents of Codex do is not drawn: each has a chat file of its own.

## For the maintainer to decide

- The Gemini CLI keeps its chats now (`~/.gemini/tmp/<project>/chats/*.jsonl`), so Agent Flow could follow them. That is a new feature.
- `/code-xr stop` ends the server of a suspended window (Ctrl+Z) after 10 s. It could leave it and only free the place.
- `/code-xr stop` during an analysis waits for it to end. It could cancel it.
- A `claude -p` run listens to the scene too, so a sentence can go to it.
- A `.css`, `.scss`, `.jsx`… file edited with the scene open gets a building without metrics, which goes away with `/code-xr refresh`: the watcher takes ten extensions that the analysis does not. `watcherExtensionContract.test.cjs` keeps that difference on purpose "until 1.3.0", so it is time to choose: measure them always, or never.

## Not verified here

Windows by hand (only GitHub's Windows jobs), a real microphone, a headset, and Codex and Gemini with a real account (only with a local stand-in of the model).

## Manual tests

1. On Windows, two Claude Code windows in one project: `/code-xr` in both at once. One scene opens and both answer.
2. With the scene open, `/clear`, then speak from the scene. The new chat answers.
3. `/code-xr stop`, then close Claude Code. No `node` or `python` process of Code-XR is left.
