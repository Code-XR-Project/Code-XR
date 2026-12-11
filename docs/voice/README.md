# Voice commands in the XR scene

Story #619 (epic #617). Drive the scene by voice ("show dependency graph", "play", "faster", "focus on parser", "reset view") or, where the browser has no speech recognition, by typing the same commands. Manual checks: [test-guide.md](test-guide.md).

## Using it

| Where | Talk | Type |
|---|---|---|
| Desktop browser | Hold **V** and speak, release to run. Or click the microphone (bottom left): it listens for one utterance; click again to stop early. Holding the button works like V. | Press **/**, type, **Enter**. **Esc** closes. |
| Headset (Quest browser, any WebXR session) | Hold **Y** (left controller) or **B** (right controller). The caption and the result appear on a small panel under your view. | n/a |
| Browser without speech recognition (Firefox, the IDE's WebKitGTK view) | The microphone is drawn crossed out; V or a click opens the typed box with the reason. | Same as desktop. |

The **EN/ES** chip next to the microphone sets the recognition language (`en-US` or `es-ES`, remembered in `localStorage` under `codexr:voice:lang`; the first default follows `navigator.language`). The grammar always accepts both languages; the chip only tells the browser's recognizer what to expect. Replies come in the language of the command.

## Privacy and consent

Code-XR records nothing and sends nothing. Transcription is done by the browser's own Web Speech engine, and in Chrome that engine is an online service. Because the project's rule is no network use without explicit consent, the first press shows a card explaining this, with **Enable voice** / **Not now**; nothing listens until it is accepted (stored as `codexr:voice:consent = granted`). In a headset, where the DOM card cannot be seen, the first press shows the notice on the in-view panel and a second press within ten seconds is the consent. The typed box never needs consent.

## What you can say

The help card ("help", "what can I say", "ayuda", "qué puedo decir") lists examples. The full grammar:

| Intent | English examples | Spanish examples | Carried out by |
|---|---|---|---|
| Switch analysis | show dependency graph, classic analysis, historical comparison, project evolution, agent flow, show the movie, go back to the classic view | muestra el grafo de dependencias, análisis clásico, comparación histórica, evolución del proyecto, flujo de agentes, vuelve al análisis clásico | `CodeXRAnalysisModeRuntime.selectModeOption(id)`: exactly what a click on the selector option does (a disabled option answers with its reason) |
| Play / pause | play, resume, play the movie / pause, stop | reproduce, dale, sigue / pausa, para, detente | Evolution: the panel's `togglePlay`. Agent flow: `play` / `pause` of the playback machine |
| Speed | faster, slower, speed two, 2x, half speed, normal speed, double speed, one point five x | más rápido, más lento, velocidad dos, a media velocidad, velocidad uno y medio | `setSpeed`; faster/slower walk the panel presets (evolution 0.5/1/2, agent flow 0.5/1/2/4) |
| Real time (agent flow) | real time, turn off real time, fixed pace | tiempo real, desactiva el tiempo real | `setRealTime` |
| Jump | jump to start, rewind, go to the end | al principio, rebobina, salta al final | Evolution: `pause` + `seek`. Agent flow: `seek(-1)` / `seek(last)` |
| Step | next, next frame, step back, previous | siguiente, anterior, atrás | Evolution: `nextFrame` / `previousFrame`. Agent flow: `stepForward` / `stepBack` |
| Focus | focus on parser, fly to analysis mode runtime, go to parser dot ts, find the src folder | enfoca parser, vuela a analysis mode runtime, busca la carpeta core, llévame a main | Classic analysis and dependency graph: `CodeXRSceneReveal.focus(path)`, the "Reveal in XR scene" marker and legend (#178) (in the dependency graph the node's card, or its collapsed folder card, is pinned) plus the desktop camera flight (#635). Code forecast: `CodeXRForecastRuntime.flyToFile`. Project evolution: `CodeXRProjectEvolutionRuntime.flyToFiles` |
| Reset view | reset view, recenter, home view | restablece la vista, centra la cámara | Dependency graph: its own `resetView()`. Elsewhere: the rig back to its starting pose (in a headset x/z and heading only), look-controls levelled, reveal marker cleared |
| Labels | hide labels / legends / tooltips | oculta las etiquetas | Clears the reveal marker, the dependency graph's legends and any open Babia legend. "show labels" answers with a hint (labels appear on hover) |
| Agent flow overlays | show heat map, hide trail, toggle rings, blast radius on, see through off | muestra el mapa de calor, quita la estela | `CodeXRAgentFlowRuntime.setToggle(key, on)`: the panel's toggle buttons |
| Briefing tour (#646) | start the briefing, brief me, next stop, previous stop, stop tour (while a tour runs, next / back / pause / play drive it) | empieza el informe, dame el informe del día, siguiente parada, parada anterior, termina el recorrido | `CodeXRForecastRuntime.startTour` / `nextStop` / `previousStop` / `pauseTour` / `resumeTour` / `stopTour`; from another mode it opens the Code forecast first ([briefing/tour.md](../briefing/tour.md)) |
| Help | help, what can I say, close help | ayuda, qué puedo decir, cierra la ayuda | The help card |

Commands that do not apply to the current analysis say so ("Playback works in project evolution and agent flow", "Generate a project evolution movie first", "Focus works in the classic analysis, the dependency graph, the forecast and project evolution") instead of failing silently.

### Matching

- Normalisation: lower case, accents removed, punctuation dropped (dots inside names kept), politeness and wake words dropped ("please", "por favor", "hey", "Code XR", "can you").
- Numbers may be words in either language ("two", "dos", "one point five", "uno y medio").
- Short commands match the whole utterance, so "back" never fires from inside "go back to the classic view".
- If nothing matches exactly: each unknown word of five letters or more is corrected to the one vocabulary word within edit distance 1 (2 from eight letters) — "dependancy" becomes "dependency" — and then the whole utterance is compared with canonical phrases (similarity 0.75 or more): "pase" is "pause". The browser's three alternatives are tried in order and an exact command beats a focus, which beats a fuzzy guess.
- File and folder names are matched against the files of the current view (the chart's rows in the classic analysis, the loaded dataset in the dependency graph, so files inside a collapsed folder count). Names are split into words the way they are said (camelCase, snake_case, kebab-case, dots, digits), "dot"/"punto" and "slash"/"barra" become characters, and the score combines whole-name similarity with word coverage; words that only name a parent folder ("core parser") add a little. A folder resolves to one of its files for the marker. Below 0.6 nothing is picked.

## Where it lives

`apps/vscode-extension/templates/components/codexr/voice/codexrVoiceRuntime/` (multi-part runtime, assembled into `codexrVoiceRuntime.js`):

| Part | Role |
|---|---|
| `grammar.js` | Opens the IIFE. Pure: normalisation, phrase tables, rules, fuzzy passes, help examples. `parseCommand(text)` |
| `nameMatcher.js` | Pure: `buildNameCandidates(paths)`, `matchName(query, candidates)` |
| `executor.js` | Maps intents onto the existing runtime calls (table above); messages in EN/ES |
| `recognition.js` | Web Speech wrapper (`SpeechRecognition` / `webkitSpeechRecognition`), one utterance per press, interim + up to three final alternatives |
| `hud.js` | Microphone button with listening ring (static ring under `prefers-reduced-motion`), live caption, result toast, EN/ES chip, consent card, typed box, help card, in-headset caption panel |
| `registration.js` | Keys (V, /, Esc), controller buttons, consent, public API `window.CodeXRVoiceRuntime`; closes the IIFE |

It is injected into every XR analysis scene (file, directory and project analyses share `templates/xr/file/xr-visualization.html`): `src/core/analysis/scene-assets/voiceComponentAsset.ts`, the copy step and required list of `fileXRParser.ts`, the asset list of `directoryXRParser.ts`, and the script tag after the drill-down runtime. It loads last among the mode runtimes because it only calls their public APIs at command time. The DOM visualization scene does not load it.

Two small public additions were needed so the voice path calls the same code as the panel: `CodeXRAnalysisModeRuntime.selectModeOption(id)` (the selector's option list is now built by one `listSelectorOptions()` used for both rendering and selection) and `togglePlay` / `nextFrame` / `previousFrame` / `setSpeed` on `CodeXRProjectEvolutionRuntime` (the functions the panel buttons already call).

### API

`window.CodeXRVoiceRuntime`: `run(text)` (as typed), `handleTranscript(alternatives)` (as spoken), `parse(text)`, `startListening()`, `stopListening()`, `openCommandBox()`, `showHelp(lang)`, `hideHelp()`, `setLang('en'|'es')`, `getState()` (supported, listening, lang, consented, last command and result, history). Every executed command also dispatches a `codexr-voice-command` DOM event with `{ command, result }`.

## Tests

- `apps/vscode-extension/test/analysis/voiceRuntime.test.cjs` (unit, in the default gate): grammar in both languages for every intent, fuzzy passes, help phrases all parse exactly, name matcher, executor against fake runtimes (asserting the exact calls), listener event handling.
- `apps/vscode-extension/test/runners/run-voice-harness.cjs` (Playwright Chromium): loads the runtime into the mode-cycle and Agent Flow harness pages with a fake `webkitSpeechRecognition` that emits transcripts, and checks the consent gate, "show dependency graph" really switching the mode, "focus on server" placing the reveal marker, typed Spanish commands, WASD isolation while typing, help, Agent Flow play/pause/speed/seek/toggles, and the unsupported-browser path. `--shots DIR` writes showcase screenshots.

## Known limits

- Focus works in the classic analysis, the dependency graph, the Code forecast and the evolution movie; not yet in agent flow or historical comparison.
- In a headset focus only marks (the flight is desktop-only, see below).
- Historical comparison has no voice control beyond switching to it (picking the two revisions is still done in the panel).
- In a headset the consent is a double press, and recognition depends on the headset browser: whether Quest Browser exposes a working `webkitSpeechRecognition` is not verified yet (step 7 of the test guide). Where it does not, the panel says voice is not available.

## Fly to (#635)

On a desktop screen "focus on", "fly to", "take me to", "vuela a", "llévame a"... also fly the camera to the target with the shared flight of [docs/xr/fly-to.md](../xr/fly-to.md): an eased arc that ends framing the file's element, node or building, in front of it and looking at it. The toast says "Flying to <path>" (Spanish: "Volando a <path>"); a folder flies to the file shown for it ("Folder src/app: flying to main.ts"). Any movement key, the wheel or a drag hands the camera back at once; "reset view" cancels a flight. In VR / AR the camera never moves: the marker alone stays and the toast keeps "Focused on <path>". Under reduced motion the camera cuts there. The result carries `flown: true|false`. Checked by `run-voice-harness.cjs` (lands within 2 cm of the framing pose looking at `src/server.ts`; W mid-flight hands back).
