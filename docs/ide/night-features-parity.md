# Night improvements in the Code-XR IDE (#631)

The 10-Dec night work (epic #617) landed on `experimental/night-10dic` for the
VS Code extension. Almost all of it lives in shared places — the core under
`apps/vscode-extension/src/core/` (which the IDE imports as `@codexr/core/...`)
and the XR runtimes under `apps/vscode-extension/templates/components/codexr/` —
so the IDE gets it by carrying the same commits. This page records what the
port needed beyond the cherry-picks and how it is verified.

## What reaches the IDE's scene

| Feature | Issue | Where it lives | IDE wiring |
|---|---|---|---|
| Code forecast, the sixth analysis | #618 | `core/forecast/`, `core/server/analysis/forecastHostWiring.ts`, runtime `codexr/forecast/` | Attached by the core's `AnalysisFeatureHost`, which the IDE's analysis server uses as is; its runtime is copied into the scene by `directoryXRParser.ts`. The IDE needed the forecast in the scene control's availability map (`sceneModeControl.ts`) and a name in the scene header (`sceneHeaderModel.ts`, `scene.mode.forecast` in English and Spanish). |
| Voice commands, typed fallback | #619 | runtime `codexr/voice/` | Nothing: the runtime is served with every scene. WebKitGTK (the IDE's engine on Linux) has no `SpeechRecognition`, and the scene webview refuses microphone requests anyway (`src-tauri/src/permissions.rs`), so the IDE always shows the typed command box (`/` or the microphone button). |
| Director camera | #620 | runtime `codexr/agent-flow/agentFlowRuntime/director*.js` | Nothing. |
| Evolution anomalies | #622 | `core/history/evolutionAnomalies.ts`, runtime `projectEvolutionRuntime/anomalyMarkers.js` | Nothing: the movie the IDE generates in the background carries them in its manifest. |
| Architecture smells | #624 | `core/dependencies/architectureSmells.ts`, runtime `dependencyGraphRuntime/architectureSmells.js` | Nothing: they ship inside `dependency-graph.json`. |
| XR performance batches 1 and 2 | #470-#475, #621 | runtimes, `bench:xr` | Nothing. |
| Integration sweep: smells overlay keeps its materials across rebuilds, harness fixes, perf bench scenarios for the night layers | #660 | runtime `dependencyGraphRuntime/architectureSmells.js`, `test/runners/`, `docs/perf/night-10dic-integration.md` | Nothing: carried by the cherry-pick of PR #667. |
| Accented scene text: Latin-1 + Latin Extended-A MSDF font | #664 | runtime `codexr/text-font/` (`codexrTextFontRuntime.js`), `core/analysis/scene-assets/textFontComponentAsset.ts` | Nothing: the IDE builds its scene pages with the core's parsers (`AnalysisOrchestrator`), which copy the runtime and load it before any runtime that creates text (file and directory XR scenes, DOM scene); `tauriBundle.mjs` ships the whole `templates/` tree. Checked by `ide-accented-text`. |

## Conflicts met while porting

- `agentFlowRuntime/viewController.js` (#475): the night branch passes the tick
  arguments through `guardTick` instead of allocating a closure per part per
  frame; the `ide` branch had added the floor accordion and the MCP sky to the
  same loop. Both kept: the accordion goes through a named
  `tickAccordionInto` that stores its "moving" flag on the view, so the loop
  still allocates nothing.
- `templates/components/COMPONENTS.md`: the Director camera line, the forecast
  runtime entry and the IDE's `highlightBoxes.js` note all kept, in load order.

## Verification

`acceptance/scenarios/ide/ideNightFeatures.scenario.mjs` (`ide-night-features`)
drives the real Tauri IDE on a demo lab given a long history by
`acceptance/fixtures/extendDemoHistory.mjs` (about 300 deterministic commits,
two hot files that take most bug fixes, a tagged bulk import and its removal,
a billing <-> loans import cycle). It switches the scene from the IDE's own
scene control and reads the result from the same server in Chromium (the
native scene pane is captured black under Xvfb), and checks the voice fallback
in WebKitGTK itself through WebKitWebDriver and the MiniBrowser that ships with
webkit2gtk. See `docs/testing/acceptance-environment.md`.

`acceptance/scenarios/ide/ideAccentedText.scenario.mjs` (`ide-accented-text`,
#664) gives the lab a history written by "Adrián Núñez" (the `authors` option of
`extendDemoHistory`), runs the IDE in Spanish and reads the scene it serves in
Chromium: the page loads `codexrTextFontRuntime.js` before every other Code-XR
runtime, `CodeXRTextFont` is A-Frame's default text font, and the Code forecast's
Knowledge layer with names shown draws "Adrián Núñez" as written (no folded
accents, no `?` replacement). For its screenshots it applies to the browser copy
only the same MSDF shader patch the harness pages use for SwiftShader (#660);
the glyphs' look in the IDE's own pane stays a needs-human item.

## Follow-ups

- MCP tools for agents: the IDE's analysis tools (`apps/ide/src/main/agents/tools/analysisQueries.ts`)
  read the dependency graph and the evolution movie, but not yet the forecast
  dataset, the smells report or the anomalies.
