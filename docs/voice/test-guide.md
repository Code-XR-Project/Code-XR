# Talk to your AI chat: manual test guide

Stories #1159 and #1175. Design: [README.md](README.md). About 15 minutes with a real microphone.

## Setup

1. Update the Agent Kit (`/code-xr` installs the plugin) and open Claude Code in a project folder, in a terminal or in VS Code.
2. Open the Code-XR scene of the same folder (`/code-xr`, or **Code-XR: Analysis > Analyze Project (XR)** in VS Code) in any browser (Chrome, Edge, Firefox, Brave) on `localhost`: since #1175 they all take the same path.

## 1. No chat, no microphone

1. Close Claude Code (and any Code-XR IDE chat on that folder). After about a minute the bottom-left microphone and the buttons under the shared screen disappear; V and `/` do nothing.
2. Open Claude Code again in the folder: within a few seconds the microphone comes back, and a button under the shared screen says *Claude Code · <folder>*.

## 2. Talk to Claude Code

1. Hold **V**. The first time a card asks to download the speech model (Parakeet TDT 0.6B v3, about 672 MB, huggingface.co, CC-BY-4.0); click **Descargar**: progress, then *El modelo de voz está listo*. The browser may ask for the microphone.
2. Hold V and say "why is the parser so complex?": the words appear above the microphone while you speak. Release: *Finishing* with the words, then the toast says *Sent to Claude Code · <folder>*.
3. In Claude Code your sentence shows as your own prompt, exactly as said (no note added), and Claude answers.
4. The first time, before the microphone opens, a card offers **Code-XR's voice** (Supertonic 2, about 264 MB, huggingface.co, OpenRAIL-M). Click **Descargar**: a caption shows the progress, then *Voz de Code-XR lista*. (Click **Ahora no** instead: the answer is only shown, with a notice; **Get voice** under the shared screen offers it again.)
4b. Ask something that takes a few steps ("read the tests and tell me if they pass"): while Claude works, what it writes between steps shows in the panel as *working* and is read aloud; then the final answer.
4c. Ask something that writes several messages quickly ("go through the three test files one by one and say what each checks"): each message is read to the end before the next, none is lost, and the panel shows **+1**, **+2**… with the ones waiting. Click **Siguiente (N)** or press **N**: the current one stops and the next is read. Hold V again: reading stops and the waiting ones are dropped (#1178).
4d. Ask for work that runs in the background ("launch four sub-agents in parallel, one per module, and tell me as each ends"): the first answer says they are working; as each sub-agent ends, what Claude says about it is read in the scene too, in order. Then type something in the terminal: its answer is not read in the scene (#1189).
4c. When Claude finishes, the answer appears in the scene above the microphone and is read aloud. Ask something that makes Claude show code or edit a file: the code, diffs, commands and links are not read or shown in the scene, only the sentences; *The whole answer is in the chat*.
5. Press **Esc**: the reading stops and the panel closes.
6. Click **Mute sound** under the shared screen: it says **Unmute sound**. The next answer is shown, not spoken. Reload: still muted.
7. While Claude is working on something you typed, say a sentence: it waits and enters after the current turn ends.

## 3. Typed box and Spanish

1. Press `/`, type "and the tests?", Enter: it goes to the chat the same way.
2. Click **EN** under the shared screen (now **ES**), hold V and say "¿por qué este fichero es tan grande?": the sentence arrives in Spanish and the answer is read with the same Code-XR voice, in Spanish.

## 4. Code-XR IDE

1. In the IDE, open a project and a chat (any agent), and open the scene.
2. The button under the shared screen names the chat (*<agent> · <chat title>*). With two chats open, a click on it switches between them; the last one used comes first.
3. Hold V (the first time the IDE asks to download the speech model, see 6) and say a sentence: it appears in the chosen chat as your message, the agent answers and the answer comes back to the scene, spoken.

## 5. Headset (Quest Browser)

1. Open the scene on the headset **from this computer's browser**: a headset on the LAN is a guest: its microphone talks to the room, never to the chat (expected).
2. With a local headset link and the model already downloaded from the desktop, hold **Y** or **B** and speak. The answer shows on the panel under your view.

## 6. Local speech-to-text in every browser (#687, #1175)

The model is downloaded on first use (about 672 MB from huggingface.co), once per computer: every browser and the IDE share it.

1. **Brave** (the browser that failed): **ES** under the shared screen, hold V. The first time a card asks *¿Descargar el modelo de voz?* (NVIDIA Parakeet TDT 0.6B v3, about 672 MB, huggingface.co/csukuangfj/..., licencia CC-BY-4.0). Nothing is downloaded and the microphone is not opened before you answer.
2. Click **Descargar**: progress, then the model is ready.
3. Hold V and say a sentence of a few seconds: the words appear while you speak, about a second behind. Release: *Terminando* with those words, then the final text goes to the chat (about a second on a desktop).
4. The same in **Firefox**, **Chrome** and the **Code-XR IDE** (Windows, WebView2): no download card (the model is already there), the same live words.
5. Disconnect the network: transcription still works.
6. Speak for about 30 seconds with pauses: the words keep coming while you speak and the final text arrives quickly after the release. Recording stops by itself at two minutes.

## Talking in the room, and "Code XR" (#367, #1227)

Design: [room-voice.md](room-voice.md). With `/code-xr share on` and another device (a headset or a phone on the same network), and later somebody from another network.

1. Open the scene here and on the other device: both arrive with the microphone crossed out. Click it on both: each hears the other, with a delay as in a call. The name over whoever speaks turns blue.
2. Mute one with the microphone or **M**: the other hears nothing more.
3. In the people panel of the other device, silence this person, then turn their volume down and up: it changes only there.
4. Here, with the microphone open, say "Code XR, qué ha cambiado hoy": the edge of the window lights up green, the words appear in the chat panel, and two seconds after the last word it reaches Claude. The other device sees the name in green, and no light of its own.
5. Say "Code XR", wait for the light, and then the prompt. Then again, and press **Esc**: nothing is sent.
6. Say "Code XR, borra todo" **on the other device**, with the loudspeakers of this computer turned up: nothing lights up here and nothing reaches Claude.
7. Talk normally for some minutes with the microphone open: nothing lights up by itself.
8. In a headset: a short press of **Y** or **B** mutes and unmutes; with "Code XR" (only in a scene of this computer) a thin green ring appears around you, under your eyes. Turn, look down and walk: it must not bother.
9. The same with somebody from another network through `/code-xr share internet on`.
10. **Two devices in one room** (#1248): the phone beside the computer, no headphones, the computer's microphone muted and its loudspeakers on. Talk on the phone for some seconds: at most a short echo, then the computer goes quiet and the phone says that both are in the same room. Mute and talk again: no echo. Somebody elsewhere goes on hearing both.
