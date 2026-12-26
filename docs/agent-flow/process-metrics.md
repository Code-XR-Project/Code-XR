# Agent Flow process metrics (#1129)

Story AG13 of epic #319. The TFM user study compares tasks done **with and
without** the Code-XR scene (experiment mode, epic #1024,
[study-protocol.md](../experiment-mode/study-protocol.md)). The experiment
mode measures the person (time, accuracy, SUS, NASA-TLX); this export measures
**the agent's process** in the same task: how long it explored before
editing, how often it stopped for permission, whether it ran the tests and
whether they passed. Both together let the analysis ask whether the condition
changed how the agent was driven, not only how fast the person answered.

The session-level ideas come from [research.md](research.md) §4.5; this
document defines every number the export contains.

## Where it comes from

- Core, vscode-free: `apps/vscode-extension/src/core/agent-flow/agentFlowReport.ts`
  (`buildAgentFlowReport(dataset, options)`, the CSV and JSON serializers and
  the codebook) and `agentFlowReportArchive.ts` (the ZIP and the experiment
  mode's files). Input: the Agent Flow dataset the scene draws, so the export
  always matches what the scene shows.
- Scene: the **Export metrics** button of the Agent flow controller panel
  (pager row, right), or `Share > Export metrics (.zip)` at the top right of
  a desktop screen ([record-and-share.md](record-and-share.md)), whose status
  line then says `Exported <file> (N steps, M turns)`. It sends `agent-flow-metrics-request` to the server,
  which answers this machine's viewers only (`agentFlowBridge.ts`), with a
  ZIP the scene saves:
  - in a browser (VS Code opens the scene in one): a normal download;
  - in the Code-XR IDE scene pane: the scene hands the file to the IDE
    (`CodeXRHostBridge.saveFile`, checked in `apps/ide/src/shared/sceneBridge.ts`),
    which shows a save dialog. The IDE never writes it anywhere you did not pick.
- Experiment mode: `createExperimentController({ exportAttachments })`
  (`packages/experiment-mode/src/controller.js`). Both hosts pass
  `agentFlowExperimentFiles()`: when the researcher presses **Export**, the
  report files of every Agent Flow session open in a scene of that window
  are written into the same export folder as `agent-flow-<session key>-*.csv/json/md`.
  No session open: nothing is added. A failure there never blocks the study's
  own files.

## Files

`agent-flow-metrics-<date>-<session key>.zip` holds one folder of the same name with:

| File | Content |
|---|---|
| `steps.csv` | One row per step |
| `turns.csv` | One row per turn (one prompt and the agent's work on it) |
| `session.json` | The session record and the options used |
| `agent-flow-report.json` | The three tables in one JSON document (`format: codexr-agent-flow-report`, `formatVersion: 1`) |
| `codebook.md` | Every column with its unit and meaning (generated from the code, so it never drifts) |

`session_key` (an 8-hex FNV-1a hash of the agent session id) is the first
column of both CSVs and joins them with `session.json`. The same session
exported twice, from the button or from the experiment mode, has the same key.

## Privacy

The same rules as the experiment mode:

- **No prompt text**, not even its length (transcripts cut prompts at 160
  characters; the experiment mode already counts prompt length from the
  host's own events).
- **No step titles, no sub-agent descriptions, no session label** (Claude
  Code labels a session with its first prompt). Actors are numbers.
- **Relative paths only**: the dataset already drops files outside the
  analysed folder and makes the rest relative to it; the folder is named
  by its last segment (`rootName`), never by its path.
- **No time of day**: every time is milliseconds since the session started.
  The file name carries the export date only.
- **No command text by default**: an execute step is reported by its kind,
  exit code and, for a test command, its result. `buildAgentFlowReport(dataset,
  { includeCommands: true })` adds a `command` column for a researcher who
  needs it; nothing in the UI turns it on.
- CSV cells starting with `= + - @` are prefixed with `'` so spreadsheets do
  not run them as formulas.
- The ZIP travels in the reply to a local viewer only: a guest of a shared
  room (LAN or tunnel) is refused, as for every Agent Flow request but the
  session list.

## Definitions

Times are milliseconds. "Session start" is the earlier of the first turn's
prompt and the first step.

### Steps (`steps.csv`)

| Column | Unit | Definition |
|---|---|---|
| `step` | index | 1-based position of the step in the session, in start order. |
| `turn` | index | 1-based turn of the step. |
| `actor`, `actor_kind` | index, category | 0 is the main agent, 1.. the sub-agents in the order they appeared; `main` or `subagent`. |
| `kind` | category | `read`, `write`, `search`, `execute`, `think`, `fetch`, `delegate` (spawned a sub-agent), `wait` (stopped for the person's permission), `mcp` (an MCP tool call), `other`. Shell commands are classified by what they do (`cat` reads, `rg` searches, `sed -i` writes; `shellCommandClassifier.ts`). |
| `tool` | text | The agent's own tool name (`Read`, `Edit`, `Bash`, `shell`...). |
| `status` | category | `done`, `failed`; `running`/`pending` only in a live session. |
| `start_ms` | ms | Session start to the step's start. |
| `duration_ms` | ms | Step start to **the same actor's next step in the same turn**, or to the turn's end for the actor's last step. Empty while the turn is open. A permission wait ends when the person answers; what is left until the next step is added to the step that asked. It is the time the step held its actor (the tool's run plus the agent's thinking before its next move): sources do not report tool end times consistently, so the next action is the one boundary every source has. |
| `files`, `file_count` | paths, count | The step's files, relative, `;`-separated. |
| `lines_added`, `lines_removed` | lines | A write's diff counts, when the source states them. An IDE chat's diff carries the text around the change (up to the whole file): only the lines that differ count. A sub-agent's answers have no patch: its changes are counted from the texts that it read and wrote. |
| `exit_code` | number | A shell step's exit code, when reported. |
| `is_test` | 0/1 | 1 for a step whose command runs tests, also when the same line edits files (`rm old.ts && npm test` is a write and a test run). Keeping the output (`npm test > a.log`, `\| tee a.log`) does not make it a write. A command the person rejected never ran: 0. The commands: `npm/pnpm/yarn/bun test`, `npm run test*`, `jest`, `vitest`, `mocha`, `pytest`, `python -m pytest/unittest`, `go/cargo/dotnet/mvn/mix/swift/deno test`, `gradle(w) test/check`, `node --test`, `make test/check`, `npx jest/vitest/mocha/playwright test`, `phpunit`, `rspec`, `ctest`, `tox`, `nox`, also behind `uv run`, `poetry run`, `docker exec`, `cross-env`, `c8`, `xvfb-run` and the like (`testCommands.ts`). An IDE chat's execute step is classified from its title, which is the command. |
| `test_result` | category | For a test step: `pass` (exit code 0, or done with no code), `fail` (non-zero exit code, or failed), `unknown`; empty while it runs and for other steps. The exit code counts only when it is that of the tests. When a line with `&&` fails, it does not say which command did (`npm run build && npm test`, `npm test && npm run lint`). After a pipe or `;`, or a zero after `\|\|`, it is that of another command (`npm test \| tail`, `npm test; echo done`): then the result is read from the summary the runner printed (node, Jest, Vitest, Mocha, pytest, unittest, Cargo, Go, .NET), a failure winning when there are several, and it is `unknown` without one (`testOutput.ts`). |
| `mcp_server`, `mcp_tool` | text | For an `mcp` step: the server and tool called. |

### Turns (`turns.csv`)

| Column | Unit | Definition |
|---|---|---|
| `turn`, `start_ms` | index, ms | 1-based turn; session start to its prompt. |
| `duration_ms` | ms | Prompt to turn end; empty while open. In a session that is over (`live` false), a turn nobody closed (the terminal was closed) ends when its last step began, went on or ended. |
| `stop_reason` | text | As the source reports it (`end_turn`, `cancelled`...). |
| `steps`, `steps_<kind>` | count | Steps of the turn, all actors, total and per kind. |
| `files_touched` | count | Distinct files the turn read, wrote, searched or ran. |
| `files_written` | count | Distinct files of its write steps (edits, creations, moves, deletions). |
| `failures` | count | Steps with status `failed` (a tool error, a failing command, a rejected permission). |
| `permission_waits`, `permission_wait_ms` | count, ms | The turn's `wait` steps and the sum of their `duration_ms`: the time the agent waited for the person. Today only the IDE's ACP chats report permission requests. |
| `time_to_first_write_ms` | ms | Prompt to the turn's first write step; empty without writes. The time spent understanding before acting. |
| `test_runs`, `tests_passed`, `tests_failed` | count | Test steps of the turn and their results; the rest have no known result. |
| `subagents_spawned` | count | Its `delegate` steps. |
| `mcp_calls` | count | Its `mcp` steps. |
| `idle_ms`, `idle_gaps` | ms, count | Pauses. The turn's marks (its prompt, every step start of any actor, its end) are sorted; each gap between consecutive marks longer than the **idle threshold** (default 30 s, `session.json` → `idleThresholdMs`) is added in full and counted. The gap from a `wait` step to the answer is the person's time and is left to `permission_wait_ms`. What a background sub-agent does after the turn ended is outside it. Between turns is never idle: it is `betweenTurnsMs`. |
| `delta_code_lines`, `delta_complexity` | lines, complexity | The turn's change of code lines and cyclomatic complexity: Code-XR's own re-analysis when the host measured it, else the diff line counts (complexity 0; a file the session created takes its lines with it when it is removed); empty when unknown. |

### Session (`session.json` → `session`)

| Field | Unit | Definition |
|---|---|---|
| `sessionKey`, `source`, `agent`, `rootName`, `live` | text | See above; `source` is `ide-acp`, `claude-code` or `codex`; `live` says the session was still being followed when exported. |
| `turns`, `steps`, `subagents` | count | |
| `footprint` | count | Distinct files touched (research.md §4.5). |
| `reads`, `writes`, `searches`, `executes`, `failures` | count | |
| `readWriteRatio` | ratio | reads / writes; null without writes. |
| `revisitRate` | 0-1 | Share of read steps that hit a file already read. |
| `blindWrites` | count | Existing files written before ever being read. |
| `unverifiedEdits` | count | Writes with no execute step after them in the session. |
| `unreadDependents` | count | Importers of written files the agent never read nor wrote; -1 without the dependency graph. |
| `filesCreated`, `filesDeleted` | count | Files the session created, and files it removed or moved away (also those that came back). A file written with a shell redirection (`cat > a.ts`) counts as written, not created: the command does not say that it is new. |
| `durationMs` | ms | First prompt (or step, the earlier) to the last step or turn end. |
| `activeMs` | ms | Sum of the turns' durations: the agent at work. |
| `betweenTurnsMs` | ms | Sum of turn end to next prompt: the person's time between turns. |
| `timeToFirstWriteMs` | ms | Session start to the first write; null without writes. |
| `idleMs`, `idleGaps`, `idleThresholdMs` | ms, count, ms | The turns' idle time and gaps, and the threshold used. |
| `permissionWaits`, `permissionWaitMs` | count, ms | Summed over the turns. |
| `testRuns`, `testsPassed`, `testsFailed` | count | Over the session. |
| `mcpCalls`, `mcpServersLoaded`, `mcpServersCalled` | count | MCP tool calls; servers loaded; servers called at least once. |
| `deltaCodeLines`, `deltaComplexity` | lines, complexity | Net change over the session: Code-XR's analysis now against the one it opened the session with, plus the diff counts of the edits made before that one ran (a session opened after its edits); null when unknown. |

The fields from `footprint` to `durationMs` are the dataset's existing
`AgentFlowSessionMetrics`, copied as they are, so the scene's metric cells and
the export never disagree.

## Using it in the study

- Export from the button at the end of each task, or let the experiment
  mode attach the open session at **Export** time. The attachment is the
  session open *when the researcher exports*: in a study with one agent
  session per task, export metrics per task with the button (or keep that
  task's session open until the experiment export) and join on
  `session_key`.
- In R: `steps <- read.csv("steps.csv"); aggregate(duration_ms ~ kind, steps, sum)`
  gives where the agent's time went; `turns.csv` has one row per prompt for
  a mixed model with participant and condition.
- `duration_ms` is attributed to the step that started a stretch of the
  actor's time: a slow tool and a long think before the next tool look the
  same. Compare kinds, not single steps.

## Tests

- `apps/vscode-extension/test/analysis/agentFlowReport.test.cjs`: the report
  of the scripted sample session (`test/manual/agent-flow/sampleSession.cjs`),
  idle threshold, privacy, serializers and codebook coverage, MCP calls, a
  live turn, the ZIP read back with CRC checks, the room message (local yes,
  guest no, nothing open) and the experiment seam.
- `test/analysis/agentFlowRuntime.test.cjs`: the button's request and the
  save through the IDE bridge.
- `test/experiment_mode/experimentModePackage.test.cjs`: attachments in the
  experiment export (checked names, the study's own files win, a throw adds nothing).
- `apps/ide/test/sceneSaveFile.test.ts`: the scene bridge's `save-file` checks.
