# Briefing tour (#646)

The [Project briefing](README.md) as a walk through the forecast city: the
camera flies to each of the briefing's top items in rank order, a caption
card above each stop says what it is and why it is on the list, and the
tour moves on by itself every 6 seconds. It is the briefing's "Show me"
inside the scene, on the desktop.

## Using it

- **Start**: the **Tour in XR** button of the Project Briefing panel (VS
  Code, and the IDE tab, which renders the same page), the **Briefing tour**
  button on the Code forecast panel (next to Weather / Knowledge; it appears
  once the briefing has arrived), or say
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

- **Narrate** (optional): the HUD's *Narrate* toggle reads each stop aloud
  when the camera lands: *"Stop 3 of 9. Number 2: riskReports.ts."* and the
  item's first reason (*"Parada 3 de 9. Número 2: ..."* on a Spanish page;
  the reasons themselves are the briefing's English text). Off by default,
  remembered in `localStorage` under `codexr:tour-narrate`. Auto-advance
  waits for the sentence to finish (at most 20 s); pause, stop and the
  hand-back silence it.

## On landing

- **The card fades in when the camera arrives.** During a flight the next
  stop's card and stem are hidden; on landing they fade in over 380 ms
  (`TOUR.fadeMs`, on every material under the card, MSDF text included).
  Under reduced motion the cut lands with the card fully shown.
- **Above the clouds.** The camera looks down on the card, so a cloud puff
  between the two hid its footer. The card is lifted above the highest cloud
  top (`cloudTop(v)`: the puffs' centre, offset and flattened radius, plus
  the bob) by `TOUR.cloudClearance`, and the stem grows to match. Clouds are
  one instanced mesh with one material, so dimming the puffs near the card
  alone was not possible; lifting the card was. Not in the Knowledge layer,
  which shows no weather.

## Privacy of the narration

The narration uses the browser's own `speechSynthesis` and only voices with
`localService === true`, the ones that run on this machine: a network voice
would send the card text to a speech service. With no local voice the toggle
is not shown and nothing is ever spoken, whatever was stored. Nothing is
fetched, and no text leaves the page.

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
   `forecast/briefing-<revision>.json` under the static root, and (N29) its
   Spanish twin `forecast/briefing-<revision>.es.json` built from the same
   inputs with `locale: 'es'`. The entity names the English file only.
3. `ForecastService.attachBriefing(revision, url)` sets `briefingUrl` (only
   if that revision is still current) and the entity is published again.
4. The runtime fetches it like the dataset (`?revision=` cache key), once
   per revision, and drops it when a new forecast comes without one. On a
   Spanish page (`<html lang>`, else `navigator.language`) it fetches the
   `.es.json` twin first and falls back to the English file (an older
   server).

### Languages (N29)

The cards, the HUD and the narration follow the briefing's own language
(`briefing.locale`), else the page's. The briefing's texts arrive already
translated; the tour's frame around them (footer "Parada 3 de 9", the kind,
level and source chips, "Hoy" / "Tendencia" / "Recorrido", the plan, the
HUD buttons) is `TOUR_TEXT` in `briefingTour.js`, English and Spanish with
the same keys and arities (`forecastBriefingTour.test.cjs` "N29"). The
spoken hint names the Spanish voice commands ("siguiente", "termina el
recorrido"), which the voice grammar already understands.

The scene's msdf font is ASCII only (the reason `knowledgeLayer.js` strips
accents from author names): the 3D card folds accents and drops "¿¡"
(`sceneText`), so it reads "atencion" where the HUD, which is HTML, reads
"atención". A Latin-1 msdf font would lift that; it is not in this change.
The forecast panel's own *Briefing tour* button stays English, like the rest
of that panel.

The opening card also shows #654's health trend (`headline.trend`) as a
"Trend" / "Tendencia" row, orange when worse, green when better.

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

N24 adds: no card while the camera flies and the card fully faded in after
landing (and at once under reduced motion); the card's lower edge above the
highest cloud top at every stop; the Knowledge-layer case (banner down, the
caption card in the overlay placer at its framed spot, a pinned file card
stepping aside from it; `24-tour-knowledge-pinned.png`); and the narration
with `speechSynthesis` stubbed before the page loads: the toggle offered and
off with a local voice, nothing spoken until pressed, the choice stored, a
stop read on landing and not during the flight, only the local voice used,
stop silencing it, the stored choice narrating on the next visit, and no
toggle and no speech when the only voices are network ones. Unit tests:
`pickNarrationVoice`, `narrationText`, the panel's `tour` action and the
reveal option.

N29 adds a Spanish run (Playwright context `locale: 'es-ES'`): the page
fetches `sample-briefing.es.json` (the Spanish fixture the same builder
writes), the HUD reads "RECORRIDO DEL INFORME" with Spanish buttons and the
accented headline, the opening card carries "Hoy" / "Tendencia" /
"Recorrido", the 3D card prints only ASCII, the narration uses the local
Spanish voice, and a file stop keeps its path untranslated
(`28-tour-es-intro.png`, `29-tour-es-file.png`).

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
8. In VS Code, open the Project Briefing and press **Tour in XR** with the
   scene running: it switches to the Code forecast and the tour starts.
9. Press **Narrate** in the HUD (shown only if the OS has a local voice):
   each stop is read when the camera lands; reload and start again, and it
   is still on.

## Tour in XR (the panel action)

The Project Briefing's toolbar has **Tour in XR** when an item has a file.
The panel's `tour` action anchors on the first item with a path and runs
`codeXR.analysis.revealInScene(uri, { mode: 'forecast', tour: true })`;
`revealOptionsOf` keeps `tour` only together with `mode: 'forecast'`, the
server's `reveal-in-scene` broadcast carries `tour: true`, and the scene's
reveal handler calls `CodeXRForecastRuntime.startTour()`, which opens the
forecast first when another mode is on show (the pending tour). The file only
picks which running scenes are asked, as for every reveal.

## IDE port

The IDE needs the runtime parts (`briefingTour.js`, the forecast manifest,
`cityScene.js`, `configAndState.js`, `controllerPanel.js`,
`modeLifecycle.js`, the voice `grammar.js` / `executor.js`) and, on its
server, the same wiring: after a ready forecast call
`writeForecastBriefing(staticRoot, revision, service.getDataset())` and
`service.attachBriefing(revision, url)` (or reuse `wireForecast`, which does
both). N29: `writeForecastBriefing` writes the Spanish twin itself, so
reusing it is enough; the runtime picks the file from the page language.

N24 polish: the shared page (`briefingPage.ts`) already renders the *Tour in
XR* button, so the IDE tab shows it; the IDE's briefing action handler (on
the `ide` branch) has to map the `tour` action to its own reveal with
`{ mode: 'forecast', tour: true }`, and its reveal plumbing has to pass
`tour` through to the `reveal-in-scene` payload. The fade-in, the cloud lift
and the narration are runtime-only (`briefingTour.js`) and come with it.

## Not yet

- A cycle frames its files in the forecast city; in the dependency graph it
  could frame the modules themselves (the architecture-smells fly-to).
- The 3D card prints Spanish without accents (ASCII msdf font, see
  "Languages"); a Latin-1 font would fix it.
