# Alternative futures

Epic #997. Before a big change, the agent implements it **in several ways at once** (three by default, two to four), each in its own disposable git worktree, and Code-XR measures every result against the same commit. The developer compares the alternatives side by side, in the host and as cities in XR, and adopts one; the others are thrown away.

The point, for the TFM goal of giving developers context: the decision between designs is usually taken by reading one diff, or by intuition. Here it is taken with each alternative's **measured impact** in front of you: complexity added to product code and to tests, size of the diff, files touched, the file that grows most, whether the tests pass, and where in the architecture it lands.

## Prior art

| | What it does | What is different here |
|---|---|---|
| Cursor 3 "Worktrees & Best-of-N", parallel-agent orchestrators | One prompt on several models in parallel worktrees; you read the diffs and pick | Alternatives differ by **strategy**, not only by model; they are compared by **measured** metrics, not by reading |
| CodeCity (Wettel & Lanza); "Collaborative Design and Planning of Software Architecture Changes via Software City Visualization" (arXiv 2408.16777) | Plan an architecture change on a code city, by hand | The alternatives are real implementations, generated, measured and drawn as cities side by side |

## How it works

```
task + strategies ──► FuturesController (core/futures)
                        ├─ one worktree per future (core/worktrees, branch codexr/agent/future-…)
                        ├─ one Claude Code session per future, in parallel
                        ├─ commit on the future's branch, measure vs the base commit (#946)
                        ├─ optional test command in the worktree
                        └─ session JSON in <git common dir>/codexr/futures/<id>.json
compareFutures() ──► rows, best per criterion, trade-offs, balanced suggestion
adopt(id) ──► merge into the current branch (merge safety of #277), remove every worktree and branch
```

- **Shared core** (`apps/vscode-extension/src/core/futures/`, `core/worktrees/`): both hosts and the analysis server use it; the hosts only provide ports (agent, metrics backend, tests, worktree storage).
- **The session file is the source of truth**: it lives in the git common directory, so nothing appears in the project tree, every worktree sees it, and the IDE, VS Code and the XR scene read the same state without talking to each other. Each host watches it.
- **Strategies** (editable): *Minimal change*, *Clean structure*, *Defensive and tested*. Each future's prompt names the other approaches so it keeps to its own lane, and tells the agent not to commit (Code-XR commits and measures).
- **Agents are Claude Code sessions.** VS Code runs `claude -p --output-format stream-json --session-id <uuid> --permission-mode acceptEdits` per future (prompt on stdin, the person's own account); the session can be continued with `claude --resume` in the worktree. The IDE runs a normal Claude Code chat per future (see `ide.md`). Shell commands still need permission; in a headless run they are refused, except the person's own test command, which each future may run exactly as typed (`--allowedTools "Bash(<test command>)"`, no wildcard; the prompt says so). Without it every agent of the first real run asked to run the tests, nobody could answer, and they finished unverified. Code-XR runs the command again after each future either way.
- **Comparison**: complexity is counted apart for test files, so a defensive future is not punished for writing tests. Every criterion lists its best futures (a criterion every future ties on names none). The *balanced suggestion* is the lowest sum of plain ranks among the futures whose tests pass, explained in one sentence; it is never a hidden score and the panel says to read the diffs.

## Using it

- **VS Code**: `Code-XR: Explore Alternative Futures...` opens the panel: the change, the strategies, an optional test command, *Start*. Each future shows its live activity, then its numbers; *Diff*, *Claude Code session* (resume in a terminal), *Adopt* (click twice), *Discard all*, *Open in XR*, *Markdown report*.
- **Code-XR IDE**: see [ide.md](ide.md).
- **XR**: the `futures` analysis mode, one city per future on the table; see [xr-mode.md](xr-mode.md).

## Verified

- Unit tests: `apps/vscode-extension/test/futures/futures.test.cjs` (real git, scripted agent, fake backend): parallel worktrees, measure, tests, adopt, discard, cancel, failure isolation, store, Claude Code stream, page actions.
- Real end-to-end run (12-dic, in the cloud container): three real headless Claude Code sessions in parallel on a small `checkout-service` repository, the real Python backend, `node --test` as the test command; all three finished in about 20 s, future B's tests **failed** even though its agent said it was done (it had written a wrong expectation), future A was suggested and adopted, every worktree and branch was removed. Evidence in the project files (`night-12dic/alternative-futures/vscode/real-run-*`).

## Limits and open points

- The futures start from the last commit: uncommitted changes are not copied (the panel says so).
- No per-future model choice in the UI yet (the core runner takes `model`).
- Merge conflicts with the person's branch are refused before anything changes; resolving them is left to the person.
