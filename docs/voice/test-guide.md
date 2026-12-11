# Voice commands: manual test guide

Story #619. Design: [README.md](README.md). About 10 minutes with a real microphone.

## Setup

1. Open a project in VS Code (Code-XR's own repository works), run **Code-XR: Analysis > Analyze Project (XR)** and open the scene in **Chrome** (or Edge) on `localhost`.
2. Bottom left there is a round microphone button with an **EN** chip beside it.

## 1. Consent and first command

1. Hold **V**. A card asks *Use voice commands?* and explains that the browser's speech service does the transcription. Nothing listens yet.
2. Click **Enable voice**. Chrome may ask for microphone permission: allow it. The button turns blue with a pulsing ring and the caption says *Listening*.
3. Release V, then hold V again and say "show dependency graph". While you speak, the caption shows the words in italics; when you release, it shows *Heard "show dependency graph"* and a toast *Opening Dependency graph*. The table switches to the dependency graph exactly as if you had picked it in the Analyses menu.
4. Reload the page: holding V now listens at once (the consent is remembered).

## 2. Find things

1. In the dependency graph, say "focus on" plus the name of a file of the project (just the name, without extension: "focus on parser"). The toast names the full path, the node's card is pinned and a blue cone and ring mark it for eight seconds. If the file's folder is drawn as one card, that card is marked.
2. Say "find the src folder" (or any folder name).
3. Say a name that does not exist ("focus on banana"): the toast says nothing sounds like it.
4. Say "classic analysis", then "focus on <file>" again: the file's building or bar is marked and its Babia legend shows.
5. Say "hide labels": the marker and any legend disappear. Say "reset view": you are back at the starting point, looking straight ahead.

## 3. Playback

1. Say "project evolution", generate a movie in the panel, then say "play". The movie plays. Say "faster" (2x), "slower", "pause", "jump to start", "next", "go to the end": each matches the panel's own buttons, and the panel's speed row shows the new speed.
2. Say "agent flow", open a session in the panel, then "play", "más rápido", "pausa", "real time", "turn off real time", "show heat map", "hide trail": the playback and the panel's toggles follow.
3. In the classic analysis say "play": the toast explains that playback works in project evolution and agent flow.

## 4. Spanish

1. Click the **EN** chip: it becomes **ES** (the browser now expects Spanish).
2. Say "muestra el grafo de dependencias", "vuelve al análisis clásico", "enfoca <archivo>", "restablece la vista", "¿qué puedo decir?". Replies come in Spanish; the help card is in Spanish.

## 5. Typed commands and help

1. Press **/**: a command box opens at the bottom. Type "evolución del proyecto" and press Enter: same result as saying it. Typing in the box does not move you around (W/A/S/D go into the box). **Esc** closes it.
2. Say or type "help": the help card lists examples in five groups. **Esc**, the Close button or a click outside closes it.

## 6. Browser without voice

1. Firefox and the Code-XR IDE now use local speech-to-text (section 11). To see the no-voice path, open the scene in a browser without microphone access (for example a page over plain HTTP from another machine): the microphone is crossed out and its tooltip says voice is not available.
2. Press V: the caption explains why and the typed box opens. Type "show dependency graph": it works.

## 7. Headset (Quest Browser)

1. Open the scene on the Quest over the LAN/HTTPS URL and enter VR.
2. Hold **Y** (left) or **B** (right): a small panel under your view says voice uses the browser speech service; press again within ten seconds to enable. (Skip if you already enabled it in that browser.)
3. Hold Y, say "show dependency graph", release: the panel shows what was heard and the result, and the table switches.
4. Say "reset view": you return to the start without your height changing.

## Reduced motion

With the OS "reduce motion" setting on, the listening ring is a steady ring instead of a pulse.

## 8. Fly to (#635)

1. Desktop, dependency graph: say "fly to server". The camera flies in a smooth arc and stops in front of `server.ts`, looking at it, with the marker over it; the toast says *Flying to src/server.ts*.
2. Say "fly to analysis" and press **W** while the camera is still moving: it stops at once and you walk from there. Drag the view: it turns from where the flight left it, no jump.
3. Code forecast: say "focus on <a file of the top 10>": the camera flies to that building, which turns white with its card.
4. Project evolution with a movie: say "take me to <a file>": the camera flies to its building in the current frame.
5. In the headset (Quest Browser): "focus on server" only marks it; nothing moves your head. The toast says *Focused on ...*.
6. With reduced motion on (OS setting), the camera jumps there instead of flying.

## 9. Briefing tour (#646)

1. Code forecast, desktop: say "start the briefing". The camera flies to the whole city with the headline card; the toast says *Briefing tour: N stops*.
2. Say "next": the toast says *Stop 2 of N: ...* and the camera flies there. Say "pause", wait 10 s (it stays), then "play".
3. Spanish: "siguiente parada", "parada anterior", "termina el recorrido".
4. From the dependency graph say "empieza el informe": the scene switches to the Code forecast and the tour starts.
5. Say "stop" while nothing else plays: the tour pauses (it is not "stop tour"). Then "stop tour".

## 10. Free language (#682)

1. Classic analysis, ES chip, typed or spoken: "quiero ver qué ficheros son más complejos". The caption says *Entendido: abrir el análisis clásico* (or *Ya se muestra...*). No AI card appears: this is the local scorer.
2. "enséñame cómo han ido cambiando las dependencias": *Entendido: abrir la evolución del proyecto*. "enséñame qué ficheros van a cambiar más": the Code forecast.
3. With a movie generated: "abre la evolución del proyecto y dale al play": the caption shows both actions, the evolution opens and only then starts playing.
4. Dependency graph: "llévame al parser y pon el mapa de calor" (use a file name of your project): focus on it, then the toast says the heat map is an agent flow option. In agent flow, "quita la estela y activa el director": trail off, Director camera on (desktop).
5. English: "I want to see how dependencies evolved", "open the evolution and play it".
6. AI, first use: type something no rule covers ("lo de las cositas que se mueven solas"). A card asks *¿Pedir a la IA que lo interprete?* and says what would be sent (your sentence, the action list, the analysis, the file names on show; never contents). Click **Ahora no**: nothing is sent and it says there is no command. Repeat and click **Usar la IA**: the caption shows *Preguntando a la IA*, and within a few seconds the result runs with *Entendido: ...*.
   - VS Code: needs Claude Code installed and signed in (`claude` on PATH), or a chat model such as GitHub Copilot (VS Code asks for permission the first time). Without either: *No hay ninguna IA disponible en este editor...*.
   - Code-XR IDE: Claude Code from PATH or the one installed for the agent chat.
7. Reload the page: the AI is used without the card (consent remembered).
8. Say "desactiva la IA": the toast confirms it. An unknown sentence now says AI interpretation is off and nothing is sent. "activa la IA" shows the card again.
9. Make the AI slow (for example disconnect the network): after 15 s the toast says the AI did not answer in 15 seconds.
10. Open the scene from another device through the tunnel or the LAN and try step 6 there: the server refuses (*La interpretación con IA solo funciona en el ordenador que ejecuta Code-XR*).
11. "ayuda": the help card starts with *Dilo a tu manera* and examples of free sentences.

## 11. Local speech-to-text (#687)

The model is downloaded on first use (about 250 MB from huggingface.co); do step 2 on a network where that host is reachable.

1. **Code-XR IDE on Windows** (WebView2): open an analysis scene, ES chip. Hold V. The first time a card asks *¿Descargar el modelo de voz?* and names Whisper small, about 250 MB, huggingface.co/onnx-community/whisper-small. Nothing is downloaded and the microphone is not opened before you answer.
2. Click **Descargar**: the caption shows *Descargando el modelo de voz* with a percentage, then the toast says the model is ready.
3. Hold V and say "muestra el grafo de dependencias", release: *Transcribiendo...*, then *Oído "muestra el grafo de dependencias"* and the graph opens. The first transcription loads the engine and takes a few seconds; later ones should take one or two.
   - Windows may ask for microphone access for the IDE once (Settings > Privacy > Microphone).
4. Try a free sentence ("enséñame cómo han ido cambiando las dependencias") and English with the EN chip ("show me the agent flow").
5. Disconnect the network and repeat step 3: it still works (offline).
6. Restart the IDE: no card; the model stays in the IDE's user-data folder under `speech-models/`.
7. Click **Ahora no** on a fresh profile: the typed box opens with *La voz necesita el modelo de voz*; reload to be asked again.
8. **VS Code + Chrome**: in DevTools run `CodeXRVoiceRuntime.setEngine('local')`, then hold V: the same card and flow, through the extension host (model in the extension's global storage). `setEngine('auto')` goes back to Chrome's recognizer.
9. **Firefox** (no recognizer): hold V, the local path is used directly.
10. **macOS IDE**: the system asks for microphone permission the first time (the text comes from the app's Info.plist). **Linux IDE** (WebKitGTK): the same flow.
11. Hold V for more than 30 seconds: recording stops at 30 s and is transcribed.
12. Deny the microphone (system or webview prompt): the toast says the microphone permission was denied.

