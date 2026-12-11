# Project Briefing in the Code-XR IDE (#646)

**Code-XR: Project Briefing** (command palette) opens an editor tab with the
project's briefing: a headline ("N things need attention today"), one card per
source (Code Forecast, Knowledge, Architecture, History) and the ranked items,
each with **Open**, **Show in XR** and **Ask agent**, and **Tour in XR** in its
toolbar (the Briefing tour, below). It is the same briefing
as VS Code's Project Briefing panel and the agents' `get_project_briefing`
tool, built by the shared core (`@codexr/core/briefing/*`), so the three never
rank differently.

## How it is built

| Piece | Where | What it does |
|---|---|---|
| Sources | `main/analysis/briefingService.ts` | `readRiskSources(dir)` (`core/agent-context/riskLens`) on the window's analysis folder (the scene's output directory), then `buildProjectBriefing(sources, { locale })` (`core/briefing/projectBriefing`) in the IDE's display language, plus the English one for **Copy**. No `data.json` yet → the tab says there is nothing to brief from. |
| Page | same | `briefingPageHtml(briefing, { nonce })` (`core/briefing/briefingPage`), with a `<style nonce>` that sets the `--vscode-*` variables and `color-scheme` from the workbench. |
| Actions | same (`BriefingPages`) | The page posts its actions to `window.parent` (it has no `acquireVsCodeApi` here). The renderer forwards each message to main, which validates it with `isBriefingAction(data, briefing)` against **the briefing this window shows** and answers with a command, or null. |
| Tab | `renderer/briefingView.ts` | A custom editor (`briefing:project`) holding the page in `<iframe sandbox="allow-scripts" srcdoc>`: no same origin, so the page cannot reach `window.codexr`. Messages are taken only from that frame. |

The renderer never imports the briefing core (the IDE's lint keeps the shared
core in main, #15); IPC: `codexr:analysis:project-briefing` (theme in, page
out) and `codexr:analysis:briefing-action` (message in, command out).

Commands:

- **open**: Monaco opens the item under the analysed folder.
- **xr**: reveal-in-scene in **the item's own analysis**: the command carries
  `mode: item.xrMode` (`forecast`, `dependency-graph` or `evolution`; null
  for an item with no XR view), so a dependency-cycle card switches the scene
  to the Dependency graph and an event card to the Project evolution, as in
  VS Code (#646, N19). Main checks the mode against `REVEAL_SCENE_MODES`
  (`shared/riskLens.ts`) before posting `reveal-in-scene`, and the shared
  `sceneReveal.js` opens the mode, waits for the node and flies to it (#635).
  The status line says "Showing … in the XR scene." or that no scene shows it.
- **agent**: `briefingAgentPrompt(item, briefing)` (or the whole briefing)
  drafted in the built-in agent's composer, never sent.
- **tour** (#646, N31): **Tour in XR** ("Recorrido en XR"): the Briefing tour
  (`docs/briefing/tour.md`) in the window's scene. The command carries the
  first item with a file; the renderer calls
  `revealInScene(path, { mode: 'forecast', tour: true })`, main keeps `tour`
  only with the forecast (`toRevealOptions`, `shared/riskLens.ts`) and the
  shared server passes it in the `reveal-in-scene` payload, where
  `sceneReveal.js` starts the tour instead of focusing the file. The status
  line says "Starting the Briefing tour in the XR scene." or that no scene
  shows the file.
- **copy**: `briefingText(agentBriefing)`, the **English** briefing (byte for
  byte what `get_project_briefing` returns by default), to the clipboard; the
  status line is `briefingStrings(locale).panel.copied`.
- **refresh**: rebuilds the page.

The tab also rebuilds itself when it is shown again after a theme change, and
when the window's scene opens or updates while it was still waiting for an
analysis.

## Theme

`pageTheme()` sends the webviews' `--vscode-*` set (`webviewTheme()`) plus the
chart and button colours the page uses, read from the IDE's tokens (`--crit`,
`--warn`, `--ok`, `--accent`, `--symbol`, `--button-bg`, …). Main keeps only
`--vscode-*` names with plain values (no `<>{};\`), so a theme cannot close the
style element. No hex in the renderer: the design-token test stays green.

## Security: one script hash in the workbench CSP

A `srcdoc` frame inherits the workbench's Content-Security-Policy
(`script-src 'self' 'wasm-unsafe-eval'`), which blocks the page's inline
script whatever its nonce. The sidecar therefore adds **the sha256 of that one
script** to `script-src` (`buildContentSecurityPolicy({ scriptHashes })`,
`briefingScriptHash()` over `BRIEFING_PAGE_SCRIPT`, exported by the core page).
Only that exact constant script may run; `security.ts` accepts only
`'sha256-…'` sources there, and `test/briefing.test.ts` checks that the hash
matches the page's single script. Any change to the page's script changes the
hash with it (it is computed at start, not copied).

## Language (#646, N29 port)

The briefing follows the IDE's display language (`getLocale()`, the `locale`
setting or the OS): main builds it with `briefingLocaleOf(locale)` (Spanish
for `es`, else English), so the page (`<html lang>`, headline, cards, buttons)
and the agent drafts are Spanish in a Spanish IDE. The tab's title comes from
`briefingStrings(locale).panel.tabTitle` (`ProjectBriefingResult.title`; the
IDE catalogue's `briefing.tabTitle` holds the same words, checked by
`test/briefing.test.ts`, for the moment before main answers). **Copy for an
agent** stays English. The IDE's own notices (no analysis yet, no scene) keep
the IDE catalogue, whose wording names the IDE's actions, not VS Code's.

## The Briefing tour and the health timeline in the IDE (#646, #654)

The IDE runs the same analysis server as VS Code (`wireForecast`), so a ready
forecast writes `forecast/briefing-<rev>.json` and its Spanish twin
`briefing-<rev>.es.json` beside the dataset, and the stable
`/forecast/forecast.json` with its `health` windows; the forecast panel shows
the Health card and the project evolution's HUD its health strip.

The tour's own language is the **scene page's** (`document.documentElement.lang`,
else `navigator.language`), not the IDE's `locale` setting: in the acceptance
run (an IDE set to Spanish on an English system) the briefing tab is Spanish
and the scene pane's tour runs in English. A browser view in Spanish reads the
Spanish briefing (`briefing-<rev>.es.json`).

One local view drives the camera (#352): the IDE's pane runs the tour, and a
browser view of the same scene on this machine starts it too and hands it
over (`getTourState().endReason === 'followed'`).

## Limits

- The tour's language in the IDE's pane follows the pane's page language,
  not the IDE's `locale` setting (above).
- A live theme switch is applied when the tab is shown again or refreshed, not
  while it is in front.

## Verification

- `apps/ide/test/briefing.test.ts`: build and no-analysis, path mapping, every
  action (and the invalid ones rejected), theme injection, per-window pages,
  the CSP hash.
- Acceptance: `ide-project-briefing` (real IDE window, the demo lab with 300
  extra commits): opens the tab from the palette, presses Show in XR and Ask
  agent inside the frame, then a light-theme window and Refresh. Manual rows
  3.9 and 3.11 in [tauri-test-guide.md](tauri-test-guide.md).
- Acceptance: `ide-briefing-tour` (same lab, the IDE in Spanish): the server
  serves `/forecast/forecast.json` with health windows and the tour's briefing
  in English and Spanish; the forecast panel shows the Health card; "Informe
  del proyecto" opens the briefing in Spanish (tab title, `lang="es"`,
  "Recorrido en XR"); pressing it starts the tour in the scene (status line,
  the scene's `lastReveal()` and `getTourState()`; the IDE's pane keeps the
  camera), and the project evolution shows the health line.
- Acceptance: `ide-briefing-modes` (same lab): with the scene on the Code
  forecast, Show in XR on the dependency-cycle card switches the IDE's scene
  to the Dependency graph and flies to the cycle's first file; a forecast card
  switches it back; then the forecast's Knowledge layer is checked for the
  pinned card covering the truck-factor banner (#651), for every file, first
  from the close pose the fly-to left, then from the scene's entry pose.

## The forecast's overlays (#651) in the IDE

The IDE serves the same forecast runtime, so the shared label placer keeps the
pinned file card off the truck-factor banner here too. From the entry pose the
acceptance run found no overlap for the 25 files of the lab (17 cards moved).
Close up too (#651, N28): right after a reveal **flies** the camera to a
building, the camera sits about a metre from the city. There the placer
clips a card that crosses the camera's near plane, counts only what is in
the viewport, measures the card and the banner as the fixed planes they are,
and never moves the card out of sight; when no clear spot in sight is left,
the banner's text steps back while the card covers it. The run asserts it
from that pose: no overlap for the 25 files as the viewer sees them (the
banner's text stepped back for 8 of them). The "10 to 14 of 25" measured
before this change compared bounding boxes, which a slanted plane far
exceeds; the plugin's PR #665 has the measurement. The fly-to's own framing
can leave the flown file's card above the view in this small lab (the
camera lands at roof height); that is the framing, not the placer.
