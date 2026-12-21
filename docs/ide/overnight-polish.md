# IDE overnight polish (epic #502)

One night of audit and implementation on the Code-XR IDE (5 December 2026), all on PR #529 into `ide`.

## How it ran

1. **Audit** (about 7 minutes): parallel reviews of reliability, agent UX, Code-XR integration, accessibility, start-up and CI. Every finding became a user story under epic #502 (label `stream: ide-overnight-polish`).
2. **Batch 1** (O1 to O17, #503 to #519): bugs and polish found by the audit. Eight agents in isolated worktrees, integrated on one branch, gated together.
3. **Batch 2** (O18 to O26, #520 to #528): new agent features the audit left over.
4. **Batch 3** (O27 to O32, #530 to #535): agent board, chat fork, layout safety, UI never blocking on the sidecar, macOS start-up, accessibility checks.
5. **Batch 4** (O33 to O35, #536 to #538): VS Code parity, a bug sweep of batches 2 and 3 (the board follows session events instead of polling), chat search and Markdown export.
6. **Batch 5** (O36 to O38, #539 to #541): Monaco's editor worker started at idle (worker answer 254 → 91 ms when a file is opened 1 s after the explorer), a UX finishing pass (Spanish, states, focus, keyboard paths) and "Show in scene" for an agent turn.

Each batch was gated before pushing: IDE `npm test`, extension `test:unit`, `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`.

## Shared code (IDE and VS Code)

New host-neutral modules in `apps/vscode-extension/src/core`, consumed by the IDE as `@codexr/core/*`:

| Module | Story | Purpose |
|---|---|---|
| `core/agent-prompts` | #514, #528 | "Ask agent" templates, prompt library parsing and placeholders |
| `core/agent-review` | #521 | Per-hunk keep/undo (CRLF-safe) and line-comment drafts |
| `core/agent-board` | #530 | Board columns, card order, latest step, keyboard model |
| `core/metrics` (function delta) | #520 | Per-function metric delta between two snapshots |

The Agent Flow "Open in editor" action (#526) lives in the shared scene template, so it works in both hosts.

## VS Code parity (#536)

The extension has no agent chat, so its "Ask agent" drafts open in an untitled Markdown editor and are copied to the clipboard.

| Feature | Core module | VS Code |
|---|---|---|
| #514 Ask agent | core/agent-prompts | CodeLens, Problems quick fix, editor menu, top-hotspot command |
| #528 Prompt library | core/agent-prompts | `codeXR.agents.insertLibraryPrompt` and an AI AGENTS row |
| #526 Agent Flow "Open in editor" | shared template | already worked (editorNavigation.ts) |
| #520, #527 turn deltas and "Ask to simplify" | core/metrics | not ported: the extension has no agent turns to compare |
| #521 per-hunk review | core/agent-review | not ported: needs per-turn snapshots and a review UI |
| #530 agent board | core/agent-board | not ported: no live chat sessions in the extension |

## Decisions worth knowing

- **A close prompt that cannot be shown keeps the window open** (#534). The first version closed and discarded unsaved work when both the window prompt and the standalone dialog failed; that was reversed. A second close click still forces a hung window shut.
- **macOS start-up** (#533): the editor is warmed at idle, the layout no longer measures the DOM, and the core waits on the sidecar's exit instead of polling.
- **The scene is revealed when its load times out** (#512), with a message, instead of staying hidden behind the placeholder.
- **Source-reading tests normalise CRLF**, because Windows checkouts use CRLF and regexes anchored on `\n` fail there.
- **`rustfmt.toml`** (`max_width = 160`) was added and the crate formatted; `cargo fmt --check` is a CI gate.

## UX pass (#540), not fixed

- Older English-only text in the Chats view and worktree bar predates tonight; it needs its own localisation pass.
- "{count} image(s)" in the Markdown export is built in the shared core.
- The restore confirmation box loses focus the same way the fork box did before #540.

## Known follow-ups

- macOS start-up is still tracked in #500. Splitting `editor.api` further did not measurably help (#539, see docs/ide/tauri-migration.md section 20).
- "Show in scene" (#541) has no VS Code command yet; the scene runtime and `highlightInScene()` already handle the message.
- Kanban card moves were not done automatically; the issues were added to the board by the `tfm` label.
