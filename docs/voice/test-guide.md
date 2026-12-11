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

1. Open the same scene in **Firefox** (or the Code-XR IDE's built-in scene, WebKitGTK): the microphone is crossed out and its tooltip says voice is not available.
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
