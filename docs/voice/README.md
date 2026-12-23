# Talk to your AI chat from the XR scene

Story #1159 (epic #1100; it replaces the voice commands of #619 and the free language of #682, removed on Adrián's request of 22 Dec 2026). The microphone of the scene talks to the AI chat you have open on that project, not to a model of Code-XR's own: what you say goes to the chat as your own message, exactly as said, and the chat's answer comes back to the scene, shown and read aloud. When no chat is detected, the scene offers no microphone at all. Manual checks: [test-guide.md](test-guide.md).

Which chats count:

- **Claude Code with the Code-XR plugin** (the Agent Kit, `/code-xr`), in a terminal or in the VS Code extension of Claude Code, running in the scene's folder (or a folder inside it, or one that contains it). It needs Claude Code's hooks modules ("mods"); where they are off, the chat is simply not detected.
- **An open chat of the Code-XR IDE** on that folder (any of its agents).

**Which chat hears you (#1169).** Only chats working in the scene's own Git repository (the same folder, a sub-folder, or a folder that holds the scene's sub-folder inside the same repository); a chat in a folder that merely contains the project, such as `Desktop\Desarrollo` around `Desktop\Desarrollo\codexr-demo-lab`, never hears it. The scene talks to the chat that opened it with `/code-xr` (recorded in `~/.codexr/agent-voice/owners/`), or to the only chat there is. With several chats and no opener it picks none: the chip says *Elige un chat (N)* and there is no microphone until the person clicks it. Once chosen, the scene never moves to another chat on its own: while the chosen chat is away only the opener stands in, and typing `/code-xr` in another chat moves the scene to that one. Chats are listed in the order they first appeared, so a heartbeat never reorders them. A sentence for no chat in particular goes only to the opener or the single chat, never to a guess.

## Using it

| Where | Talk | Type |
|---|---|---|
| Desktop browser | Hold **V** and speak, release to send. Or click the microphone (bottom left): it listens for one utterance; click again to stop early. | Press **/**, type, **Enter**. **Esc** closes. |
| Headset (Quest browser, any WebXR session) | Hold **Y** (left controller) or **B** (right controller). The caption and the answer appear on a small panel under your view. | n/a |

### One engine in every browser (#1175, 22 Dec 2026)

Every browser, the Code-XR IDE and every operating system take the same path: the scene records the audio and **Code-XR transcribes it on this computer** with one model, NVIDIA Parakeet TDT 0.6B v3, which covers Spanish and English. The words appear on screen while you speak, so you see what will reach the chat before you release the key. The browser's own speech service (Web Speech) is no longer used anywhere: it sent audio to Google or Microsoft, did not exist in Firefox, and in Brave, Opera, the Code-XR IDE's WebView2 and Chromium builds without Google's key it existed but never answered. There is nothing to choose: no engine setting, no model choice.

Why (Adrián, 22 Dec 2026: "no quiero distintos modelos, quiero uno, el mejor ... que funcione bien en todo tipo de navegador ... que la persona vea la transcripción a tiempo real"): with the two Whisper models of #1173, Brave had stored the accurate one, which gave no live text and took 22-24 s per sentence on his computer (read from his logs: no socket was closed), while Firefox had stored the fast one. The choice was kept per browser, so the same computer behaved differently in each. Now there is one model and one protocol.

| Where | What can fail, and what the scene says |
|---|---|
| Every browser | The microphone prompt (`not-allowed`), no audio blocks (`local-no-audio`: autoplay or a suspended context), pure silence (`local-silent`), the engine missing from the install (`local-unavailable`), the model not downloaded (the card), and the room socket dropping (`local-disconnected`). |
| Brave | The same as every browser. Its Shields and autoplay setting can keep the audio context silent: the two errors above name the setting to change (`local-silent-brave`, `local-no-audio-brave`). |
| Code-XR IDE (WebView2, WebKitGTK, WKWebView) | The IDE grants the microphone to the scene's own loopback page only. |
| Quest browser, LAN or tunnel guests | Voice is local-only: a guest is refused (`refused`), and over plain http the browser offers no microphone at all. |

Measured on a 4-core cloud machine through the real worker and engine with a 5 s Spanish recording streamed in quarter seconds: the live text follows the speech about 1-2 s behind, the final text arrives 2.3-3 s after the release, and the words were exact ("No preguntes qué puede hacer tu país por ti, pregunta qué puedes hacer por tu país.", "He simplificado el parcer y ya pasan todas las pruebas."). A desktop processor is several times faster.

Next to the microphone: a chip with the chat's name (when several chats are open, a click moves to the next one; the choice is only ever the person's), the **read aloud** toggle and the **EN/ES** chip, which sets the recognition language (`localStorage` `codexr:voice:lang`; the first default follows `navigator.language`).

The answer appears in a panel above the microphone and is read aloud. While the chat works, what it writes between its steps ("First I read the tests.") is shown and read too, marked as working, so you hear what it is doing before the final answer:

- Only the prose is read and shown: code blocks, diffs, tables, terminal output, commands, file trees and links are left out (`speakableText` in `agentSpeech.js`); the whole answer, code included, stays in the chat. An answer that is only code says so.
- **Code-XR's own voice reads it, the same in every browser, the IDE and the headset** (#1164, Adrián 22 Dec 2026: no operating-system or browser voices). It is Supertonic 2 (`onnx-community/Supertonic-TTS-2-ONNX`, pinned to one commit, about 264 MB, licence OpenRAIL-M, English and Spanish), run on this computer by its own engine bundle (`dist/speech/voiceEngine.js`, transformers.js + ONNX Runtime Web, no native code). The scene sends one sentence at a time (`voice-tts`, local peers only) and plays the 22.05 kHz PCM that comes back (`voice-tts-audio`) with the Web Audio API; `speechSynthesis` is never used. Text never leaves the computer.
- It reads in the language the answer is written in (`answerLanguage`: its common words, the scene language when unclear), sentence by sentence, in order.
- **The voice is offered before the microphone, not after the answer.** The first press of the microphone with read aloud on and the voice not downloaded shows a card (*Descargar la voz de Code-XR*: size, source, licence); the microphone opens after the answer either way. Declining is remembered for the browser session (`sessionStorage` `codexr:voice:tts-declined`); the speaker chip offers it again. Nothing is downloaded without that click.
- Silence is always explained: no voice downloaded, the connection to Code-XR missing or a failed synthesis gives a notice saying why. `getState().speech` keeps the last outcome (`{ spoken, reason, lang }`).
- **One message at a time, none lost (#1178).** Messages that arrive while one is being read wait in a queue (`readQueue` in `registration.js`) and the next starts only when the current one has been heard to the end (`speak(..., { onDone })` in `agentSpeech.js`, called when the playhead is reached), in the order they arrived, the answer last. The panel shows **+N** with the messages still waiting (also in the headset caption) and a **Siguiente (N)** button: it, or the **N** key, stops the current message and reads the next. Holding the microphone again or **Esc** stops reading and drops the waiting messages. With read aloud off they are only shown, the newest replacing the previous. `getState()` gives `reading` and `pendingReplies`; the public API has `skipReading()`.
- **The chat is followed after its answer (#1189).** Claude may go on by itself: background sub-agents report in later turns nobody typed (their prompt is `isMeta`). The plugin sends those turns to the scene under the spoken sentence (`following` in `plugin/hooks/voice.js`), until the person types in the terminal or 15 minutes pass in silence; the scene keeps polling that chat for the same 15 minutes after its last message (`following` in `agentLink.js`, each message once by its time). Reading never stalls: the end of a message is taken from the audio clock or, if that stops (a suspended context), from the wall clock plus 1.5 s; a message whose synthesis fails is skipped and the next one read.
- The read aloud toggle is remembered (`localStorage` `codexr:voice:read-aloud`, on by default). **Esc** stops reading and closes the panel.

A chat that is answering is never interrupted: Claude Code takes the sentence when it is idle, as if typed; an IDE chat keeps it until its turn ends.

## How it works

| Piece | Role |
|---|---|
| Mailbox (shared core) | `core/voice/agentVoiceMailbox.ts`, files under `~/.codexr/agent-voice/` (or `$CODEXR_HOME/agent-voice`): `listeners/<id>.json` (a chat that can take sentences, with its folder; fresh for 45 s, refreshed every 15 s), `inbox/<id>/*.json` (sentences, dropped after 2 minutes), `replies/<id>.json` (the last 30 messages of that chat, each at most 6000 characters, `final: false` for what it wrote while working, #1164). Writes are atomic. |
| Server (shared core) | `core/server/analysis/agentVoiceBridge.ts`, room messages answered to the asking peer only, and only to a peer on this computer (never a guest through a tunnel or the LAN): `agent-voice-status` { requestId, agentId?, since? } → `agent-voice-status-result` { ok, agents, replies?, reply? } (`replies`: every message after `since`, working ones `final: false`; `reply`: the last final one); `agent-voice-send` { requestId, text, lang, agentId } → `agent-voice-sent` { ok, agent, utteranceId, at } or { ok: false, reason: no-agent \| empty \| not-local \| no-folder }. Both hosts (VS Code and the IDE) serve it as it is. |
| Claude Code | The Agent Kit plugin's hooks module `apps/agent-kit/plugin/hooks/voice.js` (imported by `launcher.js`: one module per plugin) keeps a 20 s long-poll on the app-only MCP tool `voice_listen` (`apps/agent-kit/src/mcp/agentVoice.ts`, served with `codexr mcp --launcher`, hidden from the model), submits the sentence with `$.prompt.submit({ asUser: true })`, recognises its turn at `turn.start` by its text and sends that turn's answer with `voice_reply`; `voice_leave` on session end. Nothing is added to the prompt and no agent data tool is switched on (#1120). |
| Code-XR IDE | `apps/ide/src/main/agentSessions/agentVoiceChats.ts`: every open chat (`AgentSessionService.voiceChats()`) is announced, its sentences go through `prompt()` like a typed message, and `lastAnswer()` (the agent's prose after the last user message) is written back. |
| Scene | The runtime below: polls `agent-voice-status` every 4 s (1.5 s while waiting for an answer, up to 10 minutes). |

## Local speech-to-text (#687, rebuilt in #1175)

| | |
|---|---|
| Scene | `localSpeech.js`: push-to-talk records with `getUserMedia` (mono, echo cancellation and noise suppression on) through a ScriptProcessor, at most 120 s. Every quarter second the new audio is downsampled to 16 kHz as it arrives (`createResampler`: the Hann-windowed sinc low-pass at 7.2 kHz of #692, fed piece by piece with no edge between pieces, so the pieces joined are exactly the whole clip) and sent to the host as 16-bit PCM. The caption shows the text the host sends back; after the release it says *Finishing* / *Terminando* with the words heard so far, and the final text goes to the AI chat. |
| Protocol | Room messages, answered to the asking peer only. `voice-speech` { requestId, action: status \| download } → `voice-speech-status` { state: absent \| downloading \| ready \| failed \| unavailable, received, total, model }. `voice-stream` { requestId, lang, seq, pcm (base64, at most 3 s), end? }: piece 0 opens the press, pieces come in order, the release sends the rest with `end: true` (or an empty piece). The host answers `voice-stream-text` { requestId, final: false, text } each time the text so far changes, and once, after the end, { requestId, final: true, ok, text } or { final: true, ok: false, reason: empty \| too-long \| model-missing \| unavailable \| refused \| failed, detail? }. A page that defines `window.CodeXRVoiceSpeechHost` { status(), download(onStatus), stream(piece, answer) } (the harness) is used instead of the room. Contract: `core/voice/speechProtocol.ts`. |
| Voice (#1164) | `voice-tts` { requestId, action: status \| download \| speak, text?, lang? } → `voice-tts-status` { state, received, total, model } for status and download, `voice-tts-audio` { ok, index, total, sampleRate: 22050, pcm (16-bit, base64, 2.5 s a piece) } or { ok: false, reason: model-missing \| unavailable \| failed } for speak. Host: `core/voice/localVoice.ts` (model under `<globalStorage>/speech-models`), contract `core/voice/voiceOutputProtocol.ts`, handler `core/server/analysis/voiceOutputBridge.ts`. A page that defines `window.CodeXRVoiceOutputHost` (the harness) is used instead of the room. |
| Host (shared) | `core/server/analysis/voiceSpeechBridge.ts` (local peers only; one press per peer, a new piece 0 drops the press before it; order and the two-minute limit checked) feeds each press to a `LiveTranscript` (`core/voice/liveTranscript.ts`): after each piece the open segment is transcribed again and the text so far sent back, one run at a time (pieces that land meanwhile are covered by the next run). A press longer than 10 s is cut at its pauses (the quietest 0.3 s after its first 4 s, `quietestCut`), the part before the cut is kept and only the rest is transcribed from then on, so a run never costs more than 10 s of audio however long the press. Every run goes through `prepareSpeechAudio` (#692: the silence before and after the speech cut with 0.25 s / 0.35 s margins, the DC offset removed, the peak brought to 0.9 at most 12x; no speech is never sent to the model) and `cleanTranscript` (one line, bracketed tags, fillers alone such as "hmm", and repeated words). `core/voice/localSpeech.ts` keeps the model (download, check, engine). Both hosts use them as they are: the paths come from `CodeXRHost.paths` (`<installRoot>/dist/speech` for the engine, `<globalStorage>/speech-models` for the model). The host logs how long each final text took after the release (a warning past 5 s). |
| Engine | `core/voice/recognizerEngine.ts`, its own webpack bundle `dist/speech/recognizerEngine.js`, loads sherpa-onnx's **WebAssembly** build for Node (npm `sherpa-onnx` 2.0.4, Apache-2.0; `dist/speech/sherpa-onnx/`: `sherpa-onnx-wasm-nodejs.js`, `.wasm`, `sherpa-onnx-asr.js`), so no native module and no compiler, the same files on Windows, macOS and Linux. An offline NeMo transducer recognizer, greedy search, one thread, in a `worker_threads` worker (`core/voice/engineWorker.ts`) so the host's thread only passes audio. Loaded and warmed on a second of silence when a chat appears (the scene asks for the status) and after a download. A native build (sherpa-onnx-node) measured about 3.7x faster but needs per-platform binaries; not used. |
| Model | `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` (NVIDIA Parakeet TDT 0.6B v3, 8-bit, licence CC-BY-4.0), pinned to commit `47ae16ffe8296c615b38407145d645adf5f9e8c0`: `tokens.txt`, `decoder.int8.onnx`, `joiner.int8.onnx`, `encoder.int8.onnx`, about 672 MB. Every file's size and SHA-256 are in `SPEECH_MODEL` (`speechProtocol.ts`) and checked while it downloads: an altered file is never put in place. Downloaded into `<model>.partial` and moved into place with a `.complete.json` marker; the Whisper models of earlier builds (`whisper-base`, `whisper-small`, `whisper-large-v3-turbo`) are then deleted. Chosen on 22 Dec 2026 by measurement on real Spanish and English recordings: exact in both, 0.3-0.5 s per re-decode natively. Rejected: Whisper small (wrong Spanish words), Whisper large-v3-turbo (no live text, 20+ s), Nemotron streaming (wrong Spanish words), Moonshine base es (wrong and slower). |
| Code-XR IDE | The scene view's session grants the microphone, and only the microphone (never the camera), to a page on the scene's own loopback server (`apps/ide/src/main/analysis/sceneMicrophonePolicy.ts`, applied in `sceneView.ts` through the core's permission bridge, `src-tauri/src/permissions.rs`). macOS: `src-tauri/Info.plist` carries `NSMicrophoneUsageDescription`, which Tauri merges into the app bundle; the system asks once. Linux: the scene views already have WebKitGTK's media stream setting on. The installers ship `dist/speech` beside `dist/code_analysis` (`scripts/tauriBundle.mjs`), and the installed smoke check looks for `dist/speech/recognizerEngine.js` and `dist/speech/voiceEngine.js`. |
| Size | `dist/speech/sherpa-onnx/` is about 17 MB unpacked (the .wasm is 16.5 MB). Code-XR's voice keeps its own bundle, `dist/speech/voiceEngine.js` (Transformers.js + ONNX Runtime Web). |

Consent and privacy: the model is downloaded only after a card in the HUD that names it, its size, its source and its licence (**Download** / **Not now**); "Not now" is remembered for the page, and the next press opens the typed box instead. After the download recognition works offline. The audio is kept in memory only, goes to the analysis server on this computer and nowhere else, and is never written to disk; a guest through a tunnel or the LAN is refused. No telemetry. To remove the model delete `speech-models/` in the host's storage (VS Code: the extension's global storage folder; IDE: its user-data folder).

Errors are named in the caption and toast: no engine in this build, not connected to the editor, microphone denied or missing, too long (over two minutes), nothing heard, no final text within 30 s of the release, download failed (with the reason).

## Dictation into the chat and the editor (#951)

The same local model also takes dictation, outside the scene, with the same live text:

- **Code-XR IDE**: a microphone button in every chat's message box, and the `chat.dictate` key (**Ctrl+Shift+Space**, **Cmd+Shift+Space** on macOS; rebindable in Keyboard Shortcuts, listed in the command palette as *Chat: Start or Stop Dictation*). Press to start, press again to stop and insert; **Esc** discards. While you speak, the words heard so far show under the message box (#1175); when it stops, the cleaned text goes in at the caret, or over the selection. The language is the *Chat: Dictation language* setting (`chat.dictationLanguage`: `auto` follows the IDE's display language, or `en` / `es`).
- **VS Code**: *Code-XR: Dictate Prompt* opens a small panel that records with the same model and inserts the text at the cursor of the editor that was active (or copies it when there was none). Where VS Code does not give a webview the microphone, the panel says so and offers *Transcribe a WAV file*, which plays a recording through the same pipeline.

Nothing is copied from the scene: the client session (`core/voice/dictationSession.ts`: status, consent, partials, final text, discard), the capture (`core/voice/dictationCapture.ts`: getUserMedia, ScriptProcessor, `createResampler`, quarter-second pieces streamed as `voice-stream`) and the text rules (`core/voice/dictationText.ts`: insertion at the caret, language) are shared by both hosts, and the host side (`core/server/analysis/dictationHost.ts`) hands every message to the scene's own handlers in `voiceSpeechBridge.ts`, so the model, its consent, its storage (`speech-models/`), `prepareSpeechAudio` and `cleanTranscript` are the scene's. When the model is missing, the message box shows the same consent as the scene's card (size and source) and nothing is downloaded until you accept.

The microphone: the IDE grants it to the workbench page only for audio, only from the app's own origin and only within ten seconds of a press of the dictation button or key (`apps/ide/src/main/dictation/dictationMicrophonePolicy.ts`); the operating system then asks once (Windows privacy settings, macOS's prompt with the app's microphone description). By engine:

| Engine | Status |
|---|---|
| WebView2 (Windows) | `getUserMedia` is there; the permission request goes through the policy above. |
| WKWebView (macOS) | Asks the app's delegate for the microphone; the app's `NSMicrophoneUsageDescription` is shown by macOS. |
| WebKitGTK (Linux) | `getUserMedia` exists only with the media stream setting, which the app's windows now turn on (`enable_media_stream` in `src-tauri/src/permissions.rs`); it needs a GStreamer build with PulseAudio/PipeWire capture. An IDE built before #951 shows "This window cannot record audio on this system". |
| VS Code webview | Usually refuses media permissions: use *Transcribe a WAV file*, or dictate in the IDE. |

The acceptance scenario `acceptance/scenarios/ide/morningDictation.scenario.mjs` drives the real window with a recorded WAV played into the page's capture code by a scripted microphone and a fake engine (the model cannot be downloaded in CI); the real model and a real microphone are a manual test.

## Privacy and consent

Code-XR records only while you hold the key (or until you click the microphone again) and sends the audio to the analysis server on this computer, nowhere else; only the final text goes to the chat. The only network use is the one-time model download, after its card. The typed box never needs anything.

## Where it lives

`apps/vscode-extension/templates/components/codexr/voice/codexrVoiceRuntime/` (multi-part runtime, assembled into `codexrVoiceRuntime.js`):

| Part | Role |
|---|---|
| `recognition.js` | Opens the IIFE. The worded errors in English and Spanish (`describeRecognitionError`) |
| `localSpeech.js` | #687, #1175: the listener: microphone capture, streaming 16 kHz resampling, quarter-second pieces to the host, the live and final text, model status |
| `hud.js` | Microphone button with listening ring (static under `prefers-reduced-motion`), chat chip, read aloud chip, EN/ES chip, live caption, toast, consent cards, typed box, answer panel, in-headset caption panel |
| `agentLink.js` | The chats detected and the answer polling over the collaboration room (or `window.CodeXRAgentVoiceHost`, used by the harness) |
| `agentSpeech.js` | `speakableText(markdown)` and the local-voices-only speaker |
| `registration.js` | Keys (V, /, Esc, N), the reading queue (#1178), controller buttons, the model and voice cards, sending, public API `window.CodeXRVoiceRuntime`; closes the IIFE |

It is injected into every XR analysis scene (file, directory and project analyses share `templates/xr/file/xr-visualization.html`): `src/core/analysis/scene-assets/voiceComponentAsset.ts`, the copy step and required list of `fileXRParser.ts`, the asset list of `directoryXRParser.ts`, and the script tag after the drill-down runtime. The DOM visualization scene does not load it. It owns no scene state and runs no scene action.

### API

`window.CodeXRVoiceRuntime`: `send(text)` (as typed), `handleTranscript(alternatives)` (as spoken), `refreshAgents()`, `selectAgent(id)`, `setReadAloud(on)`, `startListening()`, `stopListening()`, `openCommandBox()` (false without a chat), `setLang('en'|'es')`, `getPresence()` (for an avatar of the chat, every frame, one reused object: `{ agent, phase: listening | speaking | thinking | idle, level }`; speaking only while Code-XR's voice really sounds, level = its RMS from an AnalyserNode), `getState()` (capture, the last press: seconds, rate, blocks, peak, contextState, brave, live { sent, heard }, finalMs, result, socketCloses; available, agent, agents, supported, listening, transcribing, sending, waitingForReply, replyShown, readAloud, lang, last, history). Every sentence sent dispatches a `codexr-voice-message` DOM event with `{ text, typed, agent, result }`.

## Tests

- `apps/vscode-extension/test/analysis/agentVoice.test.cjs`: the mailbox (fresh and stale listeners, folder matching, TTL, replies) and the room handlers (local peers only).
- `apps/vscode-extension/test/analysis/voiceRuntime.test.cjs`: the runtime in a bare `vm`: nothing offered without a chat, the sentence sent as said, answers shown and spoken without code, read aloud off, chat switching, the listener.
- `apps/vscode-extension/test/analysis/localSpeech.test.cjs` (#687, #1175: the streaming resampler equal to the whole clip, the pinned model with its SHA-256, the verified download removing Whisper, the live transcript and its cuts, the room handlers, the scene's listener with a fake microphone), `localVoice.test.cjs` (#1164: the voice's protocol, pinned download, one synthesis at a time, local peers only) and `audioPolicy.test.cjs` (the speaker plays only Web Audio buffers, never `speechSynthesis`).
- `apps/agent-kit/test/voice.test.cjs`: the three MCP tools and the hooks module over a stand-in `$`.
- `apps/ide/test/agentVoiceChats.test.ts`: the IDE chats as listeners (in the list's order, no guess with several, busy chats wait, refusals reported).
- `apps/vscode-extension/test/runners/run-voice-harness.cjs` (Playwright Chromium, a fake chat host and a fake Code-XR voice host): a fake microphone streaming through the runtime's own capture to a fake speech host: no chat, no microphone; the live text while the key is held and the sentence reaching the chat as said; the answer shown and read without code, table or link in a local voice; Esc; read aloud off; the typed box; two chats and Spanish; the model card (Parakeet, size, source, licence) before the microphone, its download, the pieces in order with the end, "Terminando" with the words heard, an empty press; Brave on the same path; the voice card before the microphone, declined then accepted from the speaker chip, and the chat's working messages read before its answer, one at a time with +N waiting and Next / N skipping in order (#1164, #1178). `--shots DIR` writes screenshots.
- Checked by hand on 22 Dec 2026 with a real Claude Code 2.1.355 and the plugin (against a local mock model): the sentence posted to the mailbox shows as the person's prompt and the answer comes back in `replies/`.

## Known limits

- Only chats on this computer: a headset on the LAN or a guest through a tunnel cannot talk to the chat (the scene's own server refuses it).
- Claude Code needs the Code-XR plugin and its hooks modules; Codex, Gemini or a chat in another tool are not detected.
- Reading aloud needs Code-XR's voice downloaded once (about 264 MB); only English and Spanish. A headset is a guest of the computer's server, so it reads only when opened from this computer.
- Checked with the real model on 22 Dec 2026 (Linux, Node 24): load 1.2 s, a 3-second Spanish sentence synthesized in about 1-2 s.
- The wait for an answer survives a failed status check and the chat missing from the list for up to a minute (#1164); it ends after 10 minutes.
- In a headset the model card is not shown (a notice asks to download it from the desktop).
- The spoken scene commands ("show dependency graph", "fly to", "reset view", "play") are gone; the panel, the keys and the controllers do those.
