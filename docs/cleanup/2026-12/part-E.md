# Part E: the IDE

Story #1244, epic #1239. Branch `claude/project-thread-8pk5we`, from `6f11d9c19`. Findings are the ones of [audit-ide.md](audit-ide.md). No feature was removed and no command id, setting, stored key or IPC channel changed. The only messages that change are the ones of IDE-B3.

## Done

| Finding | What changed |
|---|---|
| IDE-13 | CSS no view uses: 35 lines. |
| IDE-14 | Twelve exports with no reference at all. The others stay: their tests use them. |
| IDE-16 | Comments and README that still described the first desktop shell. |
| IDE-1 | The Node implementation of the 26 channels the Rust core answers: terminal, search, watcher, recent folders and file operations. First, new Rust tests for what the deleted Node tests pinned. `node-pty` is no longer kept out of the sidecar bundle. |
| IDE-2 | One `errorText`, in `shared/errorText.ts`. |
| IDE-6 | `ipc.ts` goes from 624 to 220 lines: its handlers live with their domain (`analysisIpc.ts`, `sceneMessages.ts`, `settingsIpc.ts`, `workspaceIpc.ts`, `previewIpc.ts`), services go in by name, and there is one `broadcast` and one handler type. First, 54 tests that pin where each channel goes. |
| IDE-4 | Unused members of the desktop seam (`tauriHost.ts`), among them a `window.create` request the Rust core never had. |
| IDE-12 | One copy of `isRecord`/`asRecord` (there were ten), `baseName`, `formatSize`, `trustedWorkspace`, "create a config file from its template", and `errorText` in 88 more places. |
| IDE-8 | `renderer/ui/buttons.ts` for the buttons twelve views built on their own. |
| IDE-5 | `agentSessionService.ts` goes from 3,756 to 1,990 lines. It is still the one class the callers and tests use; it hands over to `agentAccounts.ts`, `chatWorktrees.ts`, `chatReview.ts`, `chatMessages.ts`, `toolDecisions.ts`, `remoteControl.ts`, `chatElsewhere.ts` and `chatToolSync.ts`. Installing and removing an agent were the same thirty lines twice; they got tests and became one. |
| IDE-9 | `chatView.ts` goes from 1,645 to 979 lines: `transcriptItems.ts`, `chatHeader.ts` and `composerImages.ts`. |

## Bugs fixed, each in its own commit with a test

- **IDE-B1.** `tasks.json` and `launch.json` lost a comma before `]` or `}` inside a string.
- **IDE-B2 (with IDE-3).** `settings.json` and `keybindings.json` with a comment after the last comma did not load.
- **IDE-B3.** A refused call showed "Error invoking remote method 'channel'..." in some views. It shows the reason.
- One flaky test of the MCP state files waited 5 ms; it waits for the write to start.

## Left, and why

- **IDE-B4**, recorded, not fixed. Read in the code, not reproduced in the window: after Reload Window the URL is the same, so `did-navigate` is not raised and the language servers keep running. The effect looks small, because a document opened again is sent again; a file that was open and is not reopened stays open in its server. Raising the event where the sidecar hears of the load could be worse: that is when the page has finished loading and may already have opened its documents, and stopping the servers then would drop them. A good fix needs the Rust core to tell the sidecar when a load starts (`host.rs`, `PageLoadEvent::Started`).
- `lspHost.ts` and `agentSessionsRuntime.ts` listen for `render-process-gone`, and nothing in `src-tauri` raises it. Harmless; it goes with the same decision.
- **IDE-12, copies that are not copies:** `viewerModel.formatBytes` (never rounds, stops at MB), the three `withTimeout` (another result on timeout), the three version compares (they parse differently), `findOnPath` in `lspServers.ts` (only `.exe` on Windows, skips relative PATH entries), `paletteModel.baseName` (only `/`), `acpMapping.errorMessage` (also reads the message of plain objects).
- **IDE-8:** button factories that differ (`sessionsView`, the debug toolbar, terminal search, scene panel, preview tab, keybindings and settings editors): other classes, or another click behaviour.
- **IDE-9:** the composer stays in `chatView.ts`. Queue, sending, Escape and scroll share the state of the view, and splitting them would only move it around.
- **IDE-12, last item:** the repeated blocks of `changesView`, `agentSetup` and `scenePanel`. Similar markup, no shared rule.
- About 70 places show `String(error)`, so a message can still start with "Error: ". Changing them changes what a person reads; it was not in the finding.
- **IDE-10, IDE-11 and IDE-15** were left out by the plan, and IDE-7 is part F's.

## For other parts

- `AnalysisService.onSceneUpdated` (part A) has no caller.
- `coreRuntime.ts` and `serversService.ts` (part A) still have their own `broadcast`; `src/main/broadcast.ts` is there for them.
- `apps/vscode-extension/test/analysis/terminalChats.test.cjs` needs `node-pty`, which only `apps/ide/package.json` declares now that the IDE does not use it. It should move to the extension's `devDependencies`.

## Numbers

| | Before | After |
|---|---|---|
| `src` TypeScript lines | 109,751 | 108,640 |
| `src` CSS lines | 5,862 | 5,827 |
| `test` lines | 29,143 | 28,566 |
| Largest service (`agentSessionService.ts`) | 3,756 | 1,990 |
| `chatView.ts` | 1,645 | 979 |
| `ipc.ts` | 624 | 220 |
| Unit tests (one skipped in both) | 1,881 | 1,877 |

The unit tests drop because the tests of the deleted Node code went with it (their cases are in the Rust tests), and new ones came in.

## Checked

- **IDE gate** (legacy-shell check, lint, typecheck, unit tests) on the last code commit, `1e47cc509`: 1,877 tests, 1,876 pass, 0 fail, 1 skipped. Before: 1,881, 1,880 pass, 1 skipped.
- **Rust** (`cargo test`): 156 pass, 0 fail, 1 ignored. No Rust file changed after that run.
- **Chat service**: the public methods are the same before and after, except `lastAnswer`, which nothing called.
- **Chat view**: driven in a browser through 266 states in five situations, in both versions. The page and the calls it makes are byte for byte the same.
- **The real IDE**: the release build of both versions through the acceptance scenarios of the IDE, except the two that need GitHub or the docs site (they do not start here). In the end the 61 scenarios give the same checks, passed and failed, in both versions: 38 pass whole and 23 have a failing check in both, many of them for paused features (Code Forecast, Alternative futures, briefing). Results that differed were repeated on both until the cause was clear: the load of the machine, or the points below. The scenarios ran before the first fix below; startup, shell, workspace, chat view and chat connection ran again after it.

That last comparison found two differences the unit tests had not seen, both fixed here:

1. The window asked for seven small files at start instead of two, because small utilities are now shared with views that load later. They are in one chunk again (`viteConfigs.mjs`): 1,190 KB before, 1,185 KB now.
2. The scenario of #516 read the test file of the Node watcher, which is in Rust now.

It also found a race in the acceptance helper `answerPermission`, there before the cleanup, fixed in its own commit.

## What a person should look at

Windows and macOS were not run here. On Windows, ten minutes with: opening a folder, the terminal, search, renaming and moving a file outside the IDE, a chat that edits a file (answer the permission, Keep and Undo a hunk), an image pasted in the chat, and Changes.
