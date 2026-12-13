# Code forecast

Story #618, part of epic #617; v2 and the multi-repository evaluation are
story #626. The sixth in-scene analysis (mode id `forecast`,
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
- **The Knowledge layer** (#640): the same city coloured by who knows each
  file, with orphaned files as grey ghosts and the truck factor; see
  [Knowledge layer](#knowledge-layer-640).
- **The Climate layer** (#988): one sky per district, fused from predicted
  failures (storm), knowledge held by one person (fog) and test evidence
  (sun); see [City climate](climate.md).
- **The Team layer** (#1008): the people of the project replay its Git
  history as ghosts over the city, with a timeline and a newcomer tour; see
  [docs/team-ghosts/README.md](../team-ghosts/README.md).

Reduced motion (`prefers-reduced-motion`) draws the same clouds standing still,
the rain frozen and a steady, dim bolt instead of flashes. Draw calls stay flat whatever the city size: one
instanced mesh for the plates, one for the buildings, one for the clouds, one
line-segment buffer for all the rain, a small fixed pool of bolts, one point
light and one sun sprite.

### Briefing tour (#646)

The panel's **Briefing tour** button (and voice "start the briefing") walks
the camera through the Project briefing's top items with a caption card per
stop; the server attaches the briefing to the forecast entity
(`briefingUrl`). See [docs/briefing/tour.md](../briefing/tour.md).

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
| Git log | `forecastGitLog.ts` | `git log --no-merges --numstat --summary -M --reverse`, capped at 5,000 commits (optionally pinned to a revision). Follows renames (`a => b` and `dir/{a => b}/x`) and deletions. Fix commits are recognised by their subject (v2: plus reverts) |
| Miner | `forecastMiner.ts` | Sliding windows, features and labels. Renames carry a file's history and labels |
| Model | `forecastModel.ts` | L2 logistic regression with standardisation, full-batch gradient descent, deterministic |
| Model v2 | `forecastStumps.ts` | Gradient-boosted decision stumps on the logistic loss (Newton leaves, shrinkage), deterministic, additive (#626) |
| Metrics | `forecastMetrics.ts` | precision@k, recall@k, AUC (Mann-Whitney, ties averaged) |
| Knowledge | `forecastKnowledge.ts` | Pure. Degree of authorship with recency, aliases, orphans, truck factor (#640) |
| Builder | `forecastBuilder.ts` | Pure. Learners (v1, v2 and the evaluation ablations), back-test, model choice, final fit, prediction, explanations, weather, ranks |
| Evaluation | `test/runners/run-forecast-eval.cjs` | `npm run forecast:eval`: the back-test over 8 pinned public repositories, results in `docs/forecast/eval/` (#626) |
| Learned predictor | `forecastSamples.ts`, `forecastLearned.ts`, `failurePredictorJob.ts` | A small language model fine-tuned on the project's own history, merged into the dataset as `learned`; `learnedRiskFor` is the one accessor. Design and experiment: [failure-prediction.md](failure-prediction.md) (#1033) |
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

## v2 (#626)

v1 was close to its naive baseline on Code-XR and had only ever been measured
there. v2 does three things: it measures every model on eight public
repositories with one protocol, it adds features and a second model, and the
product uses whichever model the project's own back-test prefers.

### Fix labels

v2 counts a commit as a fix when its subject has the v1 keywords **or it is a
revert** (`Revert ...`, `rollback`): a revert undoes a change that turned out
wrong. A first draft also counted `fixes #N` issue references in the message
body; it was dropped after reading the commits it added on jsoup (382 extra
"fixes", nearly all features such as *Added :has() selector ... Fixes #20*):
GitHub closes any issue with that phrase, so without the issue tracker it
does not mean "bug". The dataset says which labels it used (`fixLabels`:
`subject-reverts`; absent in v1 datasets, meaning `subject`). On the eight
evaluation repositories reverts add 1-6% fix commits, and their effect on the
scores is as small (see the two fix tables below).

### Features

The eleven v1 features, plus nine (`FORECAST_FEATURES_V2_EXTRA` in
`forecastModels.ts`). Every value is computed at the window boundary from
commits up to that boundary; a unit test mines a history and the same history
cut after a later window and checks that every feature of every earlier
boundary is identical.

| Id | Meaning | Model input |
|---|---|---|
| `recency` | Commits, exponentially decayed with a half-life of one window | log1p |
| `fixDensity` | Fix commits / (commits + 1), ever | as is |
| `ownership` | Share of its commits by its most frequent author | as is |
| `authorsAll` | Distinct authors ever | log1p |
| `churnTrend` | log1p(churn in the last window) - log1p(mean churn of the 2 before) | as is (signed) |
| `coChangeMax` | Highest confidence P(this file changes / partner changed) over partners that changed in the last window and shared at least 2 commits with it | as is |
| `coChangePartners` | How many such partners changed in the last window | log1p |
| `dirActivity` | Changes to sibling files (same directory) in the last window | log1p |
| `isTest` | Test file by directory or name convention | 0/1 |

Co-change pairs are counted from non-bulk commits of at most 30 files. The
dependency graph (fan-in, fan-out) is **not** a feature yet: it needs an
import scan of every file's content at every window boundary (`git cat-file
--batch` over ~10 x files blobs per run), which is the obvious next step but
did not fit this iteration (follow-up).

### Model

`forecastStumps.ts`: gradient boosting of decision stumps on the logistic
loss. Each round fits one stump (one threshold on one feature, two leaves)
to the current gradients with a Newton step (`-G / (H + lambda)`) and adds it
with shrinkage. Settings: 150 rounds, learning rate 0.1, lambda 1, at most
24 candidate thresholds per feature (quantiles of the training values), a
leaf needs a hessian sum of 3. Ties between splits go to the first feature
and threshold, so it is deterministic. Because every stump uses one feature,
the ensemble is **additive**: one step function per feature, and a file's
log-odds is the intercept plus one number per feature. Those numbers,
centred on the training average, are the reasons on the hover card.

Alone, the stumps rank the very top worse than the logistic regression on
some projects (on Code-XR the age stump learned a cohort of files created in
the same period, a pattern that did not hold in the next window). **The v2
model (`blend-v2`) is therefore the mean, in log-odds, of the v1 logistic
regression and the stumps.** Both halves are additive, so the blend is too:
the contribution of feature j is half the logistic one (for the v1 features)
plus half the stump one. A unit test checks that intercept plus contributions
equals the prediction.

### Which model a forecast uses

For each question the builder back-tests both candidates (`logistic-v1`,
`blend-v2`) on the project's own last 3 windows, then uses the one with the
higher back-test AUC; `blend-v2` is the default and keeps the job unless v1
beats it by at least 0.005 AUC, or when nothing could be scored. The winner
is refitted on every labelled window. The dataset adds, per question,
`model`, `modelLabel`, `selection` (why), `candidates` (both back-tests) and
`importance` (mean absolute contribution per feature over the forecast
files); `backtest` is now the chosen model's. Nothing was renamed: `coefficients`
are still the v1 logistic ones and `schemaVersion` stays 1, so the runtime
reads old and new datasets alike. The panel adds one line, for instance
*Model: logistic + boosted stumps (v2). AUC 0.67, v1 0.67*, or
*Model: logistic regression (v1)* for a dataset written before #626.

Choosing on the same folds the panel then reports makes the shown number
slightly optimistic (a maximum of two noisy estimates). With two candidates
and a margin the bias is small, but it is there.

## Multi-repository evaluation (#626)

```bash
npm run forecast:eval    # compile, then all 13 repositories -> docs/forecast/eval/
cd apps/vscode-extension
node test/runners/run-forecast-eval.cjs --eval-only --out /tmp/eval   # the 8 evaluation repositories only
```

Full, bare clones are cached in `~/.cache/codexr-forecast-eval`
(`FORECAST_EVAL_CACHE` or `--cache` override it); network is needed only the
first time. The whole run takes about one minute once cloned. Results:
[`eval/results.md`](eval/results.md) and [`eval/results.json`](eval/results.json)
(deterministic: two runs give the same file).

### Protocol

- **Repositories**, pinned on 2026-12-10 (SHAs in the script and in the
  results): excalidraw (TypeScript), axios and fastify (JavaScript), flask and
  requests (Python), gin (Go), gson and commons-lang (Java). 1.8k-10k
  non-merge commits; like the product, the newest 5,000 are read.
- **Development set**, kept apart: Code-XR, jsoup, cobra, httpx, ripgrep. v2
  (features, stump settings, the blend, the label rule) was designed looking
  only at these. The evaluation set was run once v2 was frozen and nothing
  was changed after seeing it. Dev results are in the tables for reference
  and never in a mean.
- **Back-test**: exactly the product's. Rolling origin over the last 3
  windows: train on every window before, score the files alive at the end of
  the held-out window's predecessor, compare with the window. Metrics per
  fold, averaged over folds, then over repositories (macro mean, each
  repository weighs the same).
- **Two horizons.** The product's (10 equal windows, so 164-454 commits per
  window here) and a short one of **100 commits** (`windowSize` miner
  option): on long histories the product horizon makes "will it change"
  nearly a given (base rate 0.61) and saturates precision@10.
- **Models**: the naive baseline (change: most commits in the last window;
  fix: most fixes in the last 3 windows), v1, v2 (`blend-v2`), and two
  ablations: the logistic regression on the v2 features (does the gain come
  from the features?) and the stumps alone (from the model?).
- **Labels**: v2 labels for both targets, plus the fix target again with the
  v1 labels, so the label change is not mistaken for a model gain.

### Results (mean of the 8 evaluation repositories; P@10 / R@10 / AUC)

| Horizon, question | Base rate | Naive | v1 | v2 | Logistic, v2 features | Stumps alone |
|---|---|---|---|---|---|---|
| Product, change | 0.614 | 0.99 / 0.111 / 0.762 | 0.99 / 0.111 / 0.781 | **1.00 / 0.111 / 0.782** | 1.00 / 0.111 / 0.777 | 1.00 / 0.110 / 0.772 |
| Product, fix | 0.261 | 0.82 / 0.219 / 0.802 | 0.85 / 0.228 / 0.813 | **0.86 / 0.233 / 0.816** | 0.85 / 0.224 / 0.809 | 0.84 / 0.226 / 0.804 |
| Product, fix (v1 labels) | 0.258 | 0.82 / 0.221 / 0.803 | 0.85 / 0.232 / 0.814 | 0.85 / 0.228 / **0.817** | 0.84 / 0.220 / 0.806 | 0.84 / 0.224 / 0.805 |
| Short (100 commits), change | 0.361 | 0.89 / 0.158 / 0.763 | **0.92** / 0.161 / 0.809 | 0.91 / 0.161 / **0.811** | 0.92 / 0.162 / 0.805 | 0.86 / 0.152 / 0.795 |
| Short, fix | 0.166 | 0.63 / 0.280 / 0.804 | 0.68 / 0.299 / **0.839** | 0.68 / 0.302 / **0.839** | **0.69 / 0.312** / **0.839** | 0.67 / 0.286 / 0.826 |
| Short, fix (v1 labels) | 0.166 | 0.63 / 0.281 / 0.804 | **0.68** / 0.297 / **0.838** | 0.67 / 0.300 / **0.838** | 0.67 / 0.300 / **0.838** | 0.66 / 0.302 / 0.829 |

Per repository, AUC wins / losses of v2 against v1: product change 3 / 5,
product fix 6 / 2, short change 7 / 1, short fix 4 / 4. Against the naive
baseline: 6 / 2, 7 / 1, 8 / 0, 7 / 1. The per-repository tables are in
`eval/results.md`.

### Discussion

- **Both models beat the naive baseline, clearly on AUC and modestly at the
  top of the list.** On the short horizon the AUC gain is about +0.045 for
  change and +0.035 for fix, in 7 or 8 of 8 repositories; precision@10 gains
  +0.03 (change) and +0.05 (fix). "Busy files stay busy" is a strong
  baseline, and a model that only reweights the same history cannot move far
  from it.
- **v2 does not meaningfully beat v1.** Its mean is higher in four of six
  rows, by 0.001-0.003 AUC and at most 0.01 P@10, with mixed per-repository
  wins. That is within fold-to-fold noise. The acceptance criterion asked
  for v2 to beat v1 or for the docs to say it does not: **it does not, by
  any margin worth claiming.** The product still defaults to v2 because it
  is never worse on the mean and its choice is checked per project.
- **The new features carry little that the v1 ones did not.** The logistic
  regression on the v2 features is level with v1 (better P@10 for short-horizon
  fixes, slightly worse AUC elsewhere). Ownership, co-change, sibling
  activity and test flags are mostly redundant with recent activity at this
  granularity.
- **The stumps alone are worse than the logistic regression**, and the blend
  only recovers v1's level: the extra flexibility mostly fits patterns that
  do not survive into the next window (concept drift).
- **Labels**: adding reverts changes nothing measurable; the `fixes #N` rule
  would have labelled features as fixes (jsoup) and was dropped.
- **Code-XR (dev) is the hardest project of all thirteen** (change AUC
  0.58-0.67 depending on the model and the window boundaries; the evaluation
  repositories range 0.67-0.95): a
  young, fast-moving history whose structure changed under it (the monorepo
  move, the IDE moved to its own branch). The naive baseline beats both
  models there at the short horizon. A forecast is most useful on projects
  whose past looks like their future.

### Threats to validity

- **Heuristic labels** (no SZZ blame, no issue tracker): a fix commit is
  credited to every file it touches, including tests and docs-adjacent code.
- **Few, small projects.** Eight repositories; requests has 42 source files,
  so its top 10 is a quarter of the project. Precision@10 is saturated at the
  product horizon (0.99-1.00 for change), which is why the short horizon is
  reported.
- **Three folds per project**: estimates are noisy; differences under ~0.01
  AUC should be read as ties. No significance test is claimed.
- **Sensitivity to window boundaries**: on Code-XR, three more commits
  (952 to 955) moved the change AUC of v1 from 0.629 to 0.665, because the
  windows shift. The tables are reproducible at the pinned SHAs, but a
  single project's number is not a stable property of the project.
- **Researcher degrees of freedom** were limited to the development set; the
  label rule was decided from jsoup (dev). The evaluation set was run once
  after v2 was frozen.
- **Selection bias of the product's choice** (see above); the evaluation
  reports each model separately, not the chosen one.
- **Survivorship**: only files alive at a boundary are scored.

## Results on Code-XR itself

v1 (#618), measured on 2026-12-10 on a full clone of `experimental/night-10dic`:
952 non-merge commits, 10 windows of 86 after a warm-up of 92, 99 fix commits,
1,170 files. Change P@10 0.667 (naive 0.600), AUC 0.629 (naive 0.634); fix
P@10 0.167 (naive 0.233), AUC 0.585 (naive 0.576).

v2 (#626), on a full clone of `night/n1-forecast` (955 commits, 106 fix
commits with reverts, 1,192 files, about 12 seconds), what the panel shows:

| Question | Model chosen | Base rate | Precision@10 (naive) | Recall@10 | AUC (naive) | Other candidate's AUC |
|---|---|---|---|---|---|---|
| Change | v2 blend | 0.31 | 0.667 (0.533) | 0.028 | 0.668 (0.642) | v1 0.665 |
| Bug fix | v1 logistic | 0.096 | 0.167 (0.233) | 0.016 | 0.636 (0.557) | v2 0.624 |

Weather: 10 storms, 86 rain, 389 cloud, 707 clear. The change model is now a
little above the naive baseline; the fix model ranks better than the naive
one overall (AUC) but not at its very top (P@10). The harness sample
(`test/manual/forecast/sample-dataset.json`) is this run, trimmed.

## Knowledge layer (#640)

A second layer of the same city: **who knows each file**, which files nobody
active knows any more, and the project's **truck factor**. The panel's
**Layer** row switches between *Weather* and *Knowledge*.

### What you see

- **Colour = main owner.** Each building takes the colour of the author with
  the highest degree of authorship over it. The palette is Okabe & Ito's
  colour-blind-safe set, assigned in the order of files owned (the first
  seven authors; the rest share a neutral grey), so it is stable for a given
  history. The caption's legend names the first five, with *(inactive)* for
  those who left.
- **Grey ghosts = orphaned files.** A file is orphaned when none of its
  significant authors committed anything in the last `inactiveWindows` (3)
  windows. Its building is desaturated and wrapped in one translucent shell
  (all shells are one instanced mesh).
- **The truck-factor banner** behind the city: *Truck factor 2: If A.M. and
  J.D. left, 63% of files would have no active owner.* With truck factor 0 it
  says how many files already have no active owner. The pinned file card
  (Show in XR, the risk lens, the briefing) never covers it (#651): both go
  through the shared label placer (`createLabelPlacer`, #611), the banner
  first and fixed (priority 0, padded by a small reserved band), the card
  second (priority 10), stepping to the nearest clear spot when it would
  cover the banner from where you stand. Both are registered as
  `facing: 'fixed'` planes, so the placer measures them on their own axis
  rather than as if they turned to the viewer. This holds close up too: after
  Show in XR flies the camera to a building (#635), the card can be a metre
  from the eye and cross its near plane; the placer clips it there, counts
  only what is inside the viewport, and when its usual ring of spots is not
  enough walks it again at wider steps. It never moves the card out of
  sight to do so: when no clear spot keeps it in view (the camera inches from
  the building), the card stays put and the banner's text steps back while
  the card covers it, returning as soon as the card is clear.
- **Hover**: the owners with their share of the file's recent commits,
  whether each is an owner (significant) or a contributor, who is inactive,
  and *Orphaned*, *Only one active person knows this file* or *N active
  owners*.
- **The panel** in Knowledge: authors by files owned (bars and counts, a
  colour dot each), the truck factor beside Avelino's all-time value, orphaned
  files, files with exactly one active owner, active authors, and the method.
  *Show names* toggles initials and names. Selecting an author highlights the
  files they are a significant author of and dims the rest.
- The weather (clouds, rain, bolts, glints, sun, flash light) is hidden and not
  ticked in Knowledge; the layer has no animation, so reduced motion needs no
  special case. It adds one draw call (the ghost shells) and a handful of
  a-text entities (banner, legend), none per building.

**Privacy.** Authors are referenced by index; the dataset stores each one's
display name and initials, never an email. The scene shows **initials by
default** (names on request). Names never leave the machine: the dataset
lives in the analysis folder and the scene is local. The scene's text font
covers Latin-1 and Latin Extended-A (#664), so names keep their accents; a
character outside it is folded to its base letter or shown as "?".

### Method

All of it is computed from the **same mining** as the forecast
(`src/core/forecast/forecastKnowledge.ts`): the miner now also records, per
file, who created it and every counted change (commit index and author), so
renames, deletions and the bulk-commit rule are exactly the forecast's. There
is no second `git log`. The log format gains `%an` as its last field
(`forecastGitArgs`); a log without it still parses.

- **Aliases.** Identities (email + name) are merged when they share a
  normalised name or a personal email. Shared robot addresses
  (`noreply@...`, `[bot]`) never merge two names. The display name prefers a
  full name ("Adrián Montes Linares") over a handle ("aMonteSl"). On Code-XR
  this turns four identities into the right two authors.
- **Degree of authorship** (Fritz et al. 2014, as used by Avelino et al. 2016):
  `DOA = 3.293 + 1.098 FA + 0.164 DL − 0.321 ln(1 + AC)`, with FA = created the
  file, DL = the author's changes, AC = everyone else's. **Recency:** each
  change weighs `2^(−age / halfLife)`, age in commits from the present,
  half-life `halfLifeWindows` (3) windows, so DL and AC are decayed counts.
  An author is **significant** when their DOA is above `threshold` (0.75) of
  the file's best; the best is always significant (the absolute 3.293 floor of
  Avelino et al. is dropped so every file has an owner). The **share** shown is
  the author's part of the file's decayed commits.
- **Active**: at least one commit (any file, bulk included) in the last
  `inactiveWindows` windows.
- **Truck factor** (Avelino et al.'s greedy algorithm): authors are ranked by
  the number of files they are significant for; remove them one by one until
  more than 50% of the files have no significant author left. The headline
  value treats inactive authors as already gone and removes only active ones
  (so it answers "who must stay"); `classic` is Avelino's value with everyone
  present. Files are the city's files (the analysed folder, code files only).

### Dataset fields (schemaVersion stays 1)

`ForecastDataset.knowledge`: `model` (`doa-recency`), `inactiveWindows`,
`halfLifeWindows`, `threshold`, `activeSince` (ms), `authors[]` (`name`,
`initials`, `commits`, `lastCommitAt`, `active`, `files`, `owned`), `files`,
`orphaned`, `singleOwner`, `truckFactor` (`value`, `authors[]`,
`orphanedShare`, `classic {value, authors}`). Each `ForecastFile.knowledge`:
`owners[]` (`author`, `share`, `doa` normalised, `significant`, at most four
listed), `main`, `orphaned`, `activeOwners`. Both are optional: a dataset from
before #640 still draws, and the Knowledge layer then asks for a Recompute.
`buildForecastDataset({ knowledge: false })` skips the layer (the forecast is
unchanged either way; a test pins it).

### Results

| Repository | Commits | Files | Truck factor (all-time) | Orphaned | One active owner |
|---|---|---|---|---|---|
| Code-XR (this repository, full clone) | 988 | 1239 | 1 (1): Claude | 0 | 759 (61%) |
| axios | 2104 | 308 | 1 (2) | 19 (6%) | 231 (75%) |
| flask | 3832 | 108 | 1 (2) | 2 (2%) | 82 (76%) |

Truck factors of 1 and 2 are what Avelino et al. found for most of the
popular GitHub projects they studied. On Code-XR the answer is literal: two
authors, and the one with most recent commits owns 53% of the files.

### For agents

`get_knowledge` (filter `all` / `orphaned` / `single-owner`, `path`, `limit`)
and two findings in `get_file_risk`: *nobody active knows it* (weight 2) and
*only one active person knows it* (weight 1, with "ask them to review"). See
[../agents/code-xr-mcp.md](../agents/code-xr-mcp.md).

### Limitations

- Commits are counted, not lines: a one-line fix counts as much as a rewrite
  (as in Fritz et al.'s model).
- Alias merging is a heuristic (name or personal email); two people with the
  same name merge, one person with two unrelated names and emails does not.
- Co-authors (`Co-authored-by:` trailers) are not credited; only the commit
  author is.
- `inactiveWindows` is in commits, not days: on a slow project three windows
  can span years.

### Test guide

- `test/analysis/forecastKnowledge.test.cjs`: DOA (coefficients, recency
  overtaking the creator), alias merging (names, personal emails, a shared
  `noreply@`), initials, the greedy truck factor (thresholds, authors already
  gone, empty city), a synthetic team history (owners, the departed author's
  orphaned files, single owners, truck factor 1 and all-time 2), the inactive
  window, the dataset fields (deterministic, no email, the forecast
  untouched) and the log name field.
- `test/analysis/forecastRuntime.test.cjs`: normalisation (and older
  datasets), banner sentences, owner colours, ghosts and dimming, the hover
  card and the panel model.
- `test/ai_agents/agentContextQueries.test.cjs`: `get_knowledge` and the
  knowledge findings of `get_file_risk`.
- Harness: `node test/runners/run-forecast-harness.cjs` runs a Knowledge
  scenario (screenshots `09`–`13`): weather hidden, owner colours, banner,
  hover rows, panel, names toggle, author highlight, synthetic orphans
  (ghost count), and back to the weather with the rain falling again. The
  #651 scenario then reveals every file from four cameras and asserts that
  the card and the banner never intersect on screen (projected rectangles),
  and pins one beside the banner (screenshot `14`). Then, from the pose of
  each of 8 fly-to flights (`FORECAST_FLY_TARGETS`), it pins the flown file
  and every file of the city and asserts that what the viewer sees of the
  card (its corners clipped at the near plane, projected, cut to the
  viewport, and intersected with the banner's as polygons) never covers the
  banner, that the flown file's own card stays in sight, and that from the
  four normal cameras the banner never has to step back; it logs how often
  it did close up (screenshot `15`).
- Manual (2 minutes, after the steps below): in the panel press
  **Knowledge**. Expected: no clouds, buildings in a few strong colours, the
  truck-factor banner behind the city, owner initials in the caption. Hover a
  building: owners and shares. Press **Show names**, then select an author:
  their files stay lit. Press **Weather**: the sky comes back. Close range
  (#651): in Knowledge, use **Show in XR** with fly on a building near the
  back of the city (the IDE flies by default), then reveal a few other files
  without moving. Expected: the card never covers the "Truck factor" banner;
  when it must, it steps further aside or up.

## Health timeline (#654)

How the project's health moved, not only where the risk is today: one point
per forecast window (the same 10 windows the model trains on), oldest first.

| Series | Meaning |
|---|---|
| `truckFactor` / `truckFactorClassic` | The Knowledge layer's truck factor at the end of the window: inactive authors counted as gone / everyone present |
| `orphaned` | Files with no active significant author at that point |
| `singleOwner`, `singleOwnerShare` | Files exactly one active person knows, and their share of the files alive then |
| `storms` | Files the fix model *of that time* would have called a storm (top 10 at twice the mean bug-fix probability, the city's own rule); `null` for the first two windows |

### Method

`buildHealthTimeline` (`src/core/forecast/forecastHealth.ts`, pure, shared by
both hosts) replays the forecast's own mining. There is **no second Git walk**:

- **Knowledge per window.** `buildForecastKnowledge` runs on the commits up
  to the window's last commit, over the files of that window's snapshot. Each
  file's change log (`touchIndex` / `touchWho`) is cut at that commit, so a
  later commit never leaks into an earlier point. The test that proves it:
  a history cut after window 4 yields exactly the first five points of the
  full run.
- **Storms per window.** The learner the forecast chose for the fix target is
  trained on windows `0..t-1`. Their labels come from windows up to `t`, all
  known at its end. It then scores the files at the end of `t` and applies
  `weatherFor`.
- **The last point is computed on the city's own files**, so it equals the
  dataset's `knowledge` block and the storms of today's city (asserted).
- `trend` is the headline sentence over the last 6 windows. It names the
  truck factor when it moved, otherwise the metric that moved most, with
  *(worse)* or *(better)*: "Truck factor went 3 -> 1 in the last 6 windows
  (worse)". It comes from `healthTrendSentence`, which the briefing uses too.

Cost: one fix model fit and one Knowledge pass per window. On `psf/requests`
(4,885 commits) the whole forecast builds in 1.2 s; on Code-XR's shallow clone
(281 commits, 1,268 files) in 7 s.

### Dataset fields (schemaVersion stays 1)

`ForecastDataset.health` is `{ model: 'replay-v1', windows, trend }`. Each
window carries `window`, `startAt`, `endAt`, `endCommit`, `files` and the
series above. It is absent in older datasets and when the Knowledge layer is
skipped (`knowledge: false`, the evaluation harness). The scene asks for a
Recompute when it is absent.

### Where it shows

- **Forecast panel, Health card** (`forecastRuntime/healthCard.js`): at the
  foot of the panel, in both layers. It shows the title ("Health over 10
  windows of 25 commits"), the trend in red, green or grey, and the shared
  health strip with the last window highlighted. The panel grew from 8.4 to
  10.0 m; its content sits 0.8 higher.
- **Project-evolution HUD** (`projectEvolutionRuntime/healthHud.js`): under
  the frame lines while the movie plays.
  - The line reads "Health, window 6 of 10. <trend>" and the strip highlights
    the window that holds the frame on show. The frame's window comes from its
    commit timestamp (else its day) via `CodeXRCommonRuntime.healthWindowAt`.
  - It reads the stable `/forecast/forecast.json` that `ForecastService`
    already writes, once per showing of the HUD. Without a forecast it shows a
    hint instead of the strip.
- **Shared strip**: `CodeXRCommonRuntime.createHealthStrip` /
  `healthStripModel`. It draws three rows (truck factor, orphaned, storms),
  one bar per window, and the current value with its change from the
  previous window.
- **Briefing**: the headline's `trend`, rendered as "Trend: ..." under the
  summary (docs/briefing/README.md).
- **Agents**: `get_health_timeline` (docs/agents/code-xr-mcp.md). It returns
  the trend, the per-metric trends, a table per window and the evolution
  movie's anomalies (#622) placed on their window.

### Results

| Repository | Commits read | Truck factor over the 10 windows | Orphaned | Headline |
|---|---|---|---|---|
| Code-XR (shallow clone) | 281 | 1 throughout | 0 -> 10 in the last window | Orphaned files went 0 -> 10 in the last 6 windows (worse) |
| psf/requests | 4,885 (cap) | 1 ... 1, 3, 2, 2 | 0 -> 2 | Truck factor went 1 -> 2 in the last 6 windows (better) |

### Test guide

- `test/analysis/forecastHealth.test.cjs` covers:
  - an author leaving drops the truck factor at the right window (window 5:
    her last commit is in window 2, inactive after 3);
  - no point sees a later commit;
  - the dataset block (deterministic, the last point equals the Knowledge
    layer, storms from the chosen model, skipped with `knowledge: false`);
  - trends and the headline sentence;
  - anomalies placed on windows.
- `test/analysis/healthRuntime.test.cjs`: the strip model, `healthWindowAt`,
  the Health card model and normalisation, and the HUD's frame-to-window
  model.
- `test/ai_agents/agentContextQueries.test.cjs` and `codexrMcpServer.test.cjs`:
  `get_health_timeline`. `projectBriefing.test.cjs`: the headline trend.
- Harness, forecast: `node test/runners/run-forecast-harness.cjs` checks the
  Health card (title, the host's trend, one bar per window and series, the
  last window highlighted, kept in Knowledge) and takes screenshots `20` and
  `21`. `FORECAST_DATASET=<file>.json` runs it on another full dataset.
- Harness, evolution: `node test/runners/run-project-evolution-harness.cjs`
  plays a movie whose three frames fall in three health windows. While it
  plays, the strip shows and the highlighted window follows the playhead
  (frames 1, 2, 3 -> windows 1, 2, 3).
  `EVOLUTION_MOVIE_DIR=<revision dir from buildEvolutionAnomalyShowcase.cjs>`
  with `EVOLUTION_HEALTH_DATASET=<forecast.json>` plays real data.
- Sample: `node test/manual/forecast/buildSampleDataset.cjs <repo>
  --health-only` refreshes the sample's `health` block only.
- Manual (2 minutes):
  1. Open the Forecast mode, then press **Recompute** if the panel's foot
     says so. The Health card shows the trend and three rows of bars.
  2. Open **Project evolution** and press play. Under the frame lines the
     health line names the window and the highlighted bar moves with the
     movie.

## Limitations

- **Heuristic labels.** A "fix" is a commit whose subject says fix, bug,
  hotfix, regression, crash, broken or repair, or a revert (an SZZ-like
  heuristic on the subject only, without blame). Repositories that do not
  write subjects that way get few or wrong fix labels.
- **v2 is not better than v1 in a way that matters** (see the evaluation).
  Both are modestly better than the naive baseline.
- **Concept drift.** On Code-XR the IDE moved to another branch partway
  through the history; the last windows look different from the ones the model
  learned on. Models trained on 10 windows cannot adapt quickly.
- **No dependency-graph features yet** (fan-in, fan-out, centrality).
- **Single-repository training.** No model transfer between projects, no
  tuning per project beyond choosing between two models.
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
prediction together with its reasons. v2 adds the multi-repository
evaluation harness, which is what a thesis chapter needs: a fixed corpus at
pinned commits, a development/evaluation split, ablations and both horizons.
Its main finding is negative and useful: richer history features and a more
flexible additive model do not beat a regularised logistic regression on the
same history by any meaningful margin. The obvious next features come from
the dependency graph (fan-in, fan-out, centrality), which this version does
not use yet.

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
- `test/analysis/forecastV2.test.cjs` (#626): the v2 fix labels, pinned
  git revisions, fixed-size windows, test-path detection, every v2 feature
  on a crafted history, **no leakage** (features at every boundary identical
  with and without the later history), stump thresholds and bins, the stump
  ensemble (learns a threshold, ignores a constant feature, deterministic,
  contributions add up), the additive blend, the model choice (margin,
  fallback) and the dataset and panel fields.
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
node test/runners/run-forecast-harness.cjs --tour     # only the Briefing tour (#646, docs/briefing/tour.md)
```

The harness loads `test/manual/forecast-harness.html` with
`test/manual/forecast/sample-dataset.json`, a trimmed real dataset of 410 files (with its Knowledge layer)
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
   baseline, a *Model: ...* line naming the model in use and the other
   candidate's AUC (#626), and *Trained on N commits*. Switch tabs: the two
   questions may use different models.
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

## In Agent Flow

Agent Flow joins the latest forecast to the agent's city: storms over the flagged buildings and a "Risky edit" alert when the agent writes into one. See [../agent-flow/forecast-weather.md](../agent-flow/forecast-weather.md) (#633).
