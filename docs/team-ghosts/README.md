# Team ghosts (epic #1008)

A third layer of the [Code forecast](../forecast/README.md) city, **Team**,
next to Weather and Knowledge: the people of a project, as ghosts, replay its
Git history over the city (who touched what, and when), and a **newcomer
tour** walks someone new through the project: how it started, its main areas
and who to ask about each, where the action is, what nobody knows any more,
where to start reading and who is who.

| Story | Issue | What |
|---|---|---|
| TG1 | #1009 | Team history dataset (shared core) |
| TG2 | #1010 | Team layer: ghosts, replay timeline, follow a person |
| TG3 | #1011 | Newcomer tour (script in the core, tour engine in the scene) |
| TG4 | #1012 | Optional AI narrator, grounded in the script's facts (not built yet, see *Open decisions*) |
| TG5 | #1013 | Hosts: setting, commands, voice |
| TG6 | #1014 | Acceptance and docs |

## Why, and prior art

- **Animated history of a repository with its authors**: Gource (2009) and
  code_swarm (Ogawa and Ma, 2008) draw authors flying to the files they touch.
  They are films of a tree; here the same idea lives inside the city the
  developer already uses (CodeCity, Wettel and Lanza), next to the risk and
  knowledge layers, and can be paused, scrubbed and followed per person.
- **Who to ask**: expertise recommenders (Mockus and Herbsleb's Expertise
  Browser, 2002) and the degree-of-authorship model already behind the
  Knowledge layer (#640). Finding the right person is one of the main
  barriers newcomers report (Steinmacher et al.).
- **Onboarding tours**: the Briefing tour (#646) already flies the camera
  through ranked items with a caption card; the newcomer tour reuses that
  engine with a different script.

## What you see

- **Ghosts**: one per person, in the Knowledge layer's colour (Okabe-Ito, the
  first seven people by files owned); an 8th grey ghost carries everyone
  else. A ghost glides to the files of each of its commits; beams light the
  roofs it touched and fade. A ghost with no commit for a while (8 % of the
  history, at least 45 days) fades and sinks: an idle or former member.
- **Buildings**: flat until their file is born, then they rise; tinted by
  whoever touched them last, flashing in the ghost's colour on each commit.
- **Timeline** (desktop HUD under the city): date, Replay / Pause, a slider
  to scrub, speed (0.25x to 4x, 90 s for the whole history at 1x), *Newcomer
  tour*, and one chip per person to **follow** them: the other ghosts fade
  and the buildings that person never touched step back.
- **Panel** in Team: people ranked by commits replayed, the numbers (people,
  active, commits, span, files born, fixes) and a **Play** button (the only
  control in VR, with voice).
- **Hover**: when a file was born, who created it, who touched it last and
  how many times, at the replay's current date.
- Entering the layer shows **today** (the end of the history); *Replay*
  starts from the first commit.

## Newcomer tour

Built deterministically in the core (`forecastTeamTour.ts`), in English and
Spanish, from the team history and the forecast:

1. **Welcome**: commits, people and how many are active, the tour's plan.
2. **How it started**: the founder and the first files still alive.
3. **Areas** (up to 4): files, who to ask (active owners), recent activity,
   the busiest file, orphaned files.
4. **Hotspot**: the file changing the most lately, and who to ask about it.
5. **Orphans**: files nobody active knows (only when there are some).
6. **Where to start**: small, alive, safe files with an active owner, one per
   area when possible.
7. **Who is who**: the most active people and what they work on.

People are `{@n}` tokens the scene fills with initials or names, so the names
setting never needs a new script. Each stop lists the `facts` its text may
state (numbers, paths, dates), which TG4's AI narrator would be checked
against. In the scene the stop's **guide ghost** flies to the stop's
buildings and is followed; the card, HUD and local-voice narration are the
Briefing tour's (`briefingTour.js`, now source-aware: `briefing` or `team`).

## Privacy

`codeXR.team.authorNames` (VS Code) / `team.authorNames` (IDE, *Team*
category), one definition in `packages/user-preferences`:

| Value | Effect |
|---|---|
| `initials` (default) | Initials in the scene; names only when the person asks (the *Names* button), as the Knowledge layer did |
| `names` | Names shown |
| `anonymous` | The server rewrites the forecast's Knowledge authors and the team history to **pseudonyms** (Dev 1, D1...) and drops commit subjects and hashes **before writing** anything to the analysis folder, so no name reaches the scene or a collaboration guest |

Emails are never written. The setting applies from the next forecast.

## Data (`forecast/team-<rev>.json`, `team-<rev>.es.json`)

`TeamHistory` (`src/core/forecast/forecastTeamModels.ts`), schemaVersion 1:
`files` (the city's paths, same order as the dataset), `born` / `creator` per
file, `authors` (Knowledge authors first with the same index, then the rest by
commits; pruned to people the city sees), `events` (time, author, city file
indices (max 12), fix / bulk flags, subject; newest 1,500 kept), `areas`
(top-level folders, a dominant one split deeper), `span`, and the `tour`.
Built from the same `git log` pass as the forecast (`ForecastService.buildWithHistory`),
renames followed to today's paths, deleted and out-of-scope files dropped.
The entity gains `teamUrl` (null when it could not be written).

## Runtime API (`CodeXRForecastRuntime`)

`setLayer('team')`, `showTeam({ replay })` (opens the forecast and waits for
the city and its history), `playTeam()`, `pauseTeam()`, `seekTeam(value,
fraction)`, `setTeamSpeed(x)`, `followGhost(index | initials | name | null)`,
`startNewcomerTour()`, `getTeamState()`.

## Hosts and voice

- **VS Code**: *Code-XR: Show the Team Ghosts*, *Replay the Team History*,
  *Newcomer Tour* (palette, while a scene runs).
- **IDE**: the same three in the command palette, EN/ES.
- Both send `reveal-in-scene` with `{ mode: 'forecast', team: 'show' |
  'replay' | 'tour' }` and no file (`showTeamInScenes`, `sceneReveal.ts`).
- **Voice** (EN/ES): "show the team" / "muestra el equipo", "replay the
  history" / "reproduce la historia", "follow A.M." / "sigue a A.M.", "stop
  following" / "deja de seguir", "newcomer tour" / "visita guiada". While the
  Team layer is on, play / pause / faster / slower / to the start drive the
  replay; tour words ("next", "stop the tour") drive the newcomer tour.

## Tests

- `test/analysis/forecastTeam.test.cjs`: renames, areas, replay, pruning,
  tour stops and their facts, Spanish twin, anonymous mode, ForecastService
  writing the files.
- `test/analysis/forecastTeamRuntime.test.cjs`: the fixture binds to the
  sample city, broken input, tour stops, cards and narration, panel model.
- `test/analysis/voiceRuntime.test.cjs`, `test/servers/sceneReveal.test.cjs`,
  `test/analysis/sceneReveal.test.cjs`; IDE `workbenchPreferences` and
  `riskLens`.
- Harness: `node test/runners/run-forecast-harness.cjs --team` (layer,
  halfway, replay at 4x, follow, tour stops framed, Spanish, no-team path,
  `showTeam` before the city is there); stills `40-` to `47-team-*.png`.
- Fixture: `test/manual/forecast/sample-team.json` (+ `.es.json`), rebuilt by
  `buildSampleTeam.cjs` from a checkout at the sample's head.

### Manual test

1. Analyse a folder of a Git repository in XR, open **Code forecast**.
2. Panel: **Team**. Expect ghosts with initials over the city and a timeline
   under it at today's date.
3. **Replay**. Buildings start flat and rise as files are born; ghosts glide,
   beams flash. Change the speed, drag the slider.
4. Click a person's chip: the others fade. Click again to stop following.
5. **Newcomer tour**: the camera visits each stop, the guide ghost flies to
   it; Next / Back / Stop on the HUD.
6. Voice: "replay the history", "sigue a <iniciales>", "visita guiada".
7. Settings: *Team: Author Names* = Anonymous, recompute: Dev 1, Dev 2...

## Limitations and open decisions

- **TG4 AI narrator not built**: the tour is a deterministic script. The
  facts per stop are there to check an AI rewording (the TFM's grounding
  experiment); to decide whether it is worth it.
- The replay is **local to each viewer** (not synced in a collaboration
  session), like the Knowledge layer's names toggle.
- **VR** has no slider: Play/Pause on the panel and voice only.
- Only seven people get their own ghost; the rest share the grey one.
- The setting applies from the next forecast (no live re-anonymisation).
- The newest 1,500 commits are replayed; older history shows as files
  already standing.
