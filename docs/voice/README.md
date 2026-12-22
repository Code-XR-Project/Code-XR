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
| Browser without a working speech recognizer (Firefox, the Code-XR IDE's WebView2, WebKitGTK and WKWebView views) | The same keys, with **local speech-to-text** (Whisper, below): the scene records the audio and the editor transcribes it on this computer. | Same as desktop. |

Next to the microphone: a chip with the chat's name (when several chats are open, a click moves to the next one; the choice is only ever the person's), the **read aloud** toggle and the **EN/ES** chip, which sets the recognition language (`localStorage` `codexr:voice:lang`; the first default follows `navigator.language`).

The answer appears in a panel above the microphone and is read aloud. While the chat works, what it writes between its steps ("First I read the tests.") is shown and read too, marked as working, so you hear what it is doing before the final answer:

- Only the prose is read and shown: code blocks, diffs, tables, terminal output, commands, file trees and links are left out (`speakableText` in `agentSpeech.js`); the whole answer, code included, stays in the chat. An answer that is only code says so.
- **Code-XR's own voice reads it, the same in every browser, the IDE and the headset** (#1164, Adrián 22 Dec 2026: no operating-system or browser voices). It is Supertonic 2 (`onnx-community/Supertonic-TTS-2-ONNX`, pinned to one commit, about 264 MB, licence OpenRAIL-M, English and Spanish), run on this computer by the same engine bundle as Whisper (`dist/speech/whisperEngine.js`, transformers.js + ONNX Runtime Web, no native code). The scene sends one sentence at a time (`voice-tts`, local peers only) and plays the 22.05 kHz PCM that comes back (`voice-tts-audio`) with the Web Audio API; `speechSynthesis` is never used. Text never leaves the computer.
- It reads in the language the answer is written in (`answerLanguage`: its common words, the scene language when unclear), sentence by sentence, in order.
- **The voice is offered before the microphone, not after the answer.** The first press of the microphone with read aloud on and the voice not downloaded shows a card (*Descargar la voz de Code-XR*: size, source, licence); the microphone opens after the answer either way. Declining is remembered for the browser session (`sessionStorage` `codexr:voice:tts-declined`); the speaker chip offers it again. Nothing is downloaded without that click.
- Silence is always explained: no voice downloaded, the connection to Code-XR missing or a failed synthesis gives a notice saying why. `getState().speech` keeps the last outcome (`{ spoken, reason, lang }`).
- **Settings** (#1168; `voice.*` in the extension and the IDE, `/code-xr config` in Claude Code): the microphone on or off, the language, who transcribes, and what is read aloud (`voice.readAloud`: everything, only the final answer, or nothing). An open scene follows a change at once, and only what changed: the choices made in the scene stay.
- The read aloud toggle is remembered (`localStorage` `codexr:voice:read-aloud`) until that setting changes. **Esc** stops reading and closes the panel.

A chat that is answering is never interrupted: Claude Code takes the sentence when it is idle, as if typed; an IDE chat keeps it until its turn ends.

## How it works

| Piece | Role |
|---|---|
| Mailbox (shared core) | `core/voice/agentVoiceMailbox.ts`, files under `~/.codexr/agent-voice/` (or `$CODEXR_HOME/agent-voice`): `listeners/<id>.json` (a chat that can take sentences, with its folder; fresh for 45 s, refreshed every 15 s), `inbox/<id>/*.json` (sentences, dropped after 2 minutes), `replies/<id>.json` (the last 30 messages of that chat, each at most 6000 characters, `final: false` for what it wrote while working, #1164). Writes are atomic. |
| Server (shared core) | `core/server/analysis/agentVoiceBridge.ts`, room messages answered to the asking peer only, and only to a peer on this computer (never a guest through a tunnel or the LAN): `agent-voice-status` { requestId, agentId?, since? } → `agent-voice-status-result` { ok, agents, replies?, reply? } (`replies`: every message after `since`, working ones `final: false`; `reply`: the last final one); `agent-voice-send` { requestId, text, lang, agentId } → `agent-voice-sent` { ok, agent, utteranceId, at } or { ok: false, reason: no-agent \| empty \| not-local \| no-folder }. Both hosts (VS Code and the IDE) serve it as it is. |
| Claude Code | The Agent Kit plugin's hooks module `apps/agent-kit/plugin/hooks/voice.js` (imported by `launcher.js`: one module per plugin) keeps a 20 s long-poll on the app-only MCP tool `voice_listen` (`apps/agent-kit/src/mcp/agentVoice.ts`, served with `codexr mcp --launcher`, hidden from the model), submits the sentence with `$.prompt.submit({ asUser: true })`, recognises its turn at `turn.start` by its text and sends that turn's answer with `voice_reply`; `voice_leave` on session end. Nothing is added to the prompt and no agent data tool is switched on (#1120). |
| Code-XR IDE | `apps/ide/src/main/agentSessions/agentVoiceChats.ts`: every open chat (`AgentSessionService.voiceChats()`) is announced, its sentences go through `prompt()` like a typed message, and `lastAnswer()` (the agent's prose after the last user message) is written back. |
| Scene | The runtime below: polls `agent-voice-status` every 4 s (1.5 s while waiting for an answer, up to 10 minutes). |

## Local speech-to-text (#687)

Chrome sends speech to Google's service; the Code-XR IDE's WebView2 exposes `webkitSpeechRecognition` with no service behind it (every attempt ends in `network`, "El servicio de voz del navegador no responde"), and Firefox and WebKit have no recognizer. For those the scene uses its own path:

| | |
|---|---|
| When | Automatically where Web Speech is missing, inside the Code-XR IDE (`window.CodeXRHostBridge` present), in Brave (`navigator.brave`: it ships `webkitSpeechRecognition` but blocks the service behind it, so it never hears anything, #1164), after two real presses (2 s or longer) in a row that end with no text and no error (any other browser that only pretends to listen), or after a Web Speech `network` / `service-not-allowed` error; the switch is remembered for the browser session (`sessionStorage` `codexr:voice:browser-failed`); if V is still held the same press carries on locally. `CodeXRVoiceRuntime.setEngine('auto' \| 'browser' \| 'local')` chooses explicitly (`localStorage` `codexr:voice:engine`). |
| Scene | `localSpeech.js`: push-to-talk records with `getUserMedia` (mono, echo cancellation and noise suppression on) through a ScriptProcessor, at most 30 s, downsamples to 16 kHz (a Hann-windowed sinc low-pass at 7.2 kHz, #692; the first box filter folded the 8-24 kHz band over the speech) and encodes 16-bit little-endian PCM in memory, and sends it to the host in 3-second chunks. The caption says *Transcribing...* / *Transcribiendo...*; the returned text is sent to the AI chat exactly like a browser transcript. |
| Protocol | Room messages, answered to the asking peer only: `voice-speech` { requestId, action: status \| download } → `voice-speech-status` { state: absent \| downloading \| ready \| failed \| unavailable, received, total, model }; `voice-transcribe` { requestId, lang, index, total, pcm (base64) } → `voice-transcribe-result` { ok, text } or { ok: false, reason }. #697, live transcript: while the key is held the scene sends the audio recorded since the last piece about every 0.8 s as `voice-transcribe-partial` { requestId, lang, seq, pcm }; the host keeps one transcription of the audio so far in flight per peer (pieces that land meanwhile only mark it dirty) and answers `voice-transcribe-partial-result` { requestId, text } for each new text, and stops when the final `voice-transcribe` arrives. The caption shows the words so far; nothing is sent to the chat before release. Web Speech interim results get the same caption. A page that defines `window.CodeXRVoiceSpeechHost` (the harness) is used instead of the room. Contract: `core/voice/speechProtocol.ts`. |
| Voice (#1164) | `voice-tts` { requestId, action: status \| download \| speak, text?, lang? } → `voice-tts-status` { state, received, total, model } for status and download, `voice-tts-audio` { ok, index, total, sampleRate: 22050, pcm (16-bit, base64, 2.5 s a piece) } or { ok: false, reason: model-missing \| unavailable \| failed } for speak. Host: `core/voice/localVoice.ts` (model under `<globalStorage>/speech-models`), contract `core/voice/voiceOutputProtocol.ts`, handler `core/server/analysis/voiceOutputBridge.ts`. A page that defines `window.CodeXRVoiceOutputHost` (the harness) is used instead of the room. |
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

With the browser's recognizer Code-XR records nothing and sends nothing but the final text, to the chat (the local path above records only while you hold the key, for the host on this computer). Transcription is done by the browser's own Web Speech engine, and in Chrome that engine is an online service. Because the project's rule is no network use without explicit consent, the first press shows a card explaining this, with **Enable voice** / **Not now**; nothing listens until it is accepted (stored as `codexr:voice:consent = granted`). In a headset, where the DOM card cannot be seen, the first press shows the notice on the in-view panel and a second press within ten seconds is the consent. The typed box never needs consent.

## Where it lives

`apps/vscode-extension/templates/components/codexr/voice/codexrVoiceRuntime/` (multi-part runtime, assembled into `codexrVoiceRuntime.js`):

| Part | Role |
|---|---|
| `recognition.js` | Opens the IIFE. Web Speech wrapper (`SpeechRecognition` / `webkitSpeechRecognition`), one utterance per press, interim + up to three final alternatives |
| `localSpeech.js` | #687: the local listener with the same shape: microphone capture, 16 kHz PCM, chunks to the host, model status |
| `hud.js` | Microphone button with listening ring (static under `prefers-reduced-motion`), chat chip, read aloud chip, EN/ES chip, live caption, toast, consent cards, typed box, answer panel, in-headset caption panel |
| `agentLink.js` | The chats detected and the answer polling over the collaboration room (or `window.CodeXRAgentVoiceHost`, used by the harness) |
| `agentSpeech.js` | `speakableText(markdown)` and the local-voices-only speaker |
| `registration.js` | Keys (V, /, Esc), controller buttons, consent, sending, public API `window.CodeXRVoiceRuntime`; closes the IIFE |

It is injected into every XR analysis scene (file, directory and project analyses share `templates/xr/file/xr-visualization.html`): `src/core/analysis/scene-assets/voiceComponentAsset.ts`, the copy step and required list of `fileXRParser.ts`, the asset list of `directoryXRParser.ts`, and the script tag after the drill-down runtime. The DOM visualization scene does not load it. It owns no scene state and runs no scene action.

### API

`window.CodeXRVoiceRuntime`: `send(text)` (as typed), `handleTranscript(alternatives)` (as spoken), `refreshAgents()`, `selectAgent(id)`, `setReadAloud(on)`, `setEngine('auto'|'browser'|'local')` (#687), `startListening()`, `stopListening()`, `openCommandBox()` (false without a chat), `setLang('en'|'es')`, `getPresence()` (for an avatar of the chat, every frame, one reused object: `{ agent, phase: listening | speaking | thinking | idle, level }`; speaking only while Code-XR's voice really sounds, level = its RMS from an AnalyserNode), `getState()` (capture, the last local press: seconds, rate, blocks, peak, contextState, brave; available, agent, agents, supported, engine, listening, transcribing, sending, waitingForReply, replyShown, readAloud, lang, consented, last, history). Every sentence sent dispatches a `codexr-voice-message` DOM event with `{ text, typed, agent, result }`.

## Tests

- `apps/vscode-extension/test/analysis/agentVoice.test.cjs`: the mailbox (fresh and stale listeners, folder matching, TTL, replies) and the room handlers (local peers only).
- `apps/vscode-extension/test/analysis/voiceRuntime.test.cjs`: the runtime in a bare `vm`: nothing offered without a chat, the sentence sent as said, answers shown and spoken without code, read aloud off, chat switching, the listener.
- `apps/vscode-extension/test/analysis/localSpeech.test.cjs` (#687), `localVoice.test.cjs` (#1164: the voice's protocol, pinned download, one synthesis at a time, local peers only) and `audioPolicy.test.cjs` (the speaker plays only Web Audio buffers, never `speechSynthesis`).
- `apps/agent-kit/test/voice.test.cjs`: the three MCP tools and the hooks module over a stand-in `$`.
- `apps/ide/test/agentVoiceChats.test.ts`: the IDE chats as listeners (in the list's order, no guess with several, busy chats wait, refusals reported).
- `apps/vscode-extension/test/runners/run-voice-harness.cjs` (Playwright Chromium, a fake chat host and a fake Code-XR voice host): no chat, no microphone; consent; a spoken sentence reaching the chat as said; the answer shown and read without code, table or link in a local voice; Esc; read aloud off; the typed box; two chats and Spanish; the WebView2 case with local Whisper; Brave and a silent recognizer switching to it; the voice card before the microphone, declined then accepted from the speaker chip, and the chat's working messages read before its answer (#1164). `--shots DIR` writes screenshots.
- Checked by hand on 22 Dec 2026 with a real Claude Code 2.1.355 and the plugin (against a local mock model): the sentence posted to the mailbox shows as the person's prompt and the answer comes back in `replies/`.

## Known limits

- Only chats on this computer: a headset on the LAN or a guest through a tunnel cannot talk to the chat (the scene's own server refuses it).
- Claude Code needs the Code-XR plugin and its hooks modules; Codex, Gemini or a chat in another tool are not detected.
- Reading aloud needs Code-XR's voice downloaded once (about 264 MB); only English and Spanish. A headset is a guest of the computer's server, so it reads only when opened from this computer.
- Checked with the real model on 22 Dec 2026 (Linux, Node 24): load 1.2 s, a 3-second Spanish sentence synthesized in about 1-2 s.
- The wait for an answer survives a failed status check and the chat missing from the list for up to a minute (#1164); it ends after 10 minutes.
- In a headset the consent is a double press, and whether Quest Browser exposes a working `webkitSpeechRecognition` is not verified yet.
- The spoken scene commands ("show dependency graph", "fly to", "reset view", "play") are gone; the panel, the keys and the controllers do those.
