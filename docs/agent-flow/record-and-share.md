# Agent Flow: record and share a replay

Story #1128 (epic #319).

A session on the table is easier to show than to describe: to a tutor, in a
thesis, to a colleague. Agent Flow can now save it two ways, both on this
computer only:

- **a video** of the scene (`agent-flow-<root>-<date>.webm`), filmed by the
  Director camera if you like;
- **a replay file** (`agent-flow-<root>-<date>.codexr-replay.json`) that any
  Code-XR scene can open and replay, without the transcript.

## Where it is

While Agent Flow is showing on a desktop screen, a small **Share** group sits
at the top right of the page:

| Control | What it does |
|---|---|
| `Record video` | Starts recording the scene. The button turns into a red `Stop` and a `REC m:ss` badge counts the time |
| `Export replay` | Saves the open session as a replay file |
| `Open replay` | Opens a replay file on this screen (only on the computer that runs Code-XR) |
| `From the start` (on) | The recording starts at the first step and plays the replay |
| `Director camera` (on) | The Director films the replay ([director.md](director.md)) |
| `Hide prompts and paths` (on) | Export without your prompts and absolute paths (below) |

The group is page DOM outside the scene, so it never appears in the video.
It is hidden inside an immersive (VR/AR) session, and an ongoing recording
is stopped and saved when you enter one. In the headset the controls in the
scene are unchanged.

## Recording a video

`Record video` captures the scene's canvas (`canvas.captureStream(30)` +
`MediaRecorder`) in WebM with VP9, or VP8, or plain WebM, whichever the
browser offers first (an MP4-only engine saves `.mp4`). With the default
options it:

1. moves the playhead before the first step and turns the Director on;
2. starts recording, waits 1.2 s for the opening wide shot, then plays;
3. stops by itself 1.5 s after the last step (the last animation ends), or
   when you press `Stop`.

It also stops when Agent Flow is closed or you enter VR. Without
`From the start` it records from where you are, and stops at the end once
the replay has played. The pace is the one you chose (Real time, 0.5x to 4x).

The recording is the canvas only, at its own resolution: the browser window
size times the screen's pixel ratio. Make the window the size you want the
video to be (a 1920x1080 window gives a Full HD video on a 1x screen).
No sound is recorded.

The button is not shown where the browser has no `MediaRecorder` or the
canvas no `captureStream`.

## Replay files

A replay file is one JSON document:

```json
{
  "kind": "codexr-agent-flow-replay",
  "schemaVersion": 1,
  "exportedAt": "2026-12-21T10:00:00.000Z",
  "app": { "name": "Code-XR", "version": "1.2.1" },
  "privacy": { "redacted": true },
  "dataset": { "...": "the Agent Flow dataset, as the server wrote it" }
}
```

`app` is read from the serving app's `package.json` (the extension's in VS
Code, the IDE's in the Code-XR IDE) through the collaboration session
descriptor (`appName`, `appVersion`); null when unknown.

### Privacy (on by default)

`Hide prompts and paths` removes what a shared file should not carry:

- every turn's `prompt` (your words to the agent) is emptied;
- the session's title (often the first prompt) becomes `<agent> session`,
  and its id (a transcript file name) a short hash;
- any absolute path in a step title, a command, a sub-agent's label, a
  warning or the forecast becomes `<path>/name.ext` (a file name stays,
  it says what was read) or `<path>` (a folder name could be a user name).
  Relative paths, URLs and one-segment paths such as `/tmp` stay.

File and folder paths in a dataset are relative to the analysed folder
already: the builder drops anything outside it (`agentFlowPaths.ts`). A
replay file that names a file by an absolute path is refused when opened.

What stays: the folder name, file paths, step titles (with paths redacted),
commands, tool and MCP names, metrics and the forecast. Turn privacy off only
for a file you keep for yourself.

### Opening one

`Open replay` takes a `.codexr-replay.json`, checks it, and draws it **on
this screen only**:

- checked before use: at most 50 MB, the `kind`, a supported
  `schemaVersion` for the file and for the dataset, the arrays the scene
  reads, file indexes in range, no absolute file paths, and caps on files,
  steps, turns and agents;
- never sent anywhere: the room and the server are not told, so other people
  in a shared session keep seeing the shared session. A refresh of the shared
  session does not replace the replay while it is open;
- only on the computer that runs Code-XR: the button is offered on a page
  served from this machine (`localhost`, `127.0.0.1`, `::1`) or in the IDE's
  scene view, never to a guest over the LAN or a tunnel;
- `Close` leaves the replay and goes back to the shared session (without
  closing it for anyone else); picking a session in the list does the same.

A replay is never live. Everything else (transport, Director, toggles,
recording a video of it) works as for a session.

## Saving the files

- **Browser** (VS Code's scene in Chrome, Edge, Firefox; the headset's
  browser): the browser's own download, into your downloads folder.
- **Code-XR IDE** scene view: its webview has no download manager, so the
  file goes through the scene bridge, `CodeXRHostBridge.saveFile({ name,
  data })` (base64, 256 MB at most), and the IDE asks where to save it in the
  OS's save dialog (`apps/ide/src/main/analysis/sceneSaveFile.ts`). The name
  must be a bare file name ending in `.webm`, `.mp4` or `.json`
  (`toSceneSaveFile` in `apps/ide/src/shared/sceneBridge.ts`, checked in the
  bridge and again in the main process).

Nothing is uploaded; there is no network call in any of this.

## Code

| Piece | File |
|---|---|
| Replay file: shape, privacy pass, checks, file names (canonical) | `apps/vscode-extension/src/core/agent-flow/agentFlowReplay.ts` |
| The same in the runtime, the recorder state machine, the Share group | `templates/components/codexr/agent-flow/agentFlowRuntime/replayShare.js` |
| App name and version in the session descriptor | `src/core/server/collaboration/collaborationSessionApi.ts` (`appIdentity`) |
| IDE save dialog | `apps/ide/src/shared/sceneBridge.ts`, `src/sceneBridge/index.ts`, `src/sidecar/tauriHost.ts`, `src/main/ipc.ts`, `src/main/analysis/sceneSaveFile.ts` |

The runtime cannot import the core (runtimes never import host code), so
`replayShare.js` mirrors `agentFlowReplay.ts`;
`test/analysis/agentFlowReplay.test.cjs` runs both on the same inputs and
requires the same answers, and covers the recorder against a mock
`MediaRecorder`, the export payload, the IDE bridge path and a replay opened
locally. `apps/ide/test/sceneSaveFile.test.ts` covers the IDE side.

## Known limits

- A WebM written by `MediaRecorder` carries no duration in its header: it
  plays everywhere, but some players cannot seek in it until it is
  re-muxed (`ffmpeg -i in.webm -c copy out.webm`).
- In VS Code's own side panel (the scene in an iframe of a webview) a
  download depends on VS Code letting the webview download; open the scene
  in the browser to record or export there.
- Long recordings at high resolution are large (about 1 MB per second at
  8 Mbit/s). The IDE path refuses files over 256 MB: record a shorter part.
