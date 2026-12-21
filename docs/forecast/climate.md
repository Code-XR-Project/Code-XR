# City climate

Epic #988 (stories #989-#993). The third layer of the Code Forecast city,
beside *Weather* (#618) and *Knowledge* (#640). Where *Weather* forecasts
each **file**, *Climate* gives each **district** (folder) of the city one sky,
fused from three health signals that the code alone does not show:

| Sky | Signal | Source |
|---|---|---|
| **Storm** | Failures are predicted there | A swappable risk source: Code Forecast's bug-fix model by default, a repo-trained predictor when it writes `.codexr/predictions/failure-risk.json` |
| **Fog** | Only one active person understands the code, or nobody active does | The Knowledge layer (degree of authorship, #640) |
| **Sun** | The code is well tested | A coverage report when the project has one; otherwise test evidence mined from the repository and its Git history |

A district shows one of five conditions: **storm in fog** (the worst: predicted
failures nobody else can fix), **storm**, **fog**, **sun**, or **fair**.

## Why a climate, not more colours

A building's colour already carries one metric per layer. Three more signals
as colours would turn the city into a legend-reading exercise. Weather is a
metaphor people read pre-attentively and at a distance, which is what a
headset needs: a storm cloud is visible from across the room, a colour shift
of a 2 cm building is not. CodeCity (Wettel & Lanza, 2007-2008) showed that
the city metaphor lets people locate structure quickly; Code-XR's own Weather
layer (#618) already uses per-file weather for the forecast. Climate moves the
metaphor up one level, to the neighbourhood, so it answers "which part of the
project is in trouble, and what kind of trouble" rather than "which file".

## The three signals

All three are intensities in 0..1, computed per file and aggregated per folder
weighted by `sqrt(max(12, loc))` (big files count more, but a 5,000-line file
does not drown its 30 neighbours). Code: `src/core/forecast/cityClimate.ts`.

### Storm: predicted failures (#989, #992)

Per file, from its failure probability `p` and the city's mean `m`
(`ratio = p / m`):

- a top-10 file with `ratio ≥ 2` is a storm file: `0.6 + 0.4 * clamp((ratio - 2) / 2)`;
- otherwise `0.5 * clamp((ratio - 1.25) / 1.5)`.

Per folder: the concentration `conc = weighted mean p / m`, storm
`clamp((conc - 1.2) / 1.3)`, raised to at least `0.45 + share` when storm files
are at least 10% of the folder's files. A storm is therefore **relative**: it
marks where failures concentrate, not that the project is buggy everywhere.

**The risk source is swappable.** `riskSources.ts` offers three, the first
usable one wins:

- `external`: `.codexr/predictions/failure-risk.json` in the analysed folder,
  for any other predictor (a CI job, a research prototype), format below;
- `lm-lora`: the fine-tuned failure predictor trained on the project itself
  (#1033, `forecastLearned.ts`, "Train failure predictor"), read from the
  forecast's `learned` block: its bug-fix probability for the files it scored,
  with the file's rank as first reason; files it never saw keep the forecast's
  number. The scene and the agents name the model, and say how many commits
  came after it was trained (`commitsSince`);
- `forecast-fix`: Code Forecast's bug-fix model (`pFix`), always available.

The external file:

```json
{
  "schemaVersion": 1,
  "model": "fine-tuned failure predictor v1",
  "generatedAt": "2026-12-12T22:00:00Z",
  "files": [
    { "path": "src/core/cart.ts", "pFailure": 0.42, "reasons": ["touched by 3 recent fixes"] }
  ]
}
```

Paths are relative to the analysed folder (backslashes and a leading `./`
are accepted; matching is case-folded). Files the predictor did not score
keep the forecast probability, so a partial file still works. An invalid file
(wrong schema version, no usable rows, unparseable JSON, larger than 16 MB) is
**ignored with the reason shown** in the panel and in `get_city_climate`; the
city falls back to the forecast risk instead of going blank.

### Fog: knowledge held by one person (#989)

Per file: `1` when orphaned (no active owner), `0.75` with exactly one active
owner, `0` otherwise. Per folder: `share` = weighted share of foggy files,
fog `clamp((share - 0.3) / 0.45)`. The reason names the person ("known by one
person (B.D.)") when one author holds most of it.

**Solo projects.** With one active author, every file has one owner, so
single ownership is no signal. Then only orphaned files (nobody active) bring
fog. This is an open decision: see below.

### Sun: test evidence (#990)

Per file, `score` in 0..1, then sun `clamp((score - 0.4) / 0.45)`:

1. **Coverage report** (preferred): line coverage of the file from the newest
   readable report among `coverage/lcov.info`, `lcov.info`,
   `coverage/coverage-final.json`, `coverage/coverage-summary.json`,
   `coverage.xml`, `coverage/cobertura-coverage.xml`,
   `target/site/jacoco/jacoco.xml`, `build/reports/jacoco/test/jacocoTestReport.xml`
   (LCOV, Istanbul, Cobertura, JaCoCo; `coverageParsers.ts`). Paths are matched
   on the longest unambiguous suffix. A report older than the newest commit is
   used but marked **stale**. A report speaks only for the **languages it
   covers** (the extensions of the city files it lists, #1060): a file of such
   a language that it does not list was loaded by no test (0%), while a file of
   another language (TypeScript next to a coverage.py report) falls back to the
   history below, and the label says so ("… (the Git history for the languages
   it does not cover)"). A district speaks in line coverage only when all its
   files come from the report.
2. **History** (no report, or a language the report does not cover): a file has test evidence when a test file is
   *named after it* (`cart.ts` ↔ `cart.test.ts`, `test_cart.py`, `CartTest.java`,
   `index.ts` ↔ its folder name) or *names it* (an import, `require` or path
   string in a test file, `testReferences.ts`). Its score is then
   `0.55 + 0.45 * co`, where `co` is how often its commits also touched a test
   file **relative to the project's own habit** (`min(1, share / max(0.4, projectShare))`).
   Co-change alone, without a named test, gives at most `0.25`: a project that
   commits tests in nearly every commit must not paint every file sunny.
   Co-evolution of production and test code is the signal of Zaidman et al.,
   "Studying the co-evolution of production and test code in open source and
   industrial developer test processes through repository mining" (EMSE, 2011).

Per folder: the weighted mean score, sun `clamp((mean - 0.45) / 0.35)`. Test
files themselves carry no sun of their own (they are the evidence).

### The condition

Threshold `0.45` (`CLIMATE_CONDITION_THRESHOLD`): storm ≥ 0.45 and fog ≥ 0.45
make *storm in fog*; then storm; then fog; sun ≥ 0.45 **and** storm < 0.25
(`CLIMATE_CALM_THRESHOLD`) makes *sun* (a well-tested district that keeps
failing is not sunny); anything else is *fair*. Every entry carries short
reasons, the shown condition's first ("Storm: 2.6x the average failure risk,
3 storm files"; "Fog: 10 of 10 files known by one person (C.)"; "Sun: 95% line
coverage").

## What you see in the scene (#991)

The **Layer** row gets a third button, *Climate*. In it:

- **Districts.** The city is cut into at most 64 districts (`climateCells` in
  `climateLayer.js`): the largest folder is split into its children while it
  holds more than 3% of the city and the cut still fits, so a huge `src/` does
  not become one sky. Buildings are tinted by their district's condition.
- **Storm**: a dark low cloud deck, rain, and at most **4** lightning bolts in
  the whole city.
- **Fog**: banks of low, pale puffs that stay **under the district's skyline**,
  so they never hide another district's sky or the labels.
- **Sun**: faint, narrow shafts of light and a warm tint on the buildings.
- **Labels**: up to six plates over the notable districts ("core/cart - Storm"),
  stacked so they never overlap.
- **Hover** a building: its district's condition and why, then the file's own
  failure risk, owners and test evidence.
- **The panel**: districts by severity (storm in fog first), the counts per
  condition, the three sources (which risk model, which test evidence, the
  fog rule) and, when an external predictions file was ignored, why. Choosing
  a row flies to the district and dims the rest.

### Comfort and accessibility

- **Lightning** is rate-limited city-wide: one fading stroke at a time, at
  least 1,400 ms apart, 260 ms each, so it stays well under the three flashes
  per second of WCAG 2.3.1 (*Three Flashes or Below Threshold*) and is never a
  strobe in a headset.
- **Reduced motion** (`prefers-reduced-motion` or the scene's motion toggle):
  everything is static; bolts stay visible at half opacity so the storm still
  reads, rain and fog stop drifting.
- Nothing moves the camera except an explicit choice in the panel.
- Fog is semi-transparent and low, never a full-screen effect.

### Performance budget

Everything is built once per dataset with instanced meshes: one instanced
mesh per cloud deck kind (≤ 280 puffs), fog (≤ 360 puffs), rain (line
segments), bolts (≤ 4 ribbons) and shafts (one cylinder each, ≤ the sunny
districts among the 64 cells), and one shared point light for the flash. The
per-frame tick allocates nothing; on the Code-XR repository itself (410
files, 60 districts) the layer adds well under a millisecond per frame in the
forecast harness.

## For AI agents (#993)

`get_city_climate` (Code-XR MCP server, VS Code and IDE): without a path, the
worst folders first with their reasons and the three sources; with a file or
folder, its sky and why. `get_file_risk` adds one line ("City climate: the
file is storm; its folder core is storm.") and `get_analysis_status` counts
the stormy folders.

## Data

`ForecastDataset.climate` (`climate-v1`, `src/core/forecast/climateModels.ts`):
`risk` (source info), `tests` (source info), `knowledge` (`available`,
`activeAuthors`, `solo`), `project` and `folders[]` (each `storm`, `fog`,
`sun`, `condition`, `reasons`, plus `path`, `files`, `loc`), `thresholds`.
Each `ForecastFile.climate` adds `risk`, `riskRank`, `tests`, `activeOwners`,
`orphaned`, `isTest`. A forecast computed before the climate existed has no
`climate`: the Climate button then says so and asks for a recompute.

Code: `src/core/forecast/` (`climateModels`, `cityClimate`, `coverageParsers`, `coverageFinder`, `testEvidence`, `testReferences`, `riskSources`, `forecastClimate`; pure except the two readers, vscode-free, bundled by both hosts),
`forecastService.ts` (finds the coverage report, reads the test references
and the external predictions), `templates/components/codexr/forecast/forecastRuntime/climateLayer.js`.

Tests: `test/analysis/cityClimate.test.cjs` (model, parsers, sources),
`test/analysis/forecastClimateRuntime.test.cjs` (scene helpers),
`test/ai_agents/agentContextQueries.test.cjs` (MCP query),
`node test/runners/run-forecast-harness.cjs --climate` (the scene in a real
browser: layer, cut, bolts, flash rate, fog under the skyline, hover cards,
panel, focus, reduced motion, an old dataset).

## Limitations and open decisions

- **Relative storms.** A storm says "more than the rest of this project", not
  "buggy". A uniformly buggy project shows few storms.
- **History-based sun is an estimate.** Named tests and co-change say a test
  exists and evolves with the code, not that it covers the code. A coverage
  report always wins.
- **Solo projects** get fog only from orphaned files. An alternative is fog
  from code nobody touched in a long time (forgotten code), not yet tried.
- **Mixing sources.** An external predictor's probabilities and the forecast's
  are on different scales; a partial external file mixes them.
- **District cut** (64 cells, 3%) was tuned on Code-XR and a few demo
  projects; a headset check with real users is pending.
