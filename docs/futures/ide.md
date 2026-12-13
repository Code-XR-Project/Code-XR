# Alternative futures in the Code-XR IDE (#1004)

Epic #997 "Alternative futures": before a big change, Claude Code implements it in two to four ways at once, each in its own git worktree, and Code-XR compares the results by their measured impact so you adopt one. The planning, the run, the comparison and the session store are the shared core (`apps/vscode-extension/src/core/futures/`, see #1001); this page is the IDE side.

## Using it

1. Open a trusted folder of a git repository with at least one commit, with Claude Code installed in the Chats view.
2. Click the branch icon at the top of the Chats view (beside the board and Automations), or run **Alternative Futures: Explore a change...** from the command palette. The **Futures** tab opens with its start form:
   - the change to make (several lines),
   - the strategies: the core's three defaults (Minimal change, Clean structure, Defensive and tested), editable, 2 to 4 rows (add, remove, back to the defaults),
   - an optional test command, run in each worktree through your shell once its agent finished.
   The form refuses with the reason when the folder is in Restricted Mode, is not a git work tree (or has no commit), when Claude Code is not installed or needs a sign-in, or when the Code-XR backend cannot measure yet.
3. Each future becomes a **normal Claude Code chat** titled "Future A - Minimal change"..., working in the future's own worktree (`codexr/agent/...` branch, under the IDE's worktree folder, the same one as worktree chats). Follow it, steer it and answer its permission requests in the chat as usual; the board shows "Waiting for your permission in chat B" while one waits.
4. The board shows, per future, its status and what its agent is doing, the files it changed (with the change in complexity), its tests, and **Open chat**, **Open diff** (the chat's Changes view, on the future's worktree: use "Compare against" for the whole branch) and **Adopt** (asks first). Below, the comparison: Δ complexity, Δ test complexity, Δ LOC, Δ functions, files, +/- lines and tests per future, the best future per criterion, one trade-off sentence per future and the balanced suggestion with its reason. It is a suggestion from the numbers only.
5. **Adopt** merges that future's branch into your current branch (refused, with nothing changed, on staged changes, uncommitted changes to the same files or a predicted conflict), then removes every worktree and branch of the session. **Discard all** removes them and merges nothing. **Cancel all** stops the futures still working. Either way the chats stay, read-only.
6. **Open in XR** switches this window's scene to the `futures` analysis mode when the scene offers it; without a scene it starts the project's XR analysis; with a scene whose analysis has no `futures` mode yet it says so.

## How it works

| Piece | Where |
|---|---|
| Contract (channels, the board's state: no absolute path ever crosses) | `apps/ide/src/shared/futures.ts` |
| Validation of what the page sends | `apps/ide/src/main/futures/futuresInput.ts` |
| One `FuturesController` per repository, shared by the windows of that repository; reads and watches the session file | `apps/ide/src/main/futures/futuresService.ts` |
| The agent port: one Claude Code chat per future | `apps/ide/src/main/futures/chatFutureAgent.ts` |
| IPC wiring and the IDE ports | `apps/ide/src/main/futures/futuresIpc.ts` |
| The board (view-model, DOM, styles) | `apps/ide/src/renderer/futures/` |
| Words in English and Spanish | `apps/ide/src/shared/i18n/futures.{en,es}.ts` |

Ports of the core's `FuturesController`:

- **workspaces**: `worktreeWorkspaces(<userData>/worktrees)`, the chats' worktree folder.
- **measure**: `branchMetricsMeasure(<the Changes view's two-versions runner>, sourcePathCheck(isSupportedExtension))`, the branch comparison of #946 against the session's base commit.
- **tests**: `shellTestRunner`.
- **agent**: `chatFutureAgent`. For each future it calls `AgentSessionService.createInWorktree`, an internal method (not on IPC) that creates a normal chat bound to the worktree the controller already created (`{ branch, path, cwd, baseCommit, repoRoot }`, checked to lie in the IDE's worktree folder) with `owner: 'futures'`, titled `futureTitle(future)`. It sends the core's prompt with the chat's own `prompt`, which resolves when the turn ended; the last `turn-end` decides the result (`end_turn` ok, `cancelled`/`refusal`/`error` not, the chat's error notice as the reason) and the last answer is the future's summary. An in-process observer of the chat (`AgentSessionService.observe`) reports tool calls as the activity line, permission requests as the waiting line, and the Claude Code session id; the chat id is reported as soon as the chat exists. Cancel all aborts the futures' signal, which cancels each chat's turn.

Who removes the worktrees: only the futures session. A chat whose worktree has `owner: 'futures'` refuses Commit, Merge and Discard in its Worktree bar (the bar says the board owns it), and "delete the chat with its worktree". After Adopt or Discard all, the service calls `markWorktreeRemoved` on each future's chat: it stops and becomes read-only, like a chat whose worktree was discarded.

The session file (`<git common dir>/codexr/futures/<id>.json`) is read when the board opens and watched (debounced): an adoption or discard made from the XR scene (the analysis server writes the file) reaches the board and frees the chats. A session another IDE left running is reopened with `FuturesController.open` (its active futures show as interrupted) so it can still be adopted or discarded. A session the VS Code extension is running shows read-only until it finishes.

## Limits

- One open session per repository: adopt or discard it before exploring another change.
- Your uncommitted changes are not in the futures (each starts from HEAD); the board says so.
- Open diff needs the future's chat and its worktree (gone after adopt or discard).
- The futures stop when the window's folder changes (their chats belong to the folder) or the IDE closes; they come back as interrupted.
- The unit tests run the IDE's services in Node; the board was checked as a static render of its view-model with the IDE's CSS, not in the Tauri window.
- Since 12-dic-2026 the acceptance scenario `ide-alternative-futures` (#999, #1004) runs the whole flow in the real Tauri window on Linux: three futures from the palette's form, their chats and worktrees, the board's numbers checked against git and the backend, the suggestion leaving out the future whose tests fail, Adopt, the clean-up and the read-only chats, with screenshots of the board in both themes. `ide-alternative-futures-xr` (#1006) opens the same session in the scene's `futures` mode and adopts from the scene. Claude Code is a scripted ACP agent there (`acceptance/lib/futuresAgent.mjs`), put where the IDE looks for the adapter it installed itself (`<profile>/agent-packages/node_modules/@agentclientprotocol/claude-agent-acp`), so `acp:claude` resolves to it with no change to the product. A real Claude Code account, Windows and macOS stay for a person.
