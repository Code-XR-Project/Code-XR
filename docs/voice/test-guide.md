# Talk to your AI chat: manual test guide

Story #1159. Design: [README.md](README.md). About 15 minutes with a real microphone.

## Setup

1. Update the Agent Kit (`/code-xr` installs the plugin) and open Claude Code in a project folder, in a terminal or in VS Code.
2. Open the Code-XR scene of the same folder (`/code-xr`, or **Code-XR: Analysis > Analyze Project (XR)** in VS Code) in **Chrome** (or Edge) on `localhost`.

## 1. No chat, no microphone

1. Close Claude Code (and any Code-XR IDE chat on that folder). After about a minute the bottom-left microphone, the chat chip and the EN/ES chip disappear; V and `/` do nothing.
2. Open Claude Code again in the folder: within a few seconds the microphone comes back with a chip saying *Claude Code · <folder>*.

## 2. Talk to Claude Code

1. Hold **V**. The first time a card asks to use the browser's speech service; click **Enable voice** (Chrome may ask for the microphone).
2. Hold V and say "why is the parser so complex?", release. The toast says *Sent to Claude Code · <folder>*.
3. In Claude Code your sentence shows as your own prompt, exactly as said (no note added), and Claude answers.
4. The first time, before the microphone opens, a card offers **Code-XR's voice** (Supertonic 2, about 264 MB, huggingface.co, OpenRAIL-M). Click **Descargar**: a caption shows the progress, then *Voz de Code-XR lista*. (Click **Ahora no** instead: the answer is only shown, with a notice; the speaker chip offers it again.)
4b. Ask something that takes a few steps ("read the tests and tell me if they pass"): while Claude works, what it writes between steps shows in the panel as *working* and is read aloud; then the final answer.
4c. When Claude finishes, the answer appears in the scene above the microphone and is read aloud. Ask something that makes Claude show code or edit a file: the code, diffs, commands and links are not read or shown in the scene, only the sentences; *The whole answer is in the chat*.
5. Press **Esc**: the reading stops and the panel closes.
6. Click the speaker chip: read aloud off. The next answer is shown, not spoken. Reload: still off.
7. While Claude is working on something you typed, say a sentence: it waits and enters after the current turn ends.

## 3. Typed box and Spanish

1. Press `/`, type "and the tests?", Enter: it goes to the chat the same way.
2. Click **EN** (now **ES**), hold V and say "¿por qué este fichero es tan grande?": the sentence arrives in Spanish and the answer is read with the same Code-XR voice, in Spanish.

## 4. Code-XR IDE

1. In the IDE, open a project and a chat (any agent), and open the scene.
2. The chip names the chat (*<agent> · <chat title>*). With two chats open, a click on the chip switches between them; the last one used comes first.
3. Hold V (the first time the IDE asks to download Whisper, see 6) and say a sentence: it appears in the chosen chat as your message, the agent answers and the answer comes back to the scene, spoken.

## 5. Headset (Quest Browser)

1. Open the scene on the headset **from this computer's browser**: a headset on the LAN is a guest and is never offered the microphone (expected).
2. With a local headset link, hold **Y** or **B**: the first press shows the notice, a second press within ten seconds enables voice. The answer shows on the panel under your view.

## 6. Local speech-to-text (#687)

The model is downloaded on first use (about 250 MB from huggingface.co).

1. **Code-XR IDE on Windows** (WebView2): ES chip, hold V. The first time a card asks *¿Descargar el modelo de voz?* (Whisper small, about 250 MB, huggingface.co/onnx-community/whisper-small). Nothing is downloaded and the microphone is not opened before you answer.
2. Click **Descargar**: progress, then the model is ready.
3. Hold V and say a sentence, release: *Transcribiendo...*, then it is sent to the chat. While you hold the key the words heard so far show.
4. Disconnect the network: transcription still works.
5. **Firefox** (no recognizer): hold V, the local path is used directly. The answer is read aloud with the same Code-XR voice as in Chrome (#1164).
5b. **Brave** (#1164): the recognizer is detected as not working, so the local path is used directly too (the model card on the first press).
6. Hold V for more than 30 seconds: recording stops at 30 s and is transcribed.
