# Agent Flow meets Code Forecast: storms over risky files

Story Code-XR#633 (epic #617, Night 10-Dec). Builds on Code Forecast (#618,
[../forecast/README.md](../forecast/README.md)) and Agent Flow (#319).

## What it does

While an AI agent works in Agent Flow, the agent's city shows the project's
code forecast as weather:

- **Clouds over the flagged buildings.** A storm (dark cloud, heavy rain) over
  every file the forecast calls a storm (a top bug-fix risk), a grey rain cloud
  over the likeliest changes, a pale cloud over a few more. The same rules as
  Code Forecast's own city (`weatherFor` in `forecastBuilder.ts`); the weather
  is decided by the server, never recomputed here.
- **Risky edit.** When a write step (edit, create, a `git rm`/`mv`) lands on a
  storm building, lightning strikes it (a bright bolt from its cloud, a glow
  and a ring on the roof, the cloud lit from inside) and a **Risky edit** card
  shows over it while the playhead is on that step:
  `parser.ts` / `Risky edit: 46% bug-fix risk, 3 recent fixes`, then rows:
  bug-fix risk, change risk, fix rank, storms touched this turn, and the three
  strongest reasons of the fix model (`Fixes 3w 3`, `Commits 3w 12`, `Churn 3w 444`;
  `3w` is the last three forecast windows).
- **Turn summary.** A line under the current step in the controller:
  `Forecast: 5 storms  -  This turn touched 2 storm files (1 written)`, amber
  once the turn has written into a storm file. It counts the playhead's turn up
  to the playhead (the timeline is a time machine, see [timeline.md](timeline.md)).
- **Forecast toggle** in the Agent flow controller (sixth view toggle). On by
  default; drawn disabled when the server has no forecast. Off hides the
  weather, the card and the line ("Forecast hidden"), and the Director stops
  treating risky edits as urgent.
- **Director** ([director.md](director.md)): a risky edit is an urgent
  close-up (priority 3, cuts in after the interrupt hold), captioned
  `Risky edit → main agent writing parser.ts (46% bug-fix risk)`.

## Host side: one source of truth

`src/core/agent-flow/agentFlowForecast.ts` (pure, host-neutral) joins the
folder's latest `ForecastDataset` to the Agent Flow dataset:

- **Paths**: both are relative to the analysed root. Keys are normalised
  (forward slashes, no leading `./` or `/`, collapsed `//`); an exact match wins,
  then a case-insensitive one (Windows, macOS).
- **Renames**: a file the agent moved (a step's `moves` [from, to], in step
  order) keeps the forecast of the path it came from when its new path has
  none (`forecastPath` records the old one). Renames in Git history are already
  followed by the forecast miner.
- **Only flagged files** (storm, rain, cloud) are listed, with the
  probabilities, ranks, recent commits/fixes and the top three reasons (the fix
  model's for a storm, the change model's otherwise).
- **Risky edits** (`riskyEdits`: seq, turn, file) and **per turn** storm files
  touched / written (`turns`) are computed once here; the runtime recomputes the
  same counts up to the playhead.
- **Missing forecast**: no forecast service, or one never asked for: no
  `forecast` block. Computing: `status: 'loading'`. Failed, or too little
  history: `status: 'unavailable'` with the message. A recompute in flight keeps
  the previous forecast.

The dataset gets `forecast?: AgentFlowForecast` (`agentFlowModels.ts`).

`AgentFlowService.setForecastSource(source)` wires a forecast in;
`agentFlowHostWiring.ts` adapts the server's `ForecastService` (it now keeps its
last dataset in memory, `getDataset()`), and `analysisFeatureHost.ts` links the
two slots after both are wired (`linkAgentFlowForecast`). Behaviour:

- Opening a session computes the forecast **once, in the background**, when
  none exists (`ensure`): Agent Flow never waits for it, the city comes first
  and the weather arrives with a later dataset revision.
- Only this machine opens sessions (`agent-flow-open` is local-only in
  `agentFlowBridge.ts`), so a remote guest never starts a git run. `ensure`
  never forces a recompute (that stays the forecast bridge's local-only
  `forecast-run {force}`), and a failed forecast is not retried behind the
  person's back.
- A new forecast (the entity changes) rebuilds the open session's dataset.
- Any error in the join leaves the dataset without weather; Agent Flow never
  fails because of it.

## Runtime: `agentFlowRuntime/forecastWeather.js`

A part of the assembled Agent Flow runtime (after `mcpSky.js` in
`manifest.json`). Draw calls, whatever the city size:

| Layer | Draw |
|---|---|
| Clouds | one `InstancedMesh` of flattened puffs (6 per storm, 5 per rain, 3 per cloud cell), instance colours |
| Rain | one `LineSegments`, positions rewritten in place |
| Bolts | a pool of two meshes sharing one unit bolt geometry, scaled down to the roof (one for strikes, one for the ambient flicker) |
| Impact | one additive sprite on the struck roof |

Caps: every storm up to 14, the top 10 rain cells, the top 6 clouds.

**Sky band.** Clouds fly at `cloudAltitude(v)` = skyline + `SKY.cloudLift`
(0.21 m) in `skyLayers.js`: above the UFO lane (+0.12) and below the legend
cards (+0.3), so they never cover a saucer, a card or a planet. A puff is at
most about 0.05 m tall, so the band holds (unit-tested). The band follows the
skyline like the others (the floor accordion lifts it).

**Playhead.** Which cells stand (a building not yet created or deleted at the
playhead has no cloud), the card and the charged storm are recomputed from the
playhead in `updateForecastWeather` (called with the other overlays), so seeking
and playing give the same result. A new risky edit strikes once (the same step
redrawn does not strike again).

**Card.** A third legend role, `risk`, through the existing legends system
(`ensureLegend`, `fillLegend`, `layoutLegends`) and the shared label placer
(priority 9, it keeps its spot before the pinned card). Plain ASCII: the
scene's MSDF font has no middle dot.

**Reduced motion.** Still clouds, still rain, no flicker, no strike: a steady,
dim bolt and glow over the risky edit's building while the playhead is on it.

**No per-frame allocation.** The frame loop (`tickForecastWeather`,
`placeForecastClouds`, `placeForecastRain`, `paintForecastClouds`) reuses one
matrix and three colours; a test greps those functions for allocations.

## Tests

- `test/analysis/agentFlowForecast.test.cjs`: the join (slashes, `./`, case,
  exact over folded, renames by the agent, risky edits, per-turn counts, missing
  / idle / loading / failed / insufficient-history forecasts, a recompute in
  flight), the service (computes once on open, rebuilds when the forecast
  lands, writes it into the dataset file, unlinks cleanly) and the adapter
  (never retries an error, joins a running one).
- `test/analysis/agentFlowForecastRuntime.test.cjs`: normalisation, cells and
  caps, risky edit per step, the turn summary against the server's counts, the
  card and the controller line, the cloud band, the Director's urgent shot,
  the manifest and the allocation check.
- Harness: `node test/runners/run-agent-flow-harness.cjs --forecast` opens
  `test/manual/agent-flow/forecast-dataset.json` (the sample session plus a
  hand-made forecast joined by the real core; regenerate with
  `node test/manual/agent-flow/forecastSample.cjs` after `npm run compile-tests`).
  It checks the cells and the band, the strike and the card on the first risky
  edit, seek = play on the second, the toggle, a deleted building losing its
  cloud, reduced motion, a forecast landing after the city, and a dataset with
  none. Screenshots `28-forecast-city-weather`, `29-forecast-risky-edit-strike`,
  `30-forecast-controller`.

## Both hosts

All of it is shared: core (`agent-flow/agentFlowForecast.ts`,
`agentFlowService.ts`, `forecast/forecastService.ts`,
`server/analysis/agentFlowHostWiring.ts`, `analysisFeatureHost.ts`) and the
runtime. The IDE gets it with the same files.

In the IDE (#633 port, branch `night/n15-ide-flow-forecast`) nothing is wired
by hand: the IDE's analysis servers are the core's `httpServer`, whose
`AnalysisFeatureHost` calls `linkAgentFlowForecast` after wiring both slots, and
every IDE chat is an Agent Flow source (`apps/ide/src/main/agentSessions/agentFlowFeed.ts`),
so "Watch in XR" on a chat shows the weather. Acceptance:
`acceptance/scenarios/ide/ideFlowForecast.scenario.mjs` (`ide-flow-forecast`):
a local mock agent edits the demo lab's hottest file, Watch in XR, then the
joined forecast, the weather, the strike, the card, the turn line and the
Director's urgent close-up are checked in the scene served by the IDE.
