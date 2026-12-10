# Code forecast

Story #618, part of epic #617. The sixth in-scene analysis (mode id `forecast`,
controller view `forecast`, accent `#38bdf8`). It predicts **which files will
change next** and **which will need a bug fix**. The model is trained on the
project's own Git history, and the result is drawn as weather over a code city
on the analysis table.

It is a small, honest first step towards the machine-learning line of the
author's thesis (prediction over a project's Git history and dependency graph).
It is not that research: it is a transparent baseline that the research can
be measured against.

## What you see

- **The city.** A squarified treemap of the analysed folder. Folders are
  plates, files are instanced buildings. Height follows cyclomatic complexity
  when at least half the files have it (the classic analysis ran), otherwise
  lines of code. Colour is the bug-fix risk, on a ramp from slate (low)
  through amber to red (high).
- **The weather**, one rule per file (see `weatherFor` in `forecastBuilder.ts`):
  - **Storm**: a top-10 bug-fix file whose `pFix` is at least
    `max(0.04, 2 x mean pFix)`. It gets a dark cloud, heavy rain and
    lightning (ribbon bolts and one shared flash light).
  - **Rain**: a likely change: rank ≤ `max(10, 8% of files)` and `pChange` at
    least `max(0.08, 1.5 x mean pChange)`. A grey cloud with rain.
  - **Cloud**: `pChange` above the mean. A thin overcast, drawn only over the
    largest few of them.
  - **Clear**: everything else. The calmest large files get a sun glint.
- **The forecast panel** (controller view `forecast`): Bug-fix and Change
  tabs, the top 10 with probability bars and weather dots, the back-test
  (precision@10 and AUC beside the naive baseline, recall@10, base rate,
  lift at 10, how many file-windows were scored), "Trained on N commits", and
  a Recompute button. Choosing a row focuses its building.
- **Hover** a building: a card with the path, both probabilities, both ranks,
  the recent activity, and the three strongest reasons for each model.

Reduced motion (`prefers-reduced-motion`) draws the same clouds standing still,
the rain frozen and a steady, dim bolt instead of flashes. Draw calls stay flat whatever the city size: one
instanced mesh for the plates, one for the buildings, one for the clouds, one
line-segment buffer for all the rain, a small fixed pool of bolts, one point
light and one sun sprite.

### Fly to (#635)

Clicking a row of the top 10 pins its file and, on a desktop screen, flies the camera to that building (from higher up and farther back than the other fly-tos, so the street around it stays in the picture; the hover card shows above it). Clicking the pinned row again unpins it without moving the camera; clicking a building pins it without flying (it is already under the pointer). Voice "focus on <file>" uses `CodeXRForecastRuntime.flyToFile(path)`. Never in VR / AR; a cut under reduced motion; any movement key, the wheel or a drag hands the camera back. Details: [docs/xr/fly-to.md](../xr/fly-to.md). Harness: `run-forecast-harness.cjs` checks the landing (camera on the framing pose, looking at the building's box centre), the hand-back, that unpinning does not fly, `flyToFile` and the reduced-motion cut; stills `07-fly-before.png` / `08-fly-after.png`.

## Pipeline

```
git log --numstat ──► ForecastCommit[] ──► mineForecastHistory ──► samples per window
                                                                         │
classic data.json (loc, complexity) ─────────────────────────────────────┤
                                                                         ▼
                 forecast/forecast-<rev>.json ◄── buildForecastDataset (fit, back-test, predict)
                 + room entity `forecast` ──► forecastRuntime.js
```

| Layer | Where | Notes |
|---|---|---|
| Dataset contract | `src/core/forecast/forecastModels.ts` | No imports. `schemaVersion` 1. `status` is `ready` or `insufficient-history` (with a message) |
| Git log | `forecastGitLog.ts` | `git log --no-merges --numstat --summary -M --reverse`, capped at 5,000 commits. Follows renames (`a => b` and `dir/{a => b}/x`) and deletions. Fix commits are recognised by their subject |
| Miner | `forecastMiner.ts` | Sliding windows, features and labels. Renames carry a file's history and labels |
| Model | `forecastModel.ts` | L2 logistic regression with standardisation, full-batch gradient descent, deterministic |
| Metrics | `forecastMetrics.ts` | precision@k, recall@k, AUC (Mann-Whitney, ties averaged) |
| Builder | `forecastBuilder.ts` | Pure. Back-test, final fit, prediction, explanations, weather, ranks |
| Service | `forecastService.ts` | One per scene. Runs git, joins the classic metrics, writes `forecast/forecast-<rev>.json` and `forecast/forecast.json`, publishes the entity |
| Room bridge | `src/core/server/analysis/forecastBridge.ts` | `forecast-run` {force}, `forecast-state-request` → `forecast-state`, `forecast-error`. Any peer may start the first run; only this machine may force a recompute |
| Host wiring | `src/core/server/analysis/forecastHostWiring.ts` (`wireForecast`, one slot in `AnalysisFeatureHost`) | Folder and project analyses only. A file analysis gets *Code forecast needs a folder or project analysis.* |
| Browser runtime | `templates/components/codexr/forecast/forecastRuntime/` | Multi-part runtime assembled to `forecastRuntime.js`, loaded after `agentFlowRuntime.js` |

All of `src/core/forecast/` is vscode-free and uses erasable TypeScript only,
like `core/agent-flow/`, so the IDE can import it as-is. Its only dependency
outside the folder is `core/history/gitLineStream` (pinned in
`test/tooling/folderDependencies.json`).

## Method

### Windows

The history (non-merge commits, oldest first) is cut into `K` equal windows of
`W` commits, after a warm-up:

```
K = min(10, floor(n / 15) - 1)      W = floor(n / (K + 1))      warm-up = n - K * W
```

Fewer than 4 windows (under 75 commits) gives `status: insufficient-history`
and the message *Code forecast needs more history: N commit(s) found, at least
75 are needed...*. A folder outside any Git repository gives *Code forecast
learns from Git history, and this folder is not inside a Git repository.*
Both are shown on the table instead of a city.

A sample is one file at the end of one window. Its labels are whether the file
**changed** in the next window and whether a **fix** commit touched it in the
next window. Commits that touch more than 100 files (formatting, moves,
licence headers) apply their renames and deletions but count nothing.

### Features

Eleven, all `log1p`-transformed and then standardised on the training set:

| Id | Meaning |
|---|---|
| `changesRecent` | Commits touching the file in the last window |
| `changes3w` | Commits in the last 3 windows |
| `churn3w` | Lines added plus deleted in the last 3 windows |
| `authors3w` | Distinct authors in the last 3 windows |
| `fixes3w` | Fix commits in the last 3 windows |
| `fixesAll` | Fix commits ever |
| `changesAll` | Commits ever |
| `age` | Commits since the file appeared |
| `idle` | Commits since it last changed |
| `size` | Net lines (from the history; the classic LOC is used for display only) |
| `coupling` | Mean number of other files in the commits that touched it |

### Model

Logistic regression with an L2 penalty (`lambda` 1), full-batch gradient
descent (rate 0.5, 600 iterations), started from the base-rate logit. No
randomness, so two runs on the same history give the same file byte for byte.
One model per target (change, fix).

**Explanations.** For each file the contribution of a feature is its
coefficient times the file's standardised value. The card shows the three
largest positive contributions above 0.05, which is what "why this file" means
for a linear model.

### Back-test

Rolling origin over the last 3 folds: for each fold `t`, train on windows
`0..t-1` and test on window `t`. The panel shows the macro average:
precision@10, recall@10, AUC, base rate, and the same numbers for a naive
baseline (change: most commits in the last window; fix: most fixes in the
last 3 windows). The final model is trained on every labelled window and
predicts the window after the present.

## Results on Code-XR itself

Measured on 2026-12-10 on a full clone of `experimental/night-10dic`
(the shared container clone is shallow): 952 non-merge commits, 10 windows
of 86 commits after a warm-up of 92, 99 fix commits, 4 authors, 26 bulk
commits skipped, 1,170 files forecast. About 10 seconds.

| Target | Base rate | Precision@10 (naive) | Recall@10 | AUC (naive) |
|---|---|---|---|---|
| Change | 0.31 | **0.667** (0.600) | 0.026 | 0.629 (0.634) |
| Bug fix | 0.095 | **0.167** (0.233) | 0.017 | 0.585 (0.576) |

3 folds, 2,494 file-windows scored, 772 changes. Weather: 10 storms, 84 rain,
382 cloud, 694 clear. The top bug-fix file is
`src/core/server/collaboration/collaborationRoomServer.ts` (53%).

**Read honestly:** the change model is about as good as "the files that
changed last window change again". The fix model is a weak signal: 1.8x the
base rate in its top 10, slightly better than the naive baseline on AUC and
worse on precision@10. These numbers are shown in the panel so nobody has to
take the weather on trust.

## Limitations

- **Heuristic labels.** A "fix" is a commit whose subject says fix, bug,
  hotfix, regression, crash, broken or repair (an SZZ-like heuristic on the
  subject only, without blame). Repositories that do not write subjects that
  way get few or wrong fix labels.
- **Concept drift.** On Code-XR the IDE moved to another branch partway
  through the history; the last windows look different from the ones the model
  learned on. A linear model trained on 10 windows cannot adapt quickly.
- **Small, single-repository training.** Four authors and one project. No
  model transfer between projects, no tuning per project.
- **Survivorship.** Only files that exist at the present are forecast; files
  deleted in a window still train the model but are never drawn.
- **No automatic refresh on new commits.** The forecast is computed when the
  mode first opens, and again on Recompute. A source change does not re-run it.
- **Not in the offline export.** An exported dashboard does not include the
  forecast yet.
- **Recall@10 is small by construction** when hundreds of files change per
  window. Precision@10 and AUC are the meaningful numbers.

## Relation to the thesis line

The thesis proposal (shown on the website's *What's next* section) is about
machine learning over a project's Git history and dependency graph: change
prediction, architectural evolution and anomaly detection. Code forecast covers
the first of those with the simplest model that can be explained building by
building. It gives the research three things: a dataset builder (windows,
labels, features) that a stronger model can reuse, a back-test protocol with
naive baselines that any new model has to beat, and an in-scene way to show a
prediction together with its reasons. The obvious next features are from the
dependency graph (fan-in, fan-out, centrality), which this version does not use.

## Test guide

### Automated

- `test/analysis/forecastCore.test.cjs`: git log parsing (renames, deletions,
  quoted paths), the window plan, features and labels, the logistic model
  (convergence, determinism, standardisation), the metrics, and the dataset
  builder (insufficient history, ranks, weather, explanations, prefix
  stripping).
- `test/analysis/forecastRuntime.test.cjs`: the runtime in a vm (treemap,
  weather rule, panel model, tooltip model, entity normalisation, reduced
  motion), the room bridge and the host wiring.
- `test/analysis/controllerViewMapSync.test.cjs` and
  `test/analysis/launchTransaction.test.cjs` carry the `forecast` rows.

### Harness

```bash
cd apps/vscode-extension
npm run compile-tests
node test/manual/buildAssembledRuntimes.cjs
node test/runners/run-forecast-harness.cjs            # assertions + screenshots
node test/runners/run-forecast-harness.cjs --video    # also records 08-weather.webm
node test/runners/run-forecast-harness.cjs --serve    # leaves the page open
```

The harness loads `test/manual/forecast-harness.html` with
`test/manual/forecast/sample-dataset.json`, a trimmed real dataset of 403 files
generated from Code-XR's own history
(`node test/manual/forecast/buildSampleDataset.cjs <repo>`). Screenshots go to
`output/forecast-harness/screenshots/` (`FORECAST_SHOT_DIR` overrides it).

### Manual, in a real scene (about 5 minutes)

1. Open a real Git project in VS Code (Code-XR's own repository works well;
   make sure it is not a shallow clone, `git rev-parse --is-shallow-repository`).
2. Run **Code-XR: Analysis > Analyze Project (XR)** and open the scene.
3. In the mode switcher on the table, pick **Code forecast**. The table turns
   dark blue and shows *Learning from the Git history of this folder...* for a
   few seconds.
4. Expected: a city with a few storm clouds and lightning, rain over the busiest
   files, a thin overcast, sun glints on calm large files. The panel at the
   table's corner shows the Bug-fix top 10, the back-test beside the naive
   baseline and *Trained on N commits*.
5. Rest the pointer on a storm building: the card shows both probabilities,
   ranks and the reasons (for instance *bug-fix commits ever* and *commits in
   the last 3 windows*).
6. Click the Change tab: the list and the colours switch to change
   probability. Click a row: its building is highlighted and its card opens;
   click the row again to release it.
7. Press **Recompute**: the status line shows the run, the result is the same
   (the model is deterministic).
8. With reduced motion on in the OS, reload: clouds and rain stand still and
   each storm keeps one steady, dim bolt.
9. Analyse a single file and pick Code forecast: the table says
   *Code forecast needs a folder or project analysis.*
10. Analyse a folder that is not in a Git repository: the table says
    *Code forecast learns from Git history, and this folder is not inside a
    Git repository.*
11. With a second person in the room, both see the same forecast (shared
    entity `forecast`). The host's Recompute refreshes it for both; a remote
    guest's Recompute is refused with *Only the person hosting this room can
    recompute the forecast.*

Manual check for the fly-to: open the panel, click row 1 of the top 10; the camera flies to that building and stops in front of it with its card above. Press W during a flight: it stops there. Click the same row again: the pin goes, the camera stays.
