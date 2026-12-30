# Project Evolution XR

`Project Evolution` is a chronological XR analysis mode that turns local Git
history into a replayable movie of the project. It complements historical
comparison: historical comparison compares two selected sources side by side,
while project evolution shows one full-table chart changing through many
versions.

## Behavior

- The mode appears in the `Visualization mode` selector as `Project evolution`.
- The mode uses its own orange visual identity in the selector and applies a
  matching table theme while the movie is active.
- If the analyzed target is not inside a local Git repository, the option is
  disabled and explains the reason on hover/raycaster focus.
- By default, CodeXR builds an automatic timeline from older commits to newer
  commits: the **first-parent history of the checked-out branch (HEAD)**, from
  its very first commit. A merge is one step of the branch it landed on.
  Stashes, notes, other branches and commits newer than the checkout are never
  frames (until 1.2.1 the timeline was `git log --all`).
- The whole history is listed and spread over at most 240 candidate revisions,
  first and last included, then sampled to the movie's frames (24 by default),
  so a long history always starts at its beginning. Until 1.2.1 only the newest
  240 commits were considered.
- A range movie is resolved by Git, not looked up in a window: any branch, tag
  or commit the picker offers works as either end, in either order. Two ends on
  diverging branches start from their merge base. The working copy as an end is
  the last frame.
- Tags that point at a tree or a blob are not offered: they have no history.
- The movie always ends on the working copy, the branch as it stands now,
  whether or not it has uncommitted changes.
- The visualization uses a single chart occupying the normal analysis table,
  not the dual chart layout used by historical comparison.
- The movie can be opened on one of its files or folders, and goes on there:
  click a building or a district and press Analyze. See
  [Drill-down](DRILL_DOWN_XR.md#in-the-movie-and-the-comparison).

## Playback

The XR panel exposes a compact player:

- generate automatic movie;
- choose automatic, range or manual timelines without carrying stale selections
  between modes;
- page through available Git sources with previous/next arrows;
- mark range starts in green and range ends in red;
- show manual picks with their selection order (the movie itself always plays
  oldest first, and a manual movie holds at most 24 frames: a 25th pick is
  refused with a message);
- play and pause;
- previous and next frame;
- speed presets;
- clear the generated movie for everyone in the shared XR room;
- current frame label, frame count and progress status.

Each frame points the chart datasource at that frame's own file,
`/evolution/revision-N/data<i>.json`, and asks the analysis table to
renormalize. The files are written once and never changed, so participants
seeking at the same time cannot overwrite each other's frame (until 1.2.1 every
frame was copied over a shared `data.json`, which raced). Playback waits for the chart/table to settle, then holds briefly
before advancing, so the movie reads as a sequence of stable scenes instead of a
rapid data swap. While playback is active, a small overlay above the table shows
the current revision, date and frame number. When playback reaches the last
frame, the final chart remains visible and the panel reports completion until
the user generates another movie or presses `Clear movie`; Play on the last
frame starts the movie over. The Field Mapping panel remains
available, so users can change the chart and dimensions while reviewing the
evolution.

Only the current movie is kept on disk: a new movie removes the older
`revision-N` folders, so an export always ships the movie the room was looking
at. `Clear movie` removes the whole `/evolution/` folder, clears the shared
Project Evolution entity, hides the movie chart, and resets every connected
client to the empty Project Evolution panel. It does not delete the normal
analysis `data.json`.

### Cancel, Clear and leaving the mode (1.2.1)

Generating a movie is a job on the extension host with an id, a state
(`queued`, `running`, `cancelled`, `failed`, `done`) and a 30-minute deadline;
each revision's analysis also has its own 5-minute watchdog, and each Git
command a 3-minute one. While a movie is being generated the `Clear movie`
button reads `Cancel`:

- **Cancel** stops the generation for the whole room: it kills the running Git
  and Python processes, discards anything the job would still produce, and
  keeps the movie generated before it.
- **Clear movie** deletes the current movie. If a generation is running, it is
  cancelled and waited for first, so no late movie can appear after the clear.
- **Leaving the mode** changes nothing on the server: the generation goes on
  for the room and its movie appears when it is ready.

The progress bar counts revisions finished (analyzed or discarded) out of the
total, so it only moves forward and reaches the end. Revisions are analyzed
without a VS Code notification each, and each revision's snapshot is deleted as
soon as it is analyzed.

A second Generate while one runs is answered `busy` to that participant only.
A participant who opens the panel mid-generation sees the room's job (the
references reply carries its state). A revision whose analysis times out is
discarded like any other unusable revision; the movie is built from the rest.

## Architecture

`ProjectEvolutionService` reuses the local Git snapshot materialization used by
historical comparison. It never changes the active branch and does not call
remote provider APIs.

The service writes frame payloads under `/evolution/` and publishes a shared
entity:

```ts
{
  entityKind: 'project-evolution',
  entityId: 'main',
  mode: 'project-evolution',
  result: {
    revision: number,
    mode: 'project-evolution',
    frames: ProjectEvolutionFrame[],
    generatedAt: string
  }
}
```

Which revisions a movie can show is decided by `projectEvolutionTimeline.ts`
(automatic and range timelines) over `GitRepositoryService.listTimelineSources`,
which streams `git log --first-parent` line by line, so a very large history
cannot overflow a buffer.

The browser runtime, `projectEvolutionRuntime.js`, is assembled from the parts
listed in `templates/components/codexr/project-evolution/projectEvolutionRuntime/manifest.json`.
It listens for the shared entity and keeps all connected clients on the same
generated movie.

### Export

The export's Git timeline is the same history: the first-parent history of
HEAD. "Entire history" exports all of it, "Only the latest N commits" the
newest N, with no hidden cap (until 1.2.1 N was silently clamped to 1000). The
prompt says how many commits the checked-out branch has and that other
branches, stashes and notes are not exported.

## Anomaly markers (#622)

The movie marks the frames where something unusual happened, so you can jump
to the moments that shaped the project instead of scrubbing every frame.

**Where it runs.** `src/core/history/evolutionAnomalies.ts` (shared core,
vscode-free, so the IDE gets it too) runs once on the host, inside
`writeEvolutionRevision`, over the payloads it has just written. The result
ships as `result.anomalies` in the shared entity and in `manifest.json`, so an
exported movie keeps them. The browser runtime only draws them
(`projectEvolutionRuntime/anomalyMarkers.js`); there is no second
implementation. Movies written before #622 have no `anomalies` and show none.

**What is measured.** Every signal belongs to the transition INTO a frame
(frame i against frame i - 1), so the first frame never carries one:

| Kind | Signal per transition | Floor |
|---|---|---|
| `churn-burst` | lines added + lines removed over every file | 50 lines |
| `complexity-spike` | rise of the total complexity (mean CC x functions, summed over files) | +10 |
| `file-growth` | the biggest single-file growth (a file that ends at least 1.5x its size) | 80 lines |
| `file-count-jump` | files added (moves excluded) | 3 files |
| `mass-delete` | files deleted (moves excluded) | 3 files |
| `mass-rename` | files moved or renamed: a deleted and an added file with the same name and about the same size (within 20 %, or 5 lines) | 3 files |

A transition is an anomaly for a kind when its robust z-score reaches 3.5
(Iglewicz and Hoaglin): `z = (x - median) / (1.4826 * MAD)` over that kind's
series for the whole movie. The median and the median absolute deviation are
not dragged by the spikes they look for, unlike a mean and a standard
deviation. When more than half of the transitions are equal (MAD = 0, common
for "files deleted"), the mean absolute deviation stands in (x 1.2533); a
series with no spread at all yields nothing. The value must also clear the
floor above and be at least twice the movie's median transition, so "+6
lines" never counts in a movie where nothing else changes. Fewer than 4
transitions (5 frames) give no anomalies. At most 24 are kept, strongest
first.

Each anomaly is `{ frameIndex, commit, kind, severity, level, files[],
explanation }`: `severity` is the z-score (one decimal, capped at 99),
`level` is `notable` (< 5), `strong` (< 8) or `extreme`, `files` are the
responsible files (at most 8, each carrying at least 2 % of the change), and
`explanation` is one English line such as
`+32,085 / -18,034 LOC across 294 files, 46.2x the usual frame`.

**In the scene.**

- Both timeline bars (the panel's and the Field Mapping companion's) carry a
  diamond above every anomaly frame, coloured by its strongest kind: churn
  orange, complexity red, file growth yellow, files added green, mass delete
  purple, mass rename blue. The current frame's diamond is larger.
- `< Anomaly` / `Anomaly >` buttons (panel and companion) stop playback and
  jump to the previous/next anomaly frame; at the ends the status line says
  *No earlier anomaly.* / *No later anomaly.*
- The panel lists the five strongest anomaly frames (one row per frame, its
  strongest anomaly, `(+N more)` when the frame tripped several signals). A
  click jumps there. The current frame's row is tinted.
- The playback overlay and the companion show the current frame's strongest
  anomaly in its colour.
- On an anomaly frame the responsible buildings get an outline, an emissive
  tint and a marker floating above them. They are raw THREE children of each
  building's own mesh, not DOM entities: they follow the chart wherever it is
  moved, add nothing to the evolution root, are ignored by the pointer's
  raycaster, and are removed as soon as the frame changes, the chart is
  re-mapped (then redrawn) or the movie is released. Deleted files have no
  building, so a mass delete lists its files but lights nothing.

Runtime API: `CodeXRProjectEvolutionRuntime.nextAnomaly()`,
`previousAnomaly()`, `jumpToAnomalyFrame(index)`, `getAnomalyState()`.

**Limits.** Frames are sampled commits, so one transition can span many
commits: an anomaly says *between these two frames*, not *in this commit*.
Dependency cycles are not detected (frames carry no dependency data).
Rename detection is by file name and size, so a moved file that was also
heavily edited counts as a delete plus an add.

**Showcase on a real history.**
`node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <git dir>` builds
a real movie (real Python analyzer, real `writeEvolutionRevision`) from 30
first-parent commits of a repository, following `apps/vscode-extension/src`
and, before the monorepo move, `src`; then
`node test/manual/run-evolution-anomaly-showcase.cjs` plays it in the full
controller stack and captures screenshots. On Code-XR's own history
(1,245 commits, 30 frames) it finds 24 anomalies, among them the feature-first
`src/` move (F16, *248 files moved or renamed*) and the 2025-07 rewrite
(F7, *+211 new files*, *+32,085 / -18,034 LOC*).

## Initial Limits

- Version units are local Git commits of the checked-out branch's first-parent
  history.
- "Pushes" are represented by commits already present in the local repository.
- GitHub, GitLab or other hosting provider APIs are not queried in this version.
- In a partial clone, revisions whose files are not on this computer are left
  out ("not on this computer (partial clone)"); nothing is downloaded. The
  oldest Git tested is 2.43, as for
  [Historical Comparison](HISTORICAL_COMPARISON_XR.md#limits-and-future-evolution).
- Frames are precalculated before playback to avoid analysis work during the
  animation.
