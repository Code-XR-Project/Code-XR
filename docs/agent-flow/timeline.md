# Agent Flow timeline: the city as it was at every step

Story #413 (epic #319), follow-up from Adrián's manual test (2026-12-02).

The Agent Flow timeline is time travel through the agent's chat. Whatever
the playhead's position, the city shows the project as it was at that point:
which files exist, how tall each one is, which functions (floors) it has, what
the agent had read and written so far. Playing forward applies each step's
changes, and you watch them happen. Seeking or stepping back shows the earlier
state.

## One state per step

The scene never stores history of its own. `stateAt(dataset, step)` in
`timelineModel.js` folds the steps up to the playhead into one state. That
state holds touches, heights, the lifecycle, floor touches, heat and the
legend values. Everything the scene draws is painted from it:

- buildings
- floors
- colours
- see-through fades
- foundations and hazards
- scaffolds
- ghosts
- worker positions

A forward step animates from the previous state to the new one. A seek or a
step back paints the new state at once. Both end at the same picture.

## The lifecycle every action reduces to

Whatever tool the agent used, a change to the tree reaches the steps as
`createdPaths` and `deletedPaths`. `agentFlowLifecycle.ts` (core, shared by
the IDE and the extension) turns those lists into three things:

- Per step: `created` and `deleted` file indexes, and `moves` as
  `[from, to]` pairs: what the command or the patch says it moved, or a delete and
  a create of the same name in one step.
- Per file: `existed`, false when a step of the session created the file
  before anything else touched it.
- For the floors: the moves, so a file that was moved keeps its functions
  until the move.

In the runtime, `applyLifecycle` applies the per-step lists. A write to a file
also brings it back if it had been deleted. Datasets from before this change,
which have no per-step lists, fall back to the old rule: a created file
appears at its first step and a deleted file goes at its last.

### Where the lists come from

| Source | Created | Deleted | Moved |
|---|---|---|---|
| Claude Code `Write` (create) | yes | | |
| Codex `apply_patch` | Add File | Delete File | Update + Move to |
| ACP (IDE agents) | new-file diff | `delete` tool | |
| Shell, any agent (`shellCommandClassifier.ts`, `shellCommandEffects.ts`) | `cp`, `touch`, `New-Item`, `Copy-Item`, destination of a move | `rm`, `git rm`, `del`, `Remove-Item`, `unlink` | `mv`, `git mv`, `move`, `Move-Item`, `Rename-Item` |

The shell classifier also marks the files written by `>`, `>>`, `tee`,
`sed -i` and `Set-Content` as written. It ignores `git rm --cached`, stderr
redirects and `/dev/null`. A test run that keeps its output in a file
(`npm test > test.log`) stays an execute step; the log is one of its files.

A line is read as a shell reads it (`shellWords.ts`): what is inside quotes, a
here-document or `$(...)` is text; `bash -lc "..."`, `sudo`, `timeout 60` and
the like do not hide the command; relative paths start from the folder the
event says (`cwd`).

- **A call that never ran changes nothing.** A rejected call (`notRun` on the
  event), or a single command that failed over one file, gives a step with
  `noEffect`: it is shown as failed and touches no file.
- **Commands run one after the other on the files there are.** The commands of
  a line that move, remove, copy or make folders, and those of Git, are listed
  in order by `treeOpsOf` (`shellCommandEffects.ts`) and done by
  `agentFlowTree.ts` on the files that stand at that step. That is what tells
  `rm -rf src` (a folder of the project) from `rm -rf build` (nothing of it),
  whether `mv a b` goes inside `b` or renames it, and what a line that moves
  the same folder twice leaves. A folder takes its files with it, up to 300
  (the largest ones).
  A pattern (`src/*.ts`) is what matches it there. When the line failed,
  what follows a command that may be the one that failed (`npm test && git mv
  src core`) did not run.
- **The analysis wins over the steps before it.** A file that it measured was
  there, although an earlier step had removed it: something no command names
  made it again.
- **Brought back from Git.** `git checkout` and `git restore` put back the
  files that the session removed and Git knows, unless Git was told of it
  (`git rm`, `git add`, `git commit`) and the command names no commit.
  `git restore --staged` and `git reset` take that back.

## Functions that come and go

A floor carries `bornStep` (set when the agent wrote the function) and
`diedStep`. A write whose removed lines defined a function the file no
longer has gives that function a floor that stands until the step that
removed it. The floor sits at the point where the function was, and it
shrinks away when that step plays. Function definitions are recognised on
the patch lines by `definedFunctionName` (`lineTouches.ts`). It covers JS/TS,
Python, Rust, Go, C-family methods and bound arrows, on a best-effort basis.

## The rule for anything new

A new action, tool or agent source must do two things:

1. Report its effect on the tree through `created` / `deleted` on the step
   event (and its lines through `lines` when it knows them).
2. Draw only from the state `stateAt` gives for the step. A per-file or
   per-step field the scene needs belongs in `initialFileState` /
   `applyStepToFile`, never in something the animation accumulates.

Two checks enforce the rule:

- `test/analysis/agentFlowTimeline.test.cjs` covers the classifier, the
  lifecycle, the dying floors and `stateAt` for create, delete, move and
  recreate.
- Section (f) of the Agent Flow harness (`npm run test:harnesses`) is the
  **timeline invariant**. For every step of the sample session, it compares
  the whole scene (`__testing.sceneSnapshot()`, with tweens run to the end by
  `__testing.settleView()`) reached three ways: seeking to the step, playing
  into it from the step before, and stepping back to it. The three must be
  identical. The sample's last turn removes a function, `git mv`s a file and
  `git rm`s another, so the lifecycle is part of that comparison.

The invariant has already caught two bugs:

- The city's tweens finished in one frame, because A-Frame called the city's
  `tick`.
- See-through kept a fade computed halfway through a growth.

## Refreshes while playing (#465)

The dataset is republished on the same layout many times during a session:
after every re-analysis, every live revision and every functions read. A
refresh never redraws the city from scratch, and it must leave the scene as
the playhead had it:

- **The workers carry over** when the crew is the same (same lanes, colours,
  labels, parents): a hop in flight still lands and releases the transport.
  When actors joined, the workers and the hangar are rebuilt and the playhead
  is drawn again at once (`renderAt`, no animation). A live session waiting
  at its end counts as playing, so this is the common case, not an edge.
- **The floors are swapped and painted in the same call**, from the
  playhead's state recomputed on the new data (its floor order may differ).
- **A floor is the same floor** when path, name and its rank among the
  file's functions of that name match. Never its line: an edit above it
  moves it.
- **A file whose floors arrive for the first time** gets them standing (the
  city just learnt about them); only a function new to a file that already
  had floors is built in front of the viewer.
- **A building with floors but none standing keeps its block.**
- Core side, a functions refresh replaces only the files the provider
  answered for: an unreadable file (held open, analyzer error) or one past
  the per-refresh cap keeps its previous floors.

- **The playhead stays on its step.** Steps are not only added at the end:
  those of a sub-agent are read late and go where their time says, so the step
  under the playhead may have another number (`sameStepIn`).
- **The last steps are played** although they come with the news that the
  session ended, and a catch-up keeps its pace when the city is rebuilt.
- **What is watched live is what the same data shows when it is opened**: caps,
  outlines, turn rings, the tower and the bays are refreshed too.

Harness section (h) checks the first three rules, and
`run-agent-flow-harness.cjs --live` the last three.

## Known limits

- **Commands that change files without naming them** cannot be read from the
  command alone: formatters (`prettier --write`), `git reset`, `git stash`
  and code generators. The turn summary card (#1127,
  [turn-summary.md](turn-summary.md)) reports what each turn changed from the
  steps; comparing with a real `git diff` when the turn closes remains a
  possible follow-up for these commands.
- **A file deleted by the session** has no floors before its deletion,
  because its functions are not on disk any more. The exception is a moved
  file, which takes the floors of its new path.
- **The rest of a removed folder of more than 300 files** stays standing.
