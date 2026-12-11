# Briefing tour (#646)

The [Project briefing](README.md) as a walk through the forecast city: the
camera flies to each of the briefing's top items in rank order, a caption
card above each stop says what it is and why it is on the list, and the
tour moves on by itself every 6 seconds. It is the briefing's "Show me"
inside the scene, on the desktop.

## Using it

- **Start**: the **Briefing tour** button on the Code forecast panel (next to
  Weather / Knowledge; it appears once the briefing has arrived), or say
  *"start the briefing"* / *"empieza el informe"* (also *"brief me"*,
  *"dame el informe del día"*). From another analysis mode the voice command
  opens the Code forecast first and the tour starts when the city is up.
- **While it runs**: *"next"* / *"siguiente"*, *"back"* / *"anterior"*,
  *"pause"* / *"pausa"*, *"play"* / *"continúa"* drive the tour instead of a
  timeline; *"next stop"*, *"previous stop"*, *"siguiente parada"*,
  *"parada anterior"* always do. The desktop HUD at the bottom of the screen
  has Back / Pause / Next / Stop and a progress bar for the 6 s dwell.
- **Stop**: *"stop tour"* / *"termina el recorrido"*, the HUD's Stop, the
  panel button (it reads *Stop tour* while one runs), *"reset view"*, or
  simply **take the camera**: any movement key, the wheel or a drag, during a
  flight or during a stop, ends the tour at once and leaves the camera where
  it is. A tour ends by itself after its last stop.

## Stops

| Stop | Framing | Card |
|---|---|---|
| Opening | The whole city | The headline ("5 things need attention today"), the health chip, the summary, the plan of the tour |
| File | Its building (with a little of the street), a stem from its roof to the card | `#rank`, file name and path, level + score, the analyses that point at it, up to three reasons, *Today*'s advice |
| Dependency cycle | Its files in the city together; the whole city when none is drawn | The loop and its busy members |
| Truck factor | The whole city, the busiest files its owner holds lit | Who, and what share of the files would be orphaned |
| History event | The whole city, the event's files lit | The burst, its commit, the advice |

A stop's files are lit and the rest of the city is dimmed while the card is
up. A file the city does not draw is skipped (paths match exactly or by a
folder suffix). The tour shows at most 8 items. The card is the forecast's
card style (`#0a1322` slab, accent rim and bar), coloured by level
(HIGH orange, MEDIUM amber, LOW blue) or, on the opening, by the briefing's
health; reason labels carry their analysis' colour.

## How the briefing reaches the scene

No new endpoint: the server attaches it to what the forecast mode already
serves.

1. `ForecastService` computes a forecast and publishes the entity
   `{ status: 'ready', revision, datasetUrl, briefingUrl: null }`.
2. `wireForecast` (`src/core/server/analysis/forecastHostWiring.ts`) sees a
   ready revision it has not briefed and calls `writeForecastBriefing`
   (`forecastBriefing.ts`): `readRiskSources(staticRoot)` +
   `buildProjectBriefing(sources, { limit: 8 })`, the same pure core call as
   the Project Briefing panel and `get_project_briefing`. Without a
   `data.json` it briefs from the forecast just computed. It writes
   `forecast/briefing-<revision>.json` under the static root.
3. `ForecastService.attachBriefing(revision, url)` sets `briefingUrl` (only
   if that revision is still current) and the entity is published again.
4. The runtime fetches it like the dataset (`?revision=` cache key), once
   per revision, and drops it when a new forecast comes without one.

`core/server` may now import `core/agent-context` and `core/briefing`
(`test/tooling/folderDependencies.json`).

## Where the code lives

| Piece | File |
|---|---|
| Briefing writer | `src/core/server/analysis/forecastBriefing.ts` |
| Entity field, attach | `src/core/forecast/forecastModels.ts` (`briefingUrl`), `forecastService.ts` (`attachBriefing`) |
| Wiring | `src/core/server/analysis/forecastHostWiring.ts` |
| Runtime | `templates/components/codexr/forecast/forecastRuntime/briefingTour.js` (part before `modeLifecycle.js`): stops, card, HUD, panel button, the tour state machine; `cityScene.js` paints the lit / dimmed city |
| Voice | `templates/components/codexr/voice/codexrVoiceRuntime/grammar.js` (intent `tour`), `executor.js` (`runTour`, `routeToTour`) |
| Camera | `CodeXRCommonRuntime.flyCameraTo` ([fly-to.md](../xr/fly-to.md)) |

Runtime API on `CodeXRForecastRuntime`: `startTour()` →
`{ started, stops, reason, pending }` (reasons: `opening`, `loading`,
`no-briefing`, `unavailable`, `immersive`, `empty`, `no-camera`),
`stopTour()`, `nextStop()`, `previousStop()`, `pauseTour()`,
`resumeTour()`, `getTourState()`; `getState().tour` carries the same.

## Rules it keeps

- **Desktop only.** `startTour` refuses in an immersive session, and entering
  VR mid-tour ends it (the headset owns the head pose).
- **Reduced motion**: every stop is a cut (the forecast's motion flag, which
  follows `prefers-reduced-motion`), the card and the dwell are the same.
- **Hand-back**: the flight's own hand-back (any input mid-flight) ends the
  tour; during a stop the tour watches the same keys, the wheel and drags,
  and compares the rig's pose with where the flight left it. Another fly-to
  (a top-10 row, voice *"focus on"*) replaces the tour's flight and ends the
  tour. Nothing moves the camera after a hand-back.
- One stop is one `flyCameraTo` call (framing the stop's target and its
  card together), so the flight counters, `getCameraFlightState()` and the
  shared harness checks apply unchanged.
- **Overlays (#651).** The caption card goes through the forecast's shared
  overlay placer (`placeOverlay(v, 'tour', ...)`, priority 5: between the
  Knowledge banner at 0 and the file card at 10), re-added at every stop so
  no offset carries over. A file card hovered or pinned from outside ("Show
  in XR") during a stop steps aside from it. The Knowledge layer's
  truck-factor banner stands down while a tour runs (`state.touring`): from
  every tour framing it sat right behind the caption card, and moving the
  card instead pushed it out of the picture the camera had framed. The
  truck factor is one of the tour's own stops, and the banner is back when
  the tour ends. Harness: `runTourBannerScenario` (in `--tour`).

## Test guide

Automated:

```bash
npm run compile-tests
node --test test/analysis/forecastBriefingTour.test.cjs   # writer, attach, wiring, stops, cards
node --test test/analysis/voiceRuntime.test.cjs           # tour phrases and routing
node test/runners/run-forecast-harness.cjs --tour         # the tour in the browser (also part of the full run)
```

The harness serves `test/manual/forecast/sample-briefing.json`, built from
the sample forecast plus a synthetic cycle and history event by
`test/manual/forecast/buildSampleBriefing.cjs` (a unit test checks the
committed file is what the core builds). It checks every kind of stop lands
framed with its buildings and its card in the picture, auto-advance, pause,
next / previous, the end of the tour, the hand-back mid-flight and during a
stop, the panel button, reduced-motion cuts and that a forecast without a
briefing offers no tour (`?briefing=none`). Stills `20-tour-intro.png` to
`23-tour-truck-factor.png`.

Manual, in a real scene (about 3 minutes, desktop browser):

1. Analyse a folder inside a Git repository, open the XR scene, switch to
   **Code forecast** and wait for the city. The panel shows **Briefing
   tour** a moment after the forecast.
2. Press it. The camera flies to a wide shot with the headline card, then
   every ~6 s to the next item: the cycle's files, then each file's
   building with its card and stem, then the truck factor and history
   events as wide shots with their files lit. The HUD counts the stops.
3. Say or type (`/`) *"pause"*, *"next"*, *"back"*, *"play"*; then
   *"siguiente parada"*.
4. Press **W** (or drag) during a stop: the tour ends and the camera stays
   with you. Start it again and press Stop in the HUD.
5. Switch to the dependency graph and say *"start the briefing"*: the scene
   switches back to the Code forecast and the tour starts.
6. With the OS set to reduce motion, the stops cut instead of flying.
7. In a headset the button and the voice command say the tour is a desktop
   view.

## IDE port

The IDE needs the runtime parts (`briefingTour.js`, the forecast manifest,
`cityScene.js`, `configAndState.js`, `controllerPanel.js`,
`modeLifecycle.js`, the voice `grammar.js` / `executor.js`) and, on its
server, the same wiring: after a ready forecast call
`writeForecastBriefing(staticRoot, revision, service.getDataset())` and
`service.attachBriefing(revision, url)` (or reuse `wireForecast`, which does
both).

## Not yet

- The Project Briefing panel's "Show in XR" opens the item's mode; a
  "Tour in XR" action for the whole briefing would call `startTour` through
  the same reveal command.
- A cycle frames its files in the forecast city; in the dependency graph it
  could frame the modules themselves (the architecture-smells fly-to).
- A spoken narration of each card (speech synthesis) is not part of it.
