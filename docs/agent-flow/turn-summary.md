# Agent Flow: the turn summary card

Story #1127 (epic #319, AG11). It closes point 5 of #413 ("a git diff when the turn closes"): when a turn of the agent ends, a card over the table says what the turn left behind, so you do not have to rebuild it from the steps you watched.

## What the card says

| Line | Example | Source |
|---|---|---|
| Title and prompt | `Turn 2 summary` / `Go ahead and implement it, with a unit test.` | the turn |
| Files | `3 files: 1 created, 2 edited` (also `moved`, `deleted`) | the steps' `created` / `deleted` / `moves` and the write steps' files, net over the turn |
| Lines | `+80 / -6 lines` | the write steps' diff counts (absent when no write knew them) |
| Functions | `Functions: 5 added, 1 changed` (also `removed`) | the function floors ([floors.md](floors.md)) the turn built (`bornStep`), took down (`diedStep`) and rewrote (a write step's `floors`); absent when no changed file has known functions |
| Tests | `Tests: passed (2 runs)` in green, `failed` in red, `none run` in grey | the steps whose command runs tests (a rejected one never ran); the verdict is the last run that finished |
| Last run | `Last run: npm run test:unit -- dependencyGraph...` | that run's command |
| Failures and time | `1 failed step  -  1m 07s` | failed steps of any kind; from the prompt to `endedAt` (or the last step while the turn is open) |
| One row per file (up to 6, then `+N more files`) | `new  dependencyGraphTo...  +58 -0  +4 fn` | badge `new` / `edit` / `move` / `del`, the file's own diff lines and floor counts |

Colours are the scene's own (`COLORS` in `configAndState.js`): green for created, orange for edited and moved, the demolition red for deleted, the run colours for the tests verdict. The frame and bar are the mode's emerald accent; the rest is the neutral slate of every other Agent Flow card.

**Net change.** A file the turn created and removed again is not listed. A file deleted and brought back is an edit. A file moved twice is one move, and one moved there and back is not listed. A `git mv` is one `move` row (on the new path, "from" the old name), never a create plus a delete, and the functions it carries over are not counted as added.

**Test commands** (`isTestCommand`, `testCommands.ts`): `npm test`, `npm run test:*`, `yarn` / `pnpm` / `bun` test scripts, `npx jest` / `vitest` / `mocha`, `jest`, `vitest`, `pytest`, `python -m pytest` / `unittest`, `go test`, `cargo test`, `dotnet test`, `mvn test`, `gradle test`, `node --test`, `deno test`, `make test`, `rspec`, `phpunit`, `ctest` and similar, also behind `cd x &&`, `VAR=1`, `bash -lc "..."`. `npm run lint`, builds and type checks are not tests. A run is a pass with exit code 0 (or `done` without a code), a fail with a non-zero code or a `failed` status, `none` while it runs. When the exit code is that of another command (`npm test | tail`), the result is the one the runner printed, or `unknown` ("result unknown" on the card). Scripts that only prepare or check the tests (`compile-tests`, `lint:tests`) are not runs.

## When it shows

- **Replay**: when the playhead steps forward onto the last step of a turn (Play or Next). A seek, Back or a turn jump lands somewhere: it passes nothing and opens no card.
- **Live**: when the turn under the playhead closes, that is, the turn gets its `endedAt` or the next prompt starts while the playhead waits on its last step (follow live).
- **On demand**: click a turn's label (`T1`, `T2`...) under the timeline strip (the strip itself still seeks), click a turn ring on a building (with "Turn rings" on), or press **Turn card** in the controller. None of these moves the playhead.
- **The turn labels read as buttons**: each is a chip (dark fill, grey border); the pointer over one (mouse or controller ray, read by the 90 ms hover poll, `setTurnChipHover`) lights its border and shows the hand cursor on a desktop, and the chip of the card that is open is green (`paintTurnChips`, called whenever the card opens or closes). A whole turn's width answers, not only its chip. Until the first click on a turn, a hint "Click a turn (T1, T2...) to see its summary" sits at the right of the legend row; the click stores `codexr:agentFlow:turnHintSeen` in localStorage so it does not come back. The label text keeps one colour: recolouring a text inside the lectern's text batch dropped it from the batch.

It hides on the next step, after 12 s when it opened by itself, or with its **X**. A card opened on demand stays until the next step or the X.

## Where it stands

On the back edge of the table, its bottom just above the skyline: seen from the front it rises behind the city and covers none of it. It faces the viewer by yaw like the legends and goes through the shared label placer ([label-placement.md](label-placement.md), priority 13, after the step label): a planet or another label in front of it moves it aside. Drawn with A-Frame planes and text at 1.3x (glyphs about 3 cm), readable in a headset from the table's front.

**A file row** flies the camera to its building (the shared flight, [docs/xr/fly-to.md](../xr/fly-to.md); the Director hands the camera over and stays off) and pins that building's legend, so in VR, where the flight declines, the building is still marked. A file the playhead shows as not standing (deleted, not created yet) only gets its legend.

## The controller panel

Under the metrics, a **Last turn** block: two lines for the latest turn finished at or before the playhead (never a turn still ahead: the timeline is a time machine), e.g.

```
T2: 3 files (1 new, 2 edited), +80 / -6, fn: 5 added, 1 changed
Tests: passed (2 runs)  -  1 failed step  -  1m 07s
```

and a **Turn card** button that opens (or closes) that turn's card. The panel grew from 7.6 to 8.6 to hold it.

## Data

Core, shared by the VS Code extension, the Code-XR IDE and the Agent Kit: `apps/vscode-extension/src/core/agent-flow/agentFlowTurnSummary.ts` (`summarizeTurn`, `attachTurnSummaries`), types in `agentFlowTurnSummaryTypes.ts`. The builder attaches `turns[i].summary` as its last phase, reading only the finished dataset (steps, files, floors), so it can run on any dataset. Additive: `AGENT_FLOW_SCHEMA_VERSION` stays 1, and a dataset without summaries simply shows no card and no panel block.

```jsonc
"summary": {
  "closed": true,
  "created": [176], "edited": [51, 56], "deleted": [], "moved": [],
  "files": [{ "file": 176, "change": "created", "added": 58, "removed": 0,
              "floors": { "added": ["sampleGraph", "..."], "removed": [], "changed": [], "counts": { "added": 4, "removed": 0, "changed": 0 } } }],
  "floors": { "added": 5, "removed": 0, "changed": 1 },
  "linesAdded": 80, "linesRemoved": 6,
  "tests": [{ "seq": 20, "command": "npm run test:unit -- dependencyGraphTooltip", "result": "fail" }, { "seq": 23, "...": "pass" }],
  "testRuns": 2, "testResult": "pass", "failures": 1, "steps": 10, "durationMs": 67000
}
```

Runtime: `agentFlowRuntime/turnSummary.js` (pure model `turnSummaryModel`, trigger rule `turnSummaryTrigger`, panel lines `turnSummaryPanelLines`, then the card). The timeline's turns carry `closed` (`timelineModel.js`). `CodeXRAgentFlowRuntime.showTurnSummary(turn)` / `hideTurnSummary()` open and close it; `getState().turnSummary` reports it.

## Limits

- Lines come from the diffs the agent's tools report; a file changed by a command that names no file (a formatter, a generator) is not in the summary, as everywhere else in the timeline ([timeline.md](timeline.md), "Known limits"). Comparing with a real `git diff` at turn close is still a possible follow-up.
- A write step that names several files (a shell command, a multi-file patch) counts toward the turn's lines but not toward any one row.
- Test detection is a name match over the command, not over its output: a custom script called `check` is not recognised.

## Tests

- `test/analysis/agentFlowTurnSummary.test.cjs`: `isTestCommand`, results, the summary of every turn of the sample session (created / edited / moved / deleted, lines, tests, failures, duration), floors per file on the committed sample, net change (a file created and removed, deleted and recreated, an open turn with a running test), the runtime's card model, trigger rule and panel block.
- `test/runners/run-agent-flow-harness.cjs --turn-summary`: Next onto the end of turn 2 opens the card (through the label placer), a file row flies the camera and pins the legend, the next step closes it, the timeline reopens it without seeking, the panel block. Screenshots `60-turn-summary-card`, `61-turn-summary-fly-to-file`, `62-turn-summary-panel-block`, `63-turn-summary-tidy-turn`.
