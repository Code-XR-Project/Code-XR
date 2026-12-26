# IDE: area report

Story: #1254. Only `apps/ide` changed; the VS Code extension has none of these screens.

## Round 1

### Bugs fixed

| Issue | What the person saw | Test |
|---|---|---|
| #1271 | A deleted chat came back when its turn ended. An agent that was still starting kept running after its chat, window or folder was gone. Stop during the start was ignored | `chatLifecycle.test.ts` |
| #1273 | Two overlapping restarts left the editor without its extensions' features | `extensionHostRestart.test.ts` |
| #1273 | Scheduled agents went on watching a folder no longer open or trusted | `automations.test.ts` |
| #1273 | A scene opened in a window or folder that had not asked for it | `sceneOwner.test.ts` |
| #1273 | Agent Flow drew no floors or search hits for a chat in a git worktree | `agentFlowFeed.test.ts` |
| #1246 | The scene panel was empty instead of saying "Loading the scene…" | `sceneHeaderModel.test.ts` |
| #1277 | Saving a Latin-1 file destroyed its accents (editor, agents, review of changes, replace) | `textEncoding.test.ts`, `sessionChanges.test.ts`, Rust tests |
| #1282 | A chat message that could not be sent disappeared, with the queued ones after it | `chatSync.test.ts`; the queue, in a real browser |
| #1282 | Settings or shortcuts written over a file that could not be read; one of two folder settings lost | `settings.test.ts`, `userKeybindings.test.ts` |
| #1282 | An open file went back to its old line endings after changing on disk | `editorHygiene.test.ts`; Monaco's behaviour, in a real browser |
| #1282 | A breakpoint set while the program was starting was ignored | `debug.test.ts` |

Without an issue of their own: a program is not started when its window changed folder meanwhile, and the terminal panel no longer keeps the last output of closed terminals.

### Numbers

| What | Data | Before | After |
|---|---|---|---|
| Chat list, each refresh | 300 chats of 1 MB | ~1,400 ms | ~15 ms after the first |
| Chat sync, memory kept | 200 chats of 300 messages | +178 MB | none |
| Review the changes of a chat | 4,000 files, 15 kept | 5,857 ms | 368 ms |

Measured and left alone: a chat of 2,000 steps takes 28 ms for each frame while the agent writes (16 ms with 100 steps). `content-visibility` would save about 6 ms, but it moves the scroll position, so it is not worth it.

### Suspicions, not reproduced

- A file that is not UTF-8 still says "UTF-8" in the status bar.
- Comments in `settings.json` are lost when a setting is changed from the Settings view.

### Not verified in the cloud

Windows and macOS windows, a real headset and a real Claude Code account.

## Round 2

### Bugs fixed

| Issue | What the person saw | Test |
|---|---|---|
| #1329 | Undoing an agent's changes deleted a file the checkpoint had never saved: `.env` after the agent edited `.gitignore`, a big file that got smaller | `checkpoints.test.ts` |
| #1329 | One unreadable file, or an IDE killed in the middle of a snapshot, left the project without checkpoints | `checkpoints.test.ts` |
| #1312 | A command that prints without end (`yes`) kept printing after Ctrl+C | Rust tests; the real window |
| #1312 | An agent's command with a program left in the background looked busy until that program ended | `agentTerminals.test.ts` |
| #1312 | An event sent while a page was loading was lost; an old chat list could replace a newer one | Rust tests |
| #1312 | Reload Window kept the files of the old page open in the language servers | `tauriNativeUi.test.ts` |
| #1312 | On macOS, the chime of a finished chat stayed silent after a call | none: it needs a Mac |
| #1333 | A file changed on disk closed the Explorer's name box, and the name was lost; a folder clicked twice quickly listed its files twice | `syncChildren.test.ts`; a real browser, before and after |
| #1333 | A queued message being edited lost its text when the queue changed | a real browser, before and after |
| #1343 | A review comment being typed was lost when its tab was left or a turn ended | a real browser, before and after |

### Numbers

| What | Data | Before | After |
|---|---|---|---|
| Search (#1343) | 2,000 files, 20,000 matches | 60.7 s, frozen | 3.0 s |
| | 200 files, 1,000 matches | 509 ms | 170 ms |
| Prompt back after Ctrl+C | `yes` for 20 s, real window | 16,735 ms | 339 ms |
| Output of an agent's command | 100 MB | 2,325 ms of CPU | 436 ms |
| Command that leaves a program behind | the program lives 6 s | 6,007 ms | 256 ms |

### Read and found right

The agent protocol connection, Git, the extension host, language servers, search, the file watcher, scene and preview windows, review of changes, Source Control.

### Left as it is

- The shadow repositories of the checkpoints are never cleaned: deleting them is deleting a way back, so it is a decision for the maintainer.
- A regular expression that explodes on one file cannot be cancelled until that file ends.

## Round 3

### Bugs fixed

| Issue | What the person saw | Test |
|---|---|---|
| #1351 | Saving a file that had been deleted on disk failed with an error, with no way to write it back | a real browser, before and after |
| #1351 | Ctrl+S during an automatic save did nothing: what was typed meanwhile stayed unsaved | a real browser, before and after |
| #1351 | Text could be put back to the version on disk just after it was saved; closing a tab during a save showed an error | a real browser, before and after |
| #1352 | Stopping an agent while it waited for an answer left it waiting; "always allow" was forgotten within the turn | `agentsChat.test.ts` |
| #1352 | A chat renamed or deleted while the agent answered lost its new name, or came back | `agentsChat.test.ts` |
| #1353 | Automations lost runs that were due together, started themselves again after their own commit, or went silent behind a notification nobody closed | `automations.test.cjs`, `automations.test.ts` |
| #1358 | The form of a new MCP server lost everything typed when another server answered | a real browser, before and after |
| #1358 | Opening the changes of two files in a row left one comparison hidden under the other | a real browser, before and after |
| #1358 | Changing folder while the tabs were being restored mixed the tabs of both folders | none: read in the code, not reproduced |

### Numbers

| What | Data | Before | After |
|---|---|---|---|
| Problems panel, per change (#1356) | 4,000 problems, open | 330 ms | 35 ms |
| | 4,000 problems, closed | 63 ms | 17 ms |
| Usage summary (#1352) | 20,000 calls | 3,385 ms | 22 ms |
| Quick open, per key (#1359) | 50,000 files, "ser" | 300 ms | 58 ms |
| Source Control, per change (#1359) | 6,000 changes, open | 661 ms | 74 ms |
| | 6,000 changes, hidden | 308 ms | 30 ms |

Quick open gives the same results in the same order: the old and the new code were compared on 200,000 random paths and 150 random folders.

### Read and found right

Settings and keyboard shortcuts, connectors and model providers, the chats column and the board, automations view, the viewers, the debugger, the language client, the debug console, Git marks in the editor.

### Left as it is

- The box of the commit message is emptied after a commit, also if something was typed while it ran.
- Two automations that commit can start each other. The person sets them up, so it is noted and not changed.

## Round 4: VS Code extensions in the IDE

| Issue | Problem | Test |
|---|---|---|
| #1367 | Each file watcher of an extension read the whole project again, `node_modules` included; the first save of a file arrived as "created" | `folderWatch.test.ts` |
| #1367 | The programs an extension brings lost their execute permission on Linux and macOS | `extensions.test.ts` |
| #1367 | On Windows, removing or updating an extension in use failed half way | `extensions.test.ts`, with a deletion that fails |
| #1367 | A mistake in the extensions' settings file made the next change write over all of it; with two windows, an extension lost what it stored in the other | `extensionHost.test.ts` |
| #1367 | A command chosen while its extension was starting "did not exist", or never answered if the host ended | `extensionHost.test.ts`, `extensionHostRestart.test.ts` |
| #1368 | An answer that the editor did not need any more was never cancelled in the extension | `extensionLanguages.test.ts` |
| #1368 | Problems and "Go to definition" broke in files with `%` in their names | none: read in the code |
| #1368 | An extension's tree lost the keyboard focus on each refresh, and a slow old answer replaced a newer one | a real browser, before and after |
| #1368 | Output of the Node process that is not UTF-8 ended the reading of its log | a Rust test |

### Numbers

| What | Data | Before | After |
|---|---|---|---|
| Five file watchers of extensions (#1367) | 40,000 files | 1,650 ms blocked, 354 MB | 4 ms, 76 MB |
| A context key with a tree open (#1368) | 2,000 rows, 600 commands | 104 ms | 7 ms |

The watchers are ready about 0.4 s later in the background, with no pause over 11 ms.

### Left as it is

- `workspaceContains` looks through at most 20,000 entries at once when the folder opens.
- An unreadable file of an extension's secrets counts as empty.

## Round 5: a second reading

The changes of rounds 1 to 4 were read again as if somebody else had written them: nothing to correct. Then the parts that had only been read once were tried with a lot of data.

| Issue | What the person saw | Test |
|---|---|---|
| #1396 | A program that prints a lot froze the window while it was debugged | a real browser, before and after |
| #1396 | Accents and emoji broken in the output of a Node.js program | the real adapter with 4 MB of accents, before and after |
| #1396 | On Windows, breakpoints of an ES module ignored when its folder has a space or an accent | `debug.test.ts` |
| #1397 | In a PDF, scrolling back near a search result jumped to it | a real browser, before and after |
| #1403 | "Open in", "Fork" or undoing a change right after the answer said that the agent was still answering | `agentSessions.test.ts`, `ide-morning-chat-sync` |

| What | Data | Before | After |
|---|---|---|---|
| Debug Console (#1396) | 10,000 lines | 32.0 s, frozen | 0.14 s |
| | 30,000 lines | 354 s, frozen | 0.37 s |

## Round 6: Git, language servers, sign-in and installation of agents

| Issue | What the person saw | Test |
|---|---|---|
| #1411 | In a file that is not UTF-8, every line with an accent looked changed, and Revert wrote `�` over the accents | `scm.test.ts`, with a real git |
| #1411 | Blame called "uncommitted" the lines with accents of those files, and the first line of a file with a byte order mark | `scm.test.ts` |
| #1411 | On Windows, "Stage All" and "Unstage All" failed with some 500 files or more | `scm.test.ts`, 700 files |

Nothing to correct in the language servers, the local preview, or the sign-in and installation of agents.

## Round 7: explorer, MCP servers, local models, shortcuts and settings, sync of chats, tabs, notifications

| Issue | What the person saw | Test |
|---|---|---|
| #1413 | After a remote MCP server restarted, all its tools failed until it was refreshed by hand | `agentsMcp.test.ts`, with a real HTTP server |
| #1413 | A remote call whose answer was cut left the agent waiting 5 minutes | `agentsMcp.test.ts` |
| #1413 | What was saved or removed on one MCP server was undone when the command of another was approved | `agentsMcp.test.ts` |
| #1414 | Two folders opened in a row: the files of the first under the name of the second. A new file missing from the explorer | a real browser, before and after |
| #1414 | Stop did not end a command of a local model while its terminal was being opened | `localModels.test.ts` |
| #1414 | A message written in Claude Code while the IDE was reading its chats was not seen until the next one | `chatSync.test.ts` |
| #1416 | Renaming a file or folder moved its tabs to the end, back to line 1, and could change the active tab | a real browser, before and after |
| #1416 | The mark of where a tab is dropped stayed after moving it to the other group | a real browser, before and after |
| #1418 | Unsaved text of `keybindings.json` was lost without a question when the window closed or the folder changed, and Save All skipped it | a real browser, before and after |
| #1418 | The notification of a running task came back a moment after closing it | a real browser, before and after |
| #1418 | With more than 12 notifications, an extension waited for ever for the answer to one that had made room | a real browser, before and after |

Nothing to correct in the Settings and Keyboard Shortcuts editors, the Connectors page, the board of chats, the command palette, the terminal profiles, the catalog of agents, the store of keys or the translation of the agent protocol.

## Round 8: panel, terminals, outline, automations, set-up of Python, updates

| Issue | What the person saw | Test |
|---|---|---|
| #1420 | The outline of a file changed while its tab was closed was the old one; after setting Python up, it still asked to set it up | read in the code |
| #1421 | When a shell ended, another terminal took the keyboard while the person was typing in the editor | a real browser, before and after |
| #1422 | The last lines of the Output panel were shown twice when it was opened while something was writing | `output.test.ts` |
| #1422 | In Automations, the keyboard lost its button every 30 seconds | a real browser, before and after |
| #1423 | Pressing "Set up Python" while the IDE was already doing it by itself started again and deleted what was installed | `pythonEnvironment.test.ts` |

Nothing to correct in the tasks, the search, the Problems panel, the layout, the symbols and files of quick open, the notes and highlights of the scene, the checkpoints, the update check, the log files, or the folder trust.

## Round 9: the Code-XR view, extension trees and webviews, viewers, usage and budget

| Issue | What the person saw | Test |
|---|---|---|
| #1426 | Opening a server with the keyboard lost the focus, and so did every update of the servers and the analyses | a real browser, before and after |
| #1426 | A folder of an extension's tree that was closed during a refresh showed the old content when it was opened | a real browser, before and after |
| #1428 | The files of the analyses of every earlier run stayed on the disk for good: 4 MB a run for a small project, much more with the project evolution | `workspaceStorage.test.ts` |

`renderer/keepFocus.ts` is the one place that keeps the keyboard when a list is drawn again: use it in any list that follows live data.

Nothing to correct in the usage and budget, the context inspector, the image viewer, the webviews of extensions, the sync of open documents or the local preview. Apart from #1428, which another area pointed out, rounds 8 and 9 found only small faults, so the area is closed.

## After the area closed: the scenarios on the joined branch

| Issue | What the person saw | Test |
|---|---|---|
| #1506 | About one save in nine said that the file had changed on disk, when nobody had changed it, and Auto Save left it unsaved | `workspace.rs`, and the scenario `ide-overnight-robustness` |

The scenario had passed four times by luck. The modification time lost its last digit on the way back from the window (112,324 of 1,000,000 did; now none).
