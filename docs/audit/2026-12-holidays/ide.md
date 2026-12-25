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

- A command that prints without end in the terminal (`yes`) has no brake between the Rust core and the page, so memory may grow. It needs the real window to measure it.
- The shadow repositories of the checkpoints are never cleaned.
- A file that is not UTF-8 still says "UTF-8" in the status bar.
- Comments in `settings.json` are lost when a setting is changed from the Settings view.

### Not verified in the cloud

Windows and macOS windows, a real headset and a real Claude Code account.
