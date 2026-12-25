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
