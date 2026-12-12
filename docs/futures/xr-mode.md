# Alternative futures in XR (the `futures` analysis mode)

Story FU5 (#1006) of epic #997. Before a big change, an agent implements it
in two to four ways at once (futures A to D), each in its own disposable git
worktree; Code-XR measures every result against the same base commit
(`apps/vscode-extension/src/core/futures/`). The `futures` mode is the
seventh in-scene analysis type: it puts the base city and one city per future
side by side on the analysis table so the person can see, file by file, what
each alternative would do to the code, and adopt one from the headset.

It is built in the shared core and the scene runtimes, so it works the same
in the VS Code extension and the Code-XR IDE. Folder and project analyses
only; a file analysis gets the reason "Alternative futures need a folder or
project analysis."

## What the scene shows

- **One ground plan for every city.** A squarified treemap of the folder tree
  is computed once, on the server, over the union of every city's paths (the
  base files plus every file a future added). A file stands on the same lot in
  every city; a lot stays empty in a city where the file does not exist.
- **The base city**: the classic analysis of the folder (`data.json`), slate
  blue. Building height is the file's total cyclomatic complexity (average per
  function x functions) or, when most files have none, its lines of code, on a
  log scale shared by all cities.
- **One city per future**, each file as that future leaves it (Okabe-Ito,
  colour-blind safe):

  | Colour | Meaning |
  | --- | --- |
  | bluish green `#009E73` | new file |
  | amber `#E69F00` | edited, more complexity |
  | vermillion `#D55E00` | edited, +5 complexity or more |
  | sky blue `#56B4E9` | edited, less complexity |
  | light grey `#b8c2cf` | edited, same complexity |
  | translucent white ghost | deleted (also the old lot of a renamed file) |
  | dark slate `#3e4a5c` | untouched |
  | darker slate `#2c3646` | the future is not measured yet (running) |

- **A plaque behind each city**: "Base" or "A · Minimal change", the status
  (waiting, agent working, measuring, ready, failed...), complexity delta (test
  complexity apart), LOC delta, files changed and new, +/- lines, a green or
  vermillion tests mark, and a **SUGGESTED** badge on the comparison's
  balanced suggestion (ADOPTED once one was adopted).
- **Hover or laser a building**: a card with the path, the city, what changed
  (new, edited, renamed from, deleted), complexity and LOC before -> after with
  the delta, and the lines added and removed.
- **The caption lectern** on the table's front edge: the task and the colour
  legend.
- **The controller view `futures`**: the session (Older / Newer between the
  repository's stored sessions), one row per city with its numbers, Focus
  (flies the desktop camera to that city), Adopt A..D, the best future per
  criterion, the balanced suggestion with its reason, Discard all and
  Overview. Adopt and Discard all take two presses (the second within 4 s).
  Adopt is only offered when the future is ready and no future still runs.

The cities are drawn with four instanced meshes in all (ground slabs, district
plates, buildings, ghosts), whatever the number of files or futures; text is a
handful of entities per city. Reduced motion turns the Focus flight into a cut;
nothing else moves.

## Server side

| File | Role |
| --- | --- |
| `src/core/futures/futuresScene.ts` | Pure builder: `buildFuturesScene({ rootName, baseFiles, session, sessions, mapPath, revision })` -> `FuturesSceneDataset`; the treemap (`layoutFuturesCity`), the colours (`FUTURES_COLORS`), the plaques (`futurePlaque`). |
| `src/core/futures/futuresSceneService.ts` | `FuturesSceneService`: finds the repository's futures folder (`resolveFuturesDir`), shows the newest session (or a picked one), reads `<staticRoot>/data.json`, writes the dataset, publishes the entity, watches the futures folder (debounced 300 ms) and runs adopt / discard through `FuturesController.open(...)`. |
| `src/core/server/analysis/futuresHostWiring.ts` | One service per XR server of a folder; the `futures` refresh mode (a save refreshes the classic analysis, then the cities). |
| `src/core/server/analysis/futuresBridge.ts` | The room messages. |

The session file (`<git common dir>/codexr/futures/<id>.json`) is the source
of truth. The scene never starts agents. An adopt or a discard made in XR is
written to that file, where the IDE board and the VS Code panel pick it up;
while any future is still pending, preparing, running or measuring, XR refuses
both (the host that runs them owns them).

Report paths (relative to the session's project folder) are mapped into the
analysed folder; files outside it are left out of the cities (the plaque
numbers still count them: they come from the shared comparison).

### Room entity

`entityKind: 'futures'`, `entityId: 'main'`, server-owned:

```json
{ "status": "idle | loading | ready | none | error", "revision": 3,
  "datasetUrl": "/futures/futures-3.json", "sessionId": "f...", "message": "..." }
```

`none`: the repository has no futures session (or the folder is not in a git
repository); the dataset is still written and holds the base city alone, and
the message reads "No alternative futures for this repository yet. Start
Alternative futures from the IDE or VS Code." The analysis-type descriptor's
snapshot probe is "`datasetUrl` is a string".

### Messages

| Client -> server | Who | Reply |
| --- | --- | --- |
| `futures-state-request` {} | any peer | `futures-state` {entity} (the first one builds the dataset and starts the watch) |
| `futures-select` {sessionId: string \| null} | any peer (it only reads) | `futures-state` {entity}; null goes back to the newest |
| `futures-adopt` {futureId: "A".."D"} | this machine only (`messageContext.local`) | `futures-adopted` {futureId, sessionId, commit, into} |
| `futures-discard` {} | this machine only | `futures-discarded` {sessionId} |

Any failure (a remote peer, an unknown future, a merge refused by the shared
merge safety, futures still running) answers `futures-error` {message} to the
requester only.

### Dataset (`futures/futures-<revision>.json`, also `futures/futures.json`)

```text
schemaVersion: 2
status: 'ready' | 'none', message, rootName, revision
session: { id, task, status, baseCommit, baseBranch, testCommand, adoptedFutureId, createdAt, updatedAt } | null
sessions: [{ id, task, status, createdAt, futures }]      newest first, at most 10
heightMetric: 'complexity' | 'loc'
paths: string[]                                           the union, sorted; index = file
lots: [{ x, z, w, d, depth }]                             unit square centred on 0, one per path, 4 decimals
districts: [{ x, z, w, d, depth, name, path }]
cities: [{
  id: 'base' | 'A'..'D', kind: 'base' | 'future', label, status, measured, adoptable, suggested,
  row: FutureRow | null,                                  futuresCompare.ts
  plaque: { title, status, lines[], tests: 'pass' | 'fail' | 'none' },
  activity, error,
  buildings: (null | 'unchanged' | 'pending' | { state, tone, color, height (0..1), ghost, before, after, additions, deletions, oldPath })[]
}]
criteria, tradeoffs, suggestion                           futuresCompare.ts
legend: [{ tone, color, label }]
shorthandColors: { unchanged, pending }
```

Schema 2 (performance): a future's file it did not touch, or one not measured
yet, is the string `'unchanged'` / `'pending'`, standing for the base city's
building at that index drawn in `shorthandColors` (`resolveFuturesBuilding()`
in futuresScene.ts spells it out; the runtime does the same on load). With
2,000 files and three futures the dataset went from 1.9 MB to 640 KB, and it
is re-fetched by every peer on each revision. The service also skips a
rebuild whose dataset only differs by its revision and the session's save
time (agents save the session on every tool call).

## Browser runtime

`templates/components/codexr/futures/futuresRuntime/` (parts: configAndState,
cityLayout, cityScene, sceneOverlays, controllerPanel, modeLifecycle), loaded
right after the forecast runtime. Global `window.CodeXRFuturesRuntime`
(`focusCity(id)`, `focusOverview()`, `hoverFile(cityId, path)`, `adopt(id)`,
`discard()`, `getState()`).

## Tests

- `test/futures/futuresScene.test.cjs`: the builder (one layout for every city,
  statuses, colours, ghosts, renames, plaques, path mapping), the service
  (writes, live watch, adopt / discard refused while running), the bridge
  (local-only adopt and discard) and the wiring.
- `test/analysis/futuresRuntime.test.cjs`: the runtime's pure parts in a vm.
- `test/runners/run-futures-harness.cjs`: the scene in Playwright Chromium with
  the sample session (`test/manual/futures/`, regenerated by
  `buildSampleDataset.cjs` after `npm run compile-tests`): four meshes, plaques,
  a real pointer hover, the panel, two-press Adopt, the flight (a cut under
  reduced motion), a running session and no session. Set `HARNESS_CHROMIUM`
  to a Chromium binary when the installed Playwright expects another build.

- Acceptance (`acceptance/scenarios/ide/ideAlternativeFuturesXr.scenario.mjs`,
  `ide-alternative-futures-xr`): a real session made by the IDE's
  FuturesController (a scripted agent standing in for Claude Code), the IDE's
  own analysis server opened in Chromium and switched to `futures` by the
  board's Open in XR; cities and plaques checked against the session file and
  git, then Adopt pressed twice on the scene's controller view: the merge, the
  clean-up and the IDE board picking the adoption up.

Not covered yet: a real headset (the buildings and buttons carry the
raycaster class and hover is polled from every `[raycaster]`, as in the
forecast, but it has not been tried on a Quest).

Voice: "show the alternative futures" / "muestra los futuros alternativos"
(also "the alternatives", "las alternativas") switches to this mode. In free
language "alternative futures" outweighs the forecast's "future", so "what
will break in the future" still opens the Code forecast.
