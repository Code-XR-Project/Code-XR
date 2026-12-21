# @codexr/experiment-mode

Experiment mode (epic #1024): the shared core of the user-study tool that measures developer tasks **with and without the XR scene**. Plain JavaScript (`// @ts-check`) with hand-written declarations and no imports from outside this folder, so both hosts load the same files.

| Module | What it holds |
|---|---|
| `protocol.js` | The study protocol format (`codexr-experiment-protocol` v1), its validation and the per-condition feature switches (`scene`, `agent`). |
| `counterbalance.js` | Williams balanced Latin square for conditions crossed with a cyclic square for task sets, group assignment, seeded shuffles, participant-id rules. |
| `questionnaires.js` | SUS (Brooke 1996) and raw NASA-TLX (Hart & Staveland 1988) in English and Spanish, plus the final preference question, with their scores. |
| `scoring.js` | Answer normalisation and scoring against the ground truth (exact match, F1 for list answers). |
| `session.js` | The pure session reducer: consent gate, phases, timings (duration, active, paused), counters, condition violations. JSON-serialisable state. |
| `export.js` | The researcher's export: `sessions.json`, `tasks.csv`, `blocks.csv`, `questionnaires.csv`, `events.csv`, `codebook.md`, `summary.md`. |
| `exampleProtocol.js` | A runnable example study over the `codexr-demo-lab` project, with ground truth taken from a real analysis. |
| `strings.js` | Every participant-facing string, English and Spanish. |
| `viewModel.js` | What the participant screen may see (never the ground truth) and the validation of every message coming back from it. |
| `view.js` | The participant screens (DOM only, no framework), mounted by both hosts. |
| `controller.js` | The host-independent controller: storage, pickers and notices are injected. |
| `fileStorage.js` | Local file storage of sessions (atomic writes) and the export folder writer. |

## Privacy rules the code enforces

- Nothing is recorded before the participant ticks **every** consent statement; declining stores nothing.
- Participants are identified by a researcher-chosen code (`P07`), never by name; the id must contain a digit so a name is not typed by accident.
- Agent prompts are counted (number and length), their text is never stored. The IDE counts its own chats; VS Code reads the local Claude Code and Codex transcripts through Agent Flow's parsers (#1050). Opened files are logged by workspace-relative path.
- Sessions live only on the researcher's machine (IDE user data folder, or VS Code global storage). There is no network code in this package.
- A red **REC** indicator is visible in the host's status bar for the whole recording; *Withdraw* deletes the session file immediately.
- CSV cells that start with `= + - @` are prefixed so spreadsheets do not run them as formulas.
- A host may attach more files to the export (`exportAttachments`): both hosts attach the Agent Flow process metrics of the sessions open in their scenes (#1129, `docs/agent-flow/process-metrics.md`), which keep the same rules (no prompt text, relative paths, no time of day).

## Hosts

- Code-XR IDE: `apps/ide/src/main/experiment/experimentHost.ts` (sidecar) and `apps/ide/src/renderer/experiment/experimentPanel.ts`, through the `@codexr/experiment-mode/*` alias.
- VS Code extension: `apps/vscode-extension/src/features/experiment/` and `src/core/experiment/` (scene gate, external agent prompts), relative imports bundled by webpack.

The study design behind it: [`docs/experiment-mode/study-protocol.md`](../../docs/experiment-mode/study-protocol.md). Tests: `apps/vscode-extension/test/experiment_mode/experimentModePackage.test.cjs` and `apps/ide/test/experimentMode.test.ts`.
