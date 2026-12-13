# Voice commands in the XR scene

Story #619 (epic #617). Drive the scene by voice ("show dependency graph", "play", "faster", "focus on parser", "reset view") or, where the browser has no speech recognition, by typing the same commands. Since #682 the phrases below are no longer required: free sentences in English or Spanish are interpreted too ([Free language](#free-language-682)). Manual checks: [test-guide.md](test-guide.md).

## Using it

| Where | Talk | Type |
|---|---|---|
| Desktop browser | Hold **V** and speak, release to run. Or click the microphone (bottom left): it listens for one utterance; click again to stop early. Holding the button works like V. | Press **/**, type, **Enter**. **Esc** closes. |
| Headset (Quest browser, any WebXR session) | Hold **Y** (left controller) or **B** (right controller). The caption and the result appear on a small panel under your view. | n/a |
| Browser without a working speech recognizer (Firefox, the Code-XR IDE's WebView2, WebKitGTK and WKWebView views) | #687: the same keys, with **local speech-to-text** (below): the scene records the audio and the editor transcribes it on this computer. The first time, a card offers the one-time model download. Without a microphone API at all the microphone is drawn crossed out and V opens the typed box. | Same as desktop. |

The **EN/ES** chip next to the microphone sets the recognition language (`en-US` or `es-ES`, remembered in `localStorage` under `codexr:voice:lang`; the first default follows `navigator.language`). The grammar always accepts both languages; the chip only tells the browser's recognizer what to expect. Replies come in the language of the command.

## Local speech-to-text (#687)

Chrome sends speech to Google's service; the Code-XR IDE's WebView2 exposes `webkitSpeechRecognition` with no service behind it (every attempt ends in `network`, "El servicio de voz del navegador no responde"), and Firefox and WebKit have no recognizer. For those the scene uses its own path:

| | |
|---|---|
| When | Automatically where Web Speech is missing, inside the Code-XR IDE (`window.CodeXRHostBridge` present), or after a Web Speech `network` / `service-not-allowed` error, which is remembered for the browser session (`sessionStorage` `codexr:voice:browser-failed`); if V is still held the same press carries on locally. `CodeXRVoiceRuntime.setEngine('auto' \| 'browser' \| 'local')` chooses explicitly (`localStorage` `codexr:voice:engine`). |
| Scene | `localSpeech.js`: push-to-talk records with `getUserMedia` (mono, echo cancellation and noise suppression on) through a ScriptProcessor, at most 30 s, downsamples to 16 kHz (a Hann-windowed sinc low-pass at 7.2 kHz, #692; the first box filter folded the 8-24 kHz band over the speech) and encodes 16-bit little-endian PCM in memory, and sends it to the host in 3-second chunks. The caption says *Transcribing...* / *Transcribiendo...*; the returned text goes through the grammar, the local scorer and the AI exactly like a browser transcript. |
| Protocol | Room messages, answered to the asking peer only: `voice-speech` { requestId, action: status \| download } → `voice-speech-status` { state: absent \| downloading \| ready \| failed \| unavailable, received, total, model }; `voice-transcribe` { requestId, lang, index, total, pcm (base64) } → `voice-transcribe-result` { ok, text } or { ok: false, reason }. #697, live transcript: while the key is held the scene sends the audio recorded since the last piece about every 0.8 s as `voice-transcribe-partial` { requestId, lang, seq, pcm }; the host keeps one transcription of the audio so far in flight per peer (pieces that land meanwhile only mark it dirty) and answers `voice-transcribe-partial-result` { requestId, text } for each new text, and stops when the final `voice-transcribe` arrives. The caption shows the words so far and, once the grammar or the local scorer understands them, the command they make ("muestra el grafo de dependencias… → Dependency graph"); nothing runs before release and the AI is never asked for a partial. Web Speech interim results get the same caption. A page that defines `window.CodeXRVoiceSpeechHost` (the harness) is used instead of the room. Contract: `core/voice/speechProtocol.ts`. |
| Host (shared) | `core/server/analysis/voiceSpeechBridge.ts` (local peers only; chunks reassembled per peer, size and order checked; one transcription at a time; #692: `prepareSpeechAudio` cuts the silence before and after the speech, keeping 0.25 s / 0.35 s margins, removes the DC offset and brings the peak to 0.9 at most 12x, and audio with no speech is answered `empty` without running the model; `cleanTranscript` drops Whisper's training-data sign-offs such as "Subtítulos realizados por la comunidad de Amara.org" or "Gracias por ver el vídeo", noise-only answers and decoding loops) and `core/voice/localSpeech.ts` (model cache, download, engine). Both hosts use them as they are: the paths come from `CodeXRHost.paths` (`<installRoot>/dist/speech` for the engine, `<globalStorage>/speech-models` for the model). VS Code: the extension's folder and its global storage. Code-XR IDE: the installed resources and the IDE's per-user storage. |
| Engine | `core/voice/whisperEngine.ts`, its own webpack bundle `dist/speech/whisperEngine.js` beside `ort-wasm-simd-threaded.wasm` and `.mjs`: Whisper through Transformers.js on ONNX Runtime's **WebAssembly** build, so no native module and no compiler, the same files on Windows, macOS and Linux, running in plain Node (the extension host or the IDE's sidecar). Greedy decoding in the chosen language, capped at about twelve tokens per second of audio so a decoding loop stops early (#692); up to four threads, leaving one core free. Loaded and warmed on a second of silence when the scene first asks for the status (the first press) and after a download, so the first transcription does not pay the model load (#692); remote models are off and the .wasm is read from disk, so it never touches the network. |
| Model | `onnx-community/whisper-small` (multilingual, 8-bit quantized; #692, chosen by Adrián on 11-Dec over whisper-base for Spanish, which an earlier build used and which is deleted once small is in place): `config.json`, `generation_config.json`, `preprocessor_config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/encoder_model_quantized.onnx`, `onnx/decoder_model_merged_quantized.onnx`, about 250 MB, from `https://huggingface.co/onnx-community/whisper-small/resolve/main/...`. Downloaded into `<model>.partial`, checked and then moved into place with a `.complete.json` marker. |
| Code-XR IDE | The scene view's session grants the microphone, and only the microphone (never the camera), to a page on the scene's own loopback server (`apps/ide/src/main/analysis/sceneMicrophonePolicy.ts`, applied in `sceneView.ts` through the core's permission bridge, `src-tauri/src/permissions.rs`). macOS: `src-tauri/Info.plist` carries `NSMicrophoneUsageDescription`, which Tauri merges into the app bundle; the system asks once. Linux: the scene views already have WebKitGTK's media stream setting on. The installers ship `dist/speech` beside `dist/code_analysis` (`scripts/tauriBundle.mjs`), and the installed smoke check looks for `dist/speech/whisperEngine.js`. |
| Size | The engine adds about 3.9 MB to the VSIX (14.3 MB unpacked: the .wasm is 14 MB) and the same `dist/speech` folder to the IDE's installers. |

Consent and privacy: the model is downloaded only after a card in the HUD that names it, its size and its source (**Download** / **Not now**); "Not now" is remembered for the page, and the next press opens the typed box instead. After the download recognition works offline. The audio is kept in memory only, goes to the analysis server on this computer and nowhere else, and is never written to disk; a guest through a tunnel or the LAN is refused. No telemetry. To remove the model delete `speech-models/` in the host's storage (VS Code: the extension's global storage folder; IDE: its user-data folder).

Errors are named in the caption and toast: no engine in this build, not connected to the editor, microphone denied or missing, too long (over 30 s), nothing heard, transcription too slow (45 s), download failed (with the reason).

## Dictation into the chat and the editor (#951)

The same local Whisper model also takes dictation, outside the scene:

- **Code-XR IDE**: a microphone button in every chat's message box, and the `chat.dictate` key (**Ctrl+Shift+Space**, **Cmd+Shift+Space** on macOS; rebindable in Keyboard Shortcuts, listed in the command palette as *Chat: Start or Stop Dictation*). Press to start, press again to stop and insert; **Esc** discards. While you speak, the words heard so far show under the message box (#697's live partials); when it stops, the cleaned text goes in at the caret, or over the selection. The language is the *Chat: Dictation language* setting (`chat.dictationLanguage`: `auto` follows the IDE's display language, or `en` / `es`).
- **VS Code**: *Code-XR: Dictate Prompt* opens a small panel that records with the same model and inserts the text at the cursor of the editor that was active (or copies it when there was none). Where VS Code does not give a webview the microphone, the panel says so and offers *Transcribe a WAV file*, which plays a recording through the same pipeline.

Nothing is copied from the scene: the client session (`core/voice/dictationSession.ts`: status, consent, partials, final text, discard), the capture (`core/voice/dictationCapture.ts`: getUserMedia, ScriptProcessor, `downsampleTo16k`, 0.8 s pieces) and the text rules (`core/voice/dictationText.ts`: insertion at the caret, language) are shared by both hosts, and the host side (`core/server/analysis/dictationHost.ts`) hands every message to the scene's own handlers in `voiceSpeechBridge.ts`, so the model, its consent, its storage (`speech-models/`), `prepareSpeechAudio` and `cleanTranscript` are the scene's. When the model is missing, the message box shows the same consent as the scene's card (size and source) and nothing is downloaded until you accept.

The microphone: the IDE grants it to the workbench page only for audio, only from the app's own origin and only within ten seconds of a press of the dictation button or key (`apps/ide/src/main/dictation/dictationMicrophonePolicy.ts`); the operating system then asks once (Windows privacy settings, macOS's prompt with the app's microphone description). By engine:

| Engine | Status |
|---|---|
| WebView2 (Windows) | `getUserMedia` is there; the permission request goes through the policy above. |
| WKWebView (macOS) | Asks the app's delegate for the microphone; the app's `NSMicrophoneUsageDescription` is shown by macOS. |
| WebKitGTK (Linux) | `getUserMedia` exists only with the media stream setting, which the app's windows now turn on (`enable_media_stream` in `src-tauri/src/permissions.rs`); it needs a GStreamer build with PulseAudio/PipeWire capture. An IDE built before #951 shows "This window cannot record audio on this system". |
| VS Code webview | Usually refuses media permissions: use *Transcribe a WAV file*, or dictate in the IDE. |

The acceptance scenario `acceptance/scenarios/ide/morningDictation.scenario.mjs` drives the real window with a recorded WAV played into the page's capture code by a scripted microphone and a fake engine (the model cannot be downloaded in CI); the real model and a real microphone are a manual test.

## Privacy and consent

With the browser's recognizer Code-XR records nothing and sends nothing (the local path above records only while you hold the key, for the host on this computer). Transcription is done by the browser's own Web Speech engine, and in Chrome that engine is an online service. Because the project's rule is no network use without explicit consent, the first press shows a card explaining this, with **Enable voice** / **Not now**; nothing listens until it is accepted (stored as `codexr:voice:consent = granted`). In a headset, where the DOM card cannot be seen, the first press shows the notice on the in-view panel and a second press within ten seconds is the consent. The typed box never needs consent.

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
| Team ghosts (#1013) | show the team, who touched what, replay the history, follow A.M., stop following, newcomer tour, show me around (in the Team layer, play / pause / faster / to the start drive the replay) | muestra el equipo, reproduce la historia, sigue a A.M., deja de seguir, visita guiada, enséñame el proyecto | `CodeXRForecastRuntime.showTeam` / `playTeam` / `followGhost` / `startNewcomerTour`; opens the Code forecast first ([team-ghosts/README.md](../team-ghosts/README.md)) |
| Director camera (agent flow, #682) | director on, turn off the director | activa el director, desactiva el director | `CodeXRAgentFlowRuntime.setDirector(true/false)`: the panel's Director button. Desktop only: in VR / AR it answers that it is not available |
| AI interpretation (#682) | turn on AI interpretation, turn off AI interpretation | activa la IA, desactiva la IA | The AI consent (below): "off" revokes it, "on" shows the consent card |
| Ask a building (#1002) | ask parser why it is so complex, parser, why are you so complex?, who knows you best? (with a building pinned or asked last; any phrase while a building waits with "Hold Y or B and ask me") | pregúntale al servidor por qué es tan complejo, ¿quién te conoce mejor?, ¿por qué fallas tanto? | `CodeXRDrillDownRuntime.askBuilding({ path, question, lang, source: 'voice' })`: the building answers in its speech bubble and reads the answer aloud with a local voice ([building-talk/README.md](../building-talk/README.md)) |
| Help | help, what can I say, close help | ayuda, qué puedo decir, cierra la ayuda | The help card (it also explains that free language works) |

Commands that do not apply to the current analysis say so ("Playback works in project evolution and agent flow", "Generate a project evolution movie first", "Focus works in the classic analysis, the dependency graph, the forecast and project evolution") instead of failing silently.

### Matching

- Normalisation: lower case, accents removed, punctuation dropped (dots inside names kept), politeness and wake words dropped ("please", "por favor", "hey", "Code XR", "can you").
- Numbers may be words in either language ("two", "dos", "one point five", "uno y medio").
- Short commands match the whole utterance, so "back" never fires from inside "go back to the classic view".
- If nothing matches exactly: each unknown word of five letters or more is corrected to the one vocabulary word within edit distance 1 (2 from eight letters) — "dependancy" becomes "dependency" — and then the whole utterance is compared with canonical phrases (similarity 0.75 or more): "pase" is "pause". The browser's three alternatives are tried in order and an exact command beats a focus, which beats a fuzzy guess.
- File and folder names are matched against the files of the current view (the chart's rows in the classic analysis, the loaded dataset in the dependency graph, so files inside a collapsed folder count). Names are split into words the way they are said (camelCase, snake_case, kebab-case, dots, digits), "dot"/"punto" and "slash"/"barra" become characters, and the score combines whole-name similarity with word coverage; words that only name a parent folder ("core parser") add a little. A folder resolves to one of its files for the marker. Below 0.6 nothing is picked.

## Free language (#682)

You do not have to learn the phrases. A sentence the grammar does not match goes through three layers, in order:

1. **The grammar**, exactly as above (fuzzy passes included). A grammar "focus" whose name matches no file on show ("show me which files are the most complex") is not taken as a focus: the sentence goes on to layer 2, and only if that finds nothing does the focus answer "No file sounds like ...".
2. **A local scorer** (`interpreter.js`, pure, nothing leaves the page). The sentence is split into clauses at commas and at "and", "then", "y", "luego", "después"...; each clause is tried against the grammar first, then against keyword, synonym and stem cues in both languages. A mode needs a score of 3 and a lead of 1 over the next mode, otherwise nothing is guessed; playback, speed, overlays, the Director, the briefing tour, reset and help each need one clear cue. At most four actions, the mode switch first.
3. **The AI of the host**, only when 1 and 2 found nothing **and** the person consented. The answer is validated against the action catalogue; anything else is dropped.

What the local scorer understands, for example:

| Said | Understood |
|---|---|
| enséñame cómo han ido cambiando las dependencias / I want to see how dependencies evolved | project evolution (how something changed outweighs what changed) |
| quiero ver qué ficheros son más complejos / show me which files are the most complex | classic analysis |
| enséñame qué ficheros van a cambiar más / show me which files are the riskiest | Code forecast |
| muéstrame las relaciones entre módulos, quién importa a quién | dependency graph |
| compara esta versión con la anterior | historical comparison |
| qué ha hecho Claude | agent flow |
| llévame al parser y pon el mapa de calor | focus parser + heat map on |
| abre la evolución del proyecto y dale al play / open the evolution and play it | project evolution + play (play waits until the evolution is on the table) |
| quiero ver la película del proyecto a doble velocidad | project evolution + speed 2x |
| pon la cámara automática / quita la estela y activa el director | Director on / trail off + Director on |

Before it runs, the caption shows what was understood: *Entendido: abrir la evolución del proyecto + reproducir* (*Understood: ...* in English). The toast then lists each action's result. After a mode switch the next action waits (up to 10 s) until the new analysis is on the table.

### The AI path

| | |
|---|---|
| Scene → host | room message `voice-interpret` { requestId, utterance (≤ 300 chars), lang, mode, files (≤ 200 relative paths of the current view) } over the collaboration room, answered to that peer only with `voice-interpret-result` { requestId, ok, actions, reply } or { ok: false, reason }. A page that defines `window.CodeXRVoiceAiHost.interpret(request)` (the harness, or an embedder) is used instead |
| Server (shared core) | `core/server/analysis/voiceInterpretBridge.ts`: refuses a peer that is not on this machine (a guest through a tunnel or the LAN), one request at a time per peer, re-checks and truncates the request, builds the prompt (`core/voice/voiceIntentCatalogue.ts`), calls `CodeXRHost.interpretWithAi`, validates the answer against the catalogue |
| VS Code extension | `app/host/vscodeAiInterpreter.ts`: the person's own Claude Code (`claude` on PATH), else VS Code's language model API (`vscode.lm.selectChatModels`, for example GitHub Copilot, which shows VS Code's own permission prompt the first time) |
| Code-XR IDE | the IDE host's `interpretWithAi`: Claude Code, from PATH or the copy the IDE installed for its agent chat (IDE line only) |
| Claude Code call | `core/voice/claudeCodeInterpreter.ts`, shared: `claude -p --output-format json --model haiku --tools "" --strict-mcp-config --no-session-persistence --system-prompt ... --json-schema ...`, prompt on stdin, in an empty temporary folder. No tools, no MCP servers, no session saved, so it can neither read nor run anything; an older CLI that rejects a flag is retried once with `-p --output-format json`. It uses the person's own Claude Code sign-in; Code-XR stores no key |
| Timeouts | the host stops waiting after 14 s, the scene after 15 s ("The AI did not answer within 15 seconds ...") |

The prompt carries only the utterance, the action catalogue, the current analysis and the file names on show, never file contents. The reply is checked twice (server and scene) against the same catalogue: an unknown intent, a missing or extra field, a value outside its list or range drops that action, and nothing is ever run as code. With no AI in the host the scene says so plainly ("No AI is available in this editor: install Claude Code (the claude command) or a VS Code chat model such as GitHub Copilot. Only the built-in phrases and keywords work.").

### Consent

The first time a sentence reaches layer 3 a card in the HUD (same place and pattern as the voice consent) explains what would be sent and that the AI provider is an online service: **Use the AI** / **Not now**. Nothing is sent before **Use the AI**; the choice is stored as `codexr:voice:ai-consent = granted`. "Not now" is not remembered (the card comes back next time). "turn off AI interpretation" / "desactiva la IA" stores `revoked`: from then on an unmatched sentence just says AI interpretation is off, until "turn on AI interpretation" / "activa la IA" shows the card again. In a headset, where the card cannot be seen, layer 3 only runs if consent was already given on the desktop. No telemetry: nothing is logged or sent anywhere else.

## Where it lives

`apps/vscode-extension/templates/components/codexr/voice/codexrVoiceRuntime/` (multi-part runtime, assembled into `codexrVoiceRuntime.js`):

| Part | Role |
|---|---|
| `grammar.js` | Opens the IIFE. Pure: normalisation, phrase tables, rules, fuzzy passes, help examples. `parseCommand(text)` |
| `nameMatcher.js` | Pure: `buildNameCandidates(paths)`, `matchName(query, candidates)` |
| `interpreter.js` | Pure (#682): `ACTION_CATALOGUE`, `validateAction(s)`, `splitClauses`, `scoreUtterance`, `interpretLocal(command, alternatives, { files })`, `describeActions` |
| `executor.js` | Maps intents onto the existing runtime calls (table above); messages in EN/ES |
| `recognition.js` | Web Speech wrapper (`SpeechRecognition` / `webkitSpeechRecognition`), one utterance per press, interim + up to three final alternatives |
| `localSpeech.js` | #687: the local listener with the same shape: microphone capture, 16 kHz PCM, chunks to the host, model status |
| `hud.js` | Microphone button with listening ring (static ring under `prefers-reduced-motion`), live caption, result toast, EN/ES chip, consent card, typed box, help card, in-headset caption panel |
| `registration.js` | Keys (V, /, Esc), controller buttons, consent, the three-layer plan runner and the AI request (#682), public API `window.CodeXRVoiceRuntime`; closes the IIFE |

It is injected into every XR analysis scene (file, directory and project analyses share `templates/xr/file/xr-visualization.html`): `src/core/analysis/scene-assets/voiceComponentAsset.ts`, the copy step and required list of `fileXRParser.ts`, the asset list of `directoryXRParser.ts`, and the script tag after the drill-down runtime. It loads last among the mode runtimes because it only calls their public APIs at command time. The DOM visualization scene does not load it.

Two small public additions were needed so the voice path calls the same code as the panel: `CodeXRAnalysisModeRuntime.selectModeOption(id)` (the selector's option list is now built by one `listSelectorOptions()` used for both rendering and selection) and `togglePlay` / `nextFrame` / `previousFrame` / `setSpeed` on `CodeXRProjectEvolutionRuntime` (the functions the panel buttons already call).

### API

`window.CodeXRVoiceRuntime`: `run(text)` (as typed; for a sentence that needs the AI or waits on a mode switch it returns `pending: true` and the history entry completes later with `done: true`), `interpret(text, { files })` (layers 1 and 2 without running anything), `setAiInterpretation(enabled)`, `setEngine('auto'|'browser'|'local')` (#687), `interpreter`, `handleTranscript(alternatives)` (as spoken), `parse(text)`, `startListening()`, `stopListening()`, `openCommandBox()`, `showHelp(lang)`, `hideHelp()`, `setLang('en'|'es')`, `getState()` (supported, listening, lang, consented, `aiConsent`, `aiPending`, last command and result, history; each entry carries `source`: grammar, local, ai or none, and `actions`). Every executed command also dispatches a `codexr-voice-command` DOM event with `{ command, result }`.

## Tests

- `apps/vscode-extension/test/analysis/voiceRuntime.test.cjs` (unit, in the default gate): grammar in both languages for every intent, fuzzy passes, help phrases all parse exactly, name matcher, executor against fake runtimes (asserting the exact calls), listener event handling.
- `apps/vscode-extension/test/analysis/voiceIntentCatalogue.test.cjs` (unit, #682): the host catalogue equals the browser one, request and answer validation, the prompt builder, the Claude Code call against a fake process (empty folder, stdin, timeout, missing CLI, retry for an old CLI), the VS Code adapter's fallback to `vscode.lm`, and the room handler (local only, one at a time, validated answers).
- `voiceRuntime.test.cjs` also covers the local scorer in both languages and multi-clause sentences, the browser validator, the Director and AI phrases, and the AI path against a fake host (consent, revoked, unavailable, invalid answers, play waiting for the mode switch).
- `apps/vscode-extension/test/analysis/localSpeech.test.cjs` (unit, #687): PCM encoding and 16 kHz downsampling (scene and host identical), chunking under the room limit, protocol validation, the host service against a fake fetch and a fake engine (status touches no network, one download, progress, failed download leaves nothing, transcription only with the model), the room handlers (guests refused, reassembly, named errors) and the scene's local listener with a fake microphone.
- `apps/vscode-extension/test/runners/run-voice-harness.cjs` (Playwright Chromium): loads the runtime into the mode-cycle and Agent Flow harness pages with a fake `webkitSpeechRecognition` that emits transcripts, and checks the consent gate, "show dependency graph" really switching the mode, "focus on server" placing the reveal marker, typed Spanish commands, WASD isolation while typing, help, Agent Flow play/pause/speed/seek/toggles, and the unsupported-browser path, and (#682) a free-language scenario with a fake host interpreter: a Spanish sentence understood locally, the AI consent card (nothing sent before it), the thinking caption, an invalid action dropped, the request carrying only the five fields, the 15 s timeout, revoking with "desactiva la IA", and the help card's free-language note, and (#687) the WebView2 case: a recognizer failing with `network`, the switch to the local engine, the model consent card (size and source, nothing downloaded and no microphone before it), the download progress, a real Web Audio signal recorded through a fake `getUserMedia` and sent as about 1.2 s of 16 kHz PCM to a fake host, and the returned text switching the mode. `--shots DIR` writes showcase screenshots.

## Known limits

- Focus works in the classic analysis, the dependency graph, the Code forecast and the evolution movie; not yet in agent flow or historical comparison.
- In a headset focus only marks (the flight is desktop-only, see below).
- Historical comparison has no voice control beyond switching to it (picking the two revisions is still done in the panel).
- In a headset the consent is a double press, and recognition depends on the headset browser: whether Quest Browser exposes a working `webkitSpeechRecognition` is not verified yet (step 7 of the test guide). Where it does not, the panel says voice is not available.

## Fly to (#635)

On a desktop screen "focus on", "fly to", "take me to", "vuela a", "llévame a"... also fly the camera to the target with the shared flight of [docs/xr/fly-to.md](../xr/fly-to.md): an eased arc that ends framing the file's element, node or building, in front of it and looking at it. The toast says "Flying to <path>" (Spanish: "Volando a <path>"); a folder flies to the file shown for it ("Folder src/app: flying to main.ts"). Any movement key, the wheel or a drag hands the camera back at once; "reset view" cancels a flight. In VR / AR the camera never moves: the marker alone stays and the toast keeps "Focused on <path>". Under reduced motion the camera cuts there. The result carries `flown: true|false`. Checked by `run-voice-harness.cjs` (lands within 2 cm of the framing pose looking at `src/server.ts`; W mid-flight hands back).
