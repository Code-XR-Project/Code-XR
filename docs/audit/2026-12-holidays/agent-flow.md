# Agent Flow and the XR scene: area report

Story: #1251. Code: `core/agent-flow`, the Agent Flow runtime, the common scene runtime, the video call and its chat panel. The three hosts (VS Code, the IDE, `/code-xr`) use the same code.

## Round 1

### Bugs fixed

| Issue | What the person saw | Test |
|---|---|---|
| #1284 | In a project over 900 files almost every building changed place in each live update | `agentFlowRobustness.test.cjs` |
| #1285 | A commit message with `rm x` in it demolished `x`; commands inside `bash -lc` were missed | `agentFlowRobustness.test.cjs` |
| #1286 | A rejected write or delete still changed the city | `agentFlowRobustness.test.cjs` |
| #1287 | Turns nobody asked for; Escape left the turn open | `agentFlowRobustness.test.cjs` |
| #1288 | Wrong file, lines or result on a step; removed folders kept their buildings | `agentFlowRobustness.test.cjs` |
| #1290 | LIVE for ever; an endless "loading" after an error; a guest could read a piece of a command as a file name | `agentFlowRobustness.test.cjs` |
| #1291 | The playhead moved to another step, did not play the last ones or waited real minutes | `agentFlowRuntime.test.cjs`, harness `--live` |
| #1292 | Old texts on the table, missing floors, marks, UFOs and bays; green tower after a failed run | harness `--live` |
| #1293 | The chat panel jumped, stopped following or said "is working" for minutes | `agentChatRuntime.test.cjs`, `commonSceneHelpers.test.cjs` |
| #1294 | Text cut off, out of its box or out of order in the chat panel | `agentChatRuntime.test.cjs` |
| #1295 | Old numbers in an open card, "Failed to fetch" over a good scene, "Note added" missing | `drillDownRuntime.test.cjs`, `modeShell.test.cjs`, `sceneNotesRuntime.test.cjs` |

Two reviewers who had not written the fixes read them again and reproduced 19 more bugs, some old and some new. 17 are fixed here; two belong to the chat readers (#1266).

### Numbers

| What (#1289) | Data | Before | After |
|---|---|---|---|
| One live update, Node | 1,000 files, 2,000 steps | 74 ms | 47 ms |
| | 5,000 files, 10,000 steps | 393 ms | 172 ms |
| | 5,000 files, 20,000 steps | 729 ms | 293 ms |
| One live update, browser (median) | 900 buildings, 2,000 steps | 69 ms | 49 ms |
| | 900 buildings, 10,000 steps | 187 ms | 83 ms |
| Buildings that move in one update | 2,000 files | about 880 of 900 | none |

To repeat the first three: `node test/runners/run-agent-flow-update-bench.cjs` in `apps/vscode-extension`, with `OUT` for another checkout. The results are the same dataset: 6,775 random sessions give the same output before and after the change.

After a slow update the next one waits four times what the last one took, so a very long session never keeps the machine busy.

Measured and left alone: memory of the page (28 to 36 MB, flat over 50 updates), a seek (15 ms) and a frame while it plays (11 ms, 95th percentile) with 10,000 steps.

## Round 2

Two auditors who had not seen round 1 looked at the exports, the guest and replay privacy, the function floors, the card of a turn, sessions with one, two and many pages, the recorder and the video call: 32 bugs reproduced, 31 fixed; the other one is a question below.

| Issue | What the person saw | Test |
|---|---|---|
| #1346 | Wrong numbers in the metrics export and in the card of a turn: waits, tests, lines, moves, times of an IDE chat opened again | `agentFlowNumbers.test.cjs`, `agentFlowFeed.test.ts` (IDE) |
| #1347 | A guest read a piece of a command in a permission; a replay "without paths" kept those after `>`, `&`, `-I` | `agentFlowNumbers.test.cjs`, `agentFlowReplay.test.cjs` |
| #1348 | The wrong function floor after a patch that inserts lines: 439 of 8,859 lines in random patches, now 0 | `agentFlowFloors.test.cjs` |
| #1349 | On a slow link a live session did not refresh until the agent stopped; a closed one came back; stale marks and messages; no video call after one failed download | `agentFlowSceneState.test.cjs`, `agentCallRuntime.test.cjs` |
| #1350 | A hidden tab or a page being recorded moved the replay of the others | `sharedInteractions.test.cjs`, `agentFlowSceneState.test.cjs`, `agentFlowReplay.test.cjs` |

The static server also gave files of a folder beside the served one when its name starts the same; the sharing area fixed it in its own round, and `staticAssets.test.cjs` stays as a second check.

A reviewer who had not written the fixes reproduced 16 more cases, new or old, in the same places. 14 are fixed; the other two are the limits below (an edit made while an analysis runs, and a copy next to a removal in one line).

The live update costs the same as after round 1 (317 ms and 313 ms with 5,000 files and 20,000 steps).

## Round 3

Three auditors looked at the common scene, the hands, the voice, the sessions of other agents and the cost of each frame: 17 bugs reproduced. Nine are fixed here. Two of the agents area, one of the analysis area and four of the sharing area went to their threads, and the agents area had already fixed the other one.

| Issue | What the person saw | Test |
|---|---|---|
| #1387 | A live update turned the carried or pinned function into another one; with the accordion open, a drop landed in the wrong gap | `run-agent-flow-harness.cjs --live`, `sceneHighlight.test.cjs` |
| #1388 | Enter on Cancel sent the text, and so did the Enter of a Japanese keyboard; a note marked every file with the same ending | `textBox.test.cjs`, `sceneNotesRuntime.test.cjs` |
| #1389 | Shell steps of agents over ACP: wrong files with a space or another folder, a search with no results as a failure, steps out of order after a clock change | `agentFlowNumbers.test.cjs`, `agentFlowFeed.test.ts` (IDE) |

What a frame costs, with 900 buildings (milliseconds of script, headless browser; median, short session of 300 steps / long one of 20,000 steps and 40 agents):

| | 300 steps | 20,000 steps |
|---|---|---|
| Still | 2.9 | 3.3 |
| Accordion open | 3.1 | 3.8 |
| Playing at x1 | 5.5 | 7.7 |
| Playing at x8 | 8.5 to 10.7 | 10.1 to 10.3 |
| One live update | 27 to 70 | 87 to 174 |
| Memory | 18 to 20 MB | 32 to 42 MB |

The length of the session hardly changes it and nothing leaks after opening and closing sessions, so nothing was rewritten. A headset has about 11 ms for each frame at 90 Hz: x8 with 900 buildings may go over it there (an estimate, not measured).

A reviewer who had not written the fixes found nine more cases around them; six are fixed (renames of two files in one command, a chat of the IDE opened again, two functions of the same name when the city is built again, a carried function put back without a word, frames after a seek, paths after a flag). The ones about shell commands came later, in #1412.

## Round 4

One auditor looked at changing analysis while something loads (17 random rounds with two pages), the video call with people who join and leave, what stays drawn when hidden, and replays of odd sessions (no turns, no files, one step, 40 agents, a removed project folder). Eight bugs, none that crashes or loses data. Two went to the analysis thread (a late comparison takes the panel of the next analysis; a commit under the title of another) and two to the sharing thread (nested lists read aloud; the call stays folded). #1402 has the other four:

| What the person saw | Test |
|---|---|
| Back from another analysis, Agent Flow was before the first step | `run-agent-flow-harness.cjs --live` |
| With two pages, "this file" in the chat was the one clicked on the other page | `scenePreferences.test.cjs` |
| "Reduce motion" did not stop the hops on a slow page | `renderBudgetRuntime.test.cjs` |
| The X of a closed turn card took clicks | `run-agent-flow-harness.cjs --live` |

Suspicions of earlier rounds settled here: the panels come back after the Director, a hover card follows its building, entering VR in the middle of a camera flight is harmless, and every host sends whole preferences.

## Round 5

One auditor compared the replay with a simulated disk in 1,500 random sessions, looked at very long sessions, and read round 4 again (no defect in it). The bugs that do not depend on the shell classifier are in #1409:

| What the person saw | Test |
|---|---|
| A file that the agent looked for before writing it, or whose first write was refused, stood in the city from the start | `agentFlowTimeline.test.cjs` |
| A file moved and then edited arrived almost empty and grew; moved and removed, it had 0 lines | `agentFlowTimeline.test.cjs` |
| A permission wait marked the building as touched | `agentFlowTimeline.test.cjs` |
| 60 turns on one file: a tower of rings of 1.03 m over a building of 0.16 m (now 0.19 m) | `agentFlowTimeline.test.cjs` |
| The names T1, T2... over each other from about 40 turns, and no turn to click from about 88 | `agentFlowTimeline.test.cjs` |
| "Demolition" for a renamed file; the step on the card of an MCP server one behind the counter | `agentFlowDirector.test.cjs` |

After #1369 came in, the ones that needed the shell classifier (#1412), all in `agentFlowTimeline.test.cjs`:

- `rm -rf src`, `git rm -r src`, `mv src source` and `rm Makefile` changed nothing in the city. A name without a dot or a slash now counts when it is a file or a folder of the project, so `rm -rf build` is still no edit.
- A file created in the same line, or patch, as another one that goes away was told as a move. Now a move is what the command or the patch says, or the same name in another folder.
- What `git checkout` and `git restore` bring back stands again.
- A build that fails with 1 before a `grep` is a failure, not a search with no results.

An independent reviewer then ran 400 random command lines on real folders and compared. The first version of #1412 judged a line as a whole, and that failed when it did two things to the same folder: `rm -rf docs && mkdir docs && cat > docs/m.md` lost the file, `rm -rf lib && mv src lib` put `src` inside a folder that was gone, `mv -t lib a.ts` emptied `lib`. It was rewritten: each command is now done, one after the other, on the files that stand at that moment (`agentFlowTree.ts`), and Git remembers what it was told of each file. The new cases are three tests of `agentFlowTimeline.test.cjs`.

| | Before #1412 | First version | Now |
|---|---|---|---|
| Random lines on real folders with a wrong result (of 400) | not measured | not measured | 5 |
| A line of 200 KB full of the word `git` | 36 ms | 10.8 s | 0.09 s |
| 5,000 steps `rm -rf dist`, 20,000 files | 0.29 s | 2.3 s | 0.5 s |
| 20,000 `mv` steps | 1.5 s | 2.6 s | 2.5 s |

The five that remain need what no transcript says: whether Git knew a file, whether an empty folder is there, or that a `cp` failed without a word.

The same review found an older bug: a moved file counted as lines removed in the session's total (100 lines moved read −100; moved, 30 added and moved again read +60). Now a move takes its lines along. In 1,500 random sessions 37 files had a wrong count, and now none has.

In the random sessions, the only sizes that still differ from the disk are those of files moved in from outside the project, whose size nobody measured.

## Round 6

One auditor looked at names with odd characters, projects of one file or none, the controller, toggles, pinned cards, the rhythm of the replay and the three hosts. Four bugs; #1419 has three:

| What the person saw | Test |
|---|---|
| Files in the root folder of the project were drawn as "outside the analysis" (colour, plate and card); a project without folders, all of it | `agentFlowTimeline.test.cjs` |
| In real time, a speed button pressed in a pause started the pause again | `agentFlowRuntime.test.cjs` |
| "Waiting for the agent" was covered by the buildings | looked at in the browser |

A replay file saved before this has no mark for the files outside, so it keeps the old colours.

## Round 7

A second reviewer ran 9,000 more random sessions on the rewrite of #1412, and an auditor looked at the metrics export, replay files, long and odd sessions, leaks, long names and a fake headset. The auditor found four bugs, all in #1434:

| What the person saw | Test |
|---|---|
| Tests left in the background counted as passed at once, also when they failed later (Claude Code, Codex, ACP) | `agentFlowUnfinished.test.cjs` |
| A turn cut short by a usage limit or a closed terminal lasted until the next prompt: 4 seconds read as 5 hours, in the exported metrics too | `agentFlowUnfinished.test.cjs` |
| With a replay file open, "Export metrics" in the controller exported the shared session | `agentFlowRuntime.test.cjs` |
| In Codex, a `!command` of the person opened a turn | `agentFlowUnfinished.test.cjs` |

The notices of Claude Code were checked with a real transcript. Those of the terminals of Codex come from its source, not from a real session. Metrics exported before this may have such results and times: export those sessions again before using them.

Measured with nothing to report: 50 times out of and into the mode and 64 changes of session keep geometries, textures and objects flat; ten starts and ends of a headset session (a simulated device) leave the camera and the playback as they were.

The reviewer found cases of #1412 that were still wrong, fixed with tests in `agentFlowTimeline.test.cjs`: `mv a.ts ..` lost the file, also with a root behind a link; `npm test && git mv src core` moved the folder although the tests had failed; a folder removed and generated again before the analysis stayed gone; `git restore --staged` and `git reset` did not count; lines of a restored file were lost when it moved. Patterns (`rm -rf src/*`, `mv src/*.ts lib/`) are now followed too. Of the 400 random lines on real folders, 4 differ; in 350 longer sessions that also start from other folders, 15, nearly all with files moved in from outside the project or a command that removes its own folder.

## Round 8

A fresh reviewer went through round 7 and counted the exported metrics again by hand, on a real session of 1,500 steps with 17 sub-agents and on made-up ones of the three sources. Steps, calls, reads, writes, waits, revisits and lines were right. Two numbers were not:

| What the export said | Issue | Test |
|---|---|---|
| Tests run through a pipe (`npm test \| tail`) or followed by `;` always passed: the exit code is that of the last command | #1438 | `agentFlowTestResults.test.cjs` |
| A session closed in the middle of its last turn had no active time and no duration for that turn | #1438 | `agentFlowTestResults.test.cjs` |

In that real session the tests exported as passed go from 93 of 95 runs to 38 of 82: 31 failed, 12 say `unknown`, one was still running, and 13 were `compile-tests`, which runs no test. The result is read from the summary of the runner; an output that quotes the summary of another run can still mislead it.

Smaller ones, fixed in the same place: notices between messages moved the start of the next steps (its pauses add up to 2 % less now), the exit code of a failed command of Claude Code was empty, and a server that the agent stops counted as a failure. #1439: a folder renamed before the analysis was also drawn inside itself.

Every export made before this should be made again before using its test results.

The acceptance run of GitHub found a regression of round 7: a file removed by its name (`git rm a.ts`, `git mv`, a patch) before the analysis was drawn as never removed when the analysis still had it. Only what goes with its folder is now taken as made again. The same run showed a check of the IDE that read the log before the extension had finished starting; it waits for it now.

## Round 9

Another fresh reviewer tried to break round 8 with real runs of node, Go and Cargo, 3,000 random sessions that move folders, and outputs of 10 MB. No crash, no loss and nothing private in the guest's view. What it found is fixed under #1438 and #1439, with tests in `agentFlowTestResults.test.cjs`:

| What was read | Now |
|---|---|
| A piped `node --test` with cancelled tests, a `go test ./...` cut to its last lines or a Cargo target that failed: passed | failed |
| `npm test > a.log; grep "not ok" a.log` with nothing to find: failed | the result the tests printed, or `unknown` |
| A session closed mid-turn: the session lasted less than its only turn | the same time in both |
| A background test that was stopped: running for ever | `unknown` |

An output with thousands of blank lines took a time that grew with its square (40,000 lines, 16 s); 200,000 lines now take less than 2 s with the whole session.

## Round 10

A reviewer compared the scene with the data of 20 real transcripts (1,696 steps, no difference), acted at random on four live sessions of 150 steps (the end is what a fresh opening shows) and measured 2,000 files with 5,000 steps: a jump takes 17 to 22 ms, a live update 64 to 113 ms, and the memory is flat after 30 updates. Found, all in #1442:

| What the person saw | Test |
|---|---|
| `npm test && npm run lint` with a failed lint, or `npm run build && npm test` with a failed build, counted as failed tests | `agentFlowTestResults.test.cjs` |
| A turn card opened by hand closed when a new file came in a live session, and gave way to the card of the turn that ended | `run-agent-flow-harness.cjs --live` |
| The "Turns" row of a building card was cut with no count | looked at in the code |

## Round 11, the last one

A reviewer checked the fixes of round 10 and drove the code common to all analyses on the real server, with a demo of 110 files and one or two pages: 26 rounds of random actions by two people always ended with both pages on the same analysis, chart, fields, cards and pins, and 32 round trips between analyses left geometries, textures and entities flat. `--director`, `--pointing`, `--live`, mode-cycle, panel-placement, containment and immersive pass. **Nothing important was found.** Three small faults were fixed:

| What the person saw | Test |
|---|---|
| Picking an analysis flashed the one before for 0.2 s, and its data was asked for twice (#1448) | `analysisRefreshCoordinator.test.cjs` |
| After a reload, or for a guest who joined, during another analysis, a Bars chart 42 m wide on going back to the classic one (#1448) | `analysisModeLifecycleContract.test.cjs` |
| `source .venv/bin/activate && pytest` and `mkdir x && npm test` that failed gave `unknown` where the exit code is enough (#1442) | `agentFlowTestResults.test.cjs` |

After the fix the same scripts show one change of analysis and no chart over 7.5 m, for the guest and for the page that reloads.

With round 10 finding small things except one number, and round 11 nothing important, the area is closed.

## Open points of all rounds

### Suspicions, not reproduced

- The panels of the main virtual screen are never released; nothing in the product destroys that screen.
- A mouse wheel that sends very small steps (some on macOS) moves the chat and people panels less for each notch.
- A process id that another program takes over keeps LIVE on.
- `touch` or `cp` over a file that exists, as the first thing done to it, marks it as created.
- An edit made while a slow analysis runs may be counted twice in the session's change of lines (seen with made-up times only).
- After `@`, a replay without paths hides only the usual folders of a system: `file@/data/me/x` stays, because `@/components/x` is an import.
- The log of a group of tests (`{ npm test; npm run lint; } | tee a.log`) counts as an edit of that file.
- A test that a sub-agent leaves in the background may stay without a result: its end is told to the main chat.
- When a line fails, what comes after a command that can fail is taken as not run: in `grep x a && rm a && npm test`, if the tests fail, `a` stays in the city.
- Playwright, RSpec, PHPUnit, Maven, Gradle and the newer format of .NET say `unknown` through a pipe: their summaries are not read. Those of Jest, Vitest, Mocha, pytest and .NET were tested as text, not with real runs.
- When a script runs two tools (`node --test && other`) and the second fails without a word, a piped run reads as passed.
- What runs only under a condition (`[ -d x ] && rm -rf src; true`, `a || b`) is taken as run, and `find -delete`, `xargs rm`, `git clean` and loops over a variable are not followed.
- `mv src lib/` or `cp -r src lib/`, when no file of `lib` was ever seen, is read as going inside `lib`.
- `mv new.ts a.ts` over a measured file does not subtract the lines it replaces until the next analysis.
- `git reset --hard` and `git stash` bring back or take away files that no command names: the city does not follow them.
- A transcript replaced by a longer, different one, or emptied, keeps what was read before; a server that restarts counts its revisions from 1.
- The blast radius draws 160 arcs at most (six edited files with 40 dependents each need 240), and nothing says that some are missing.
- The card of the hangar lists eight sub-agents at most, without a count of the rest.
- An open "move function" card may go without a word when a live update moves the city.
- A finished session whose only download fails is not asked for again until the room changes.
- Two people within about 0.15 s: one opens "Analyses" while the other picks one, and both pages end on the selector (5 of 54 tries, reproduced).
- One uncaught A-Frame error (`updateConfig` of an animation) in a random run of two pages, with no visible effect.

### Not verified in the cloud

- A headset, a real graphics card, a real microphone and a recording that the browser refuses.
- The colours and sizes were looked at only in screenshots of a headless browser.

### Decisions for the maintainer

- Pause at the live end does not hold: when the agent does something new, the timeline goes on. A comment in the code says it is on purpose. To stay, switch Follow live off.
- A function added later to a file that the agent created stands from the first step of that file (on purpose, see `floors.md`), but the card of the later turn does not count it as added.
- A recording that fails half way saves nothing; what was recorded until then could be kept.

### Manual tests worth doing

1. Follow a real chat for some minutes: reject one edit, press Escape once, run a test that fails.
2. Read a long answer in the chat panel of the call, with the wheel and with the controller.
3. With a headset: open Agent Flow with a chat that launches several sub-agents, and look at the hangar.
