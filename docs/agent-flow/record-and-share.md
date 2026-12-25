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

While Agent Flow is showing on a desktop screen, one **Share** place sits at
the top right of the page, in the style of the Director's bar:

| Part | What it does |
|---|---|
| `Record video` (green, the one primary action) | Starts recording the scene. It turns into a red `Stop` next to a `REC m:ss` counter; after `Stop` it reads `Saving...` until the file is handed over |
| `Share` (opens a small menu) | The rest, folded away: |
| &nbsp;&nbsp;Video: `Start from the first step` (on) | The recording rewinds and plays the whole session |
| &nbsp;&nbsp;Video: `Film with the Director camera` (on) | The Director films it ([director.md](director.md)); your camera comes back when the video ends |
| &nbsp;&nbsp;Replay file: `Export replay` | Saves the open session as a replay file |
| &nbsp;&nbsp;Replay file: `Hide prompts and paths` (on) | Export without your prompts and absolute paths (below) |
| &nbsp;&nbsp;Replay file: `Open replay...` | Opens a replay file on this screen (only on the computer that runs Code-XR) |
| &nbsp;&nbsp;Process metrics: `Export metrics (.zip)` | The same export as the controller panel's button ([process-metrics.md](process-metrics.md)), offered where it can work |
| Status line | What happened, in words: `Recording...`, `Saving the video...`, `Video saved to your downloads (0:42, 12.3 MB): <file>`, or what failed (red, it stays until you dismiss it with `x` or do something else). A success fades after 12 s |
| Replay chip | While a replay file is open here: its name and `Close replay` |

Menu items that cannot work are not offered (no recorder in this browser,
no session to export, a guest's page, an offline export). The keyboard
works throughout: `Tab` reaches every control, `Enter`/`Space` opens the
menu and puts the focus on its first option, `Escape` closes it and gives
the focus back to `Share`; a click outside closes it too. The status line is
an ARIA live region, so a screen reader hears "saved" or the error once,
never the running counter.

The Share place is page DOM outside the scene, so it never appears in the
video. It never covers the Director's bar: when the two would meet (a narrow
window) it moves under the bar, otherwise the status line wraps to the room
beside it. It is hidden inside an immersive (VR/AR) session, and an ongoing
recording is stopped and saved when you enter one. In the headset the
controls in the scene are unchanged (the controller panel keeps its own
`Export metrics`).

## Recording a video

`Record video` captures the scene's canvas (`canvas.captureStream(30)` +
`MediaRecorder`) in WebM with VP9, or VP8, or plain WebM, whichever the
browser offers first (an MP4-only engine saves `.mp4`). With the default
options it:

1. moves the playhead before the first step and turns the Director on;
2. starts recording, waits 1.2 s for the opening wide shot, then plays;
3. stops by itself 1.5 s after the last step (the last animation ends), or
   when you press `Stop`;
4. writes the video's duration into the file (below), saves it, and turns
   the Director off again if the recording turned it on.

It also stops (and saves what it has) when Agent Flow is closed, you enter
VR, or another session or a replay file takes the table: a video never runs
from one session into the next. Without `Start from the first step` it
records from where you are, and stops at the end once the replay has played;
on a **live** session it records the agent at work until you press `Stop`.
The pace is the one you chose (Real time, 0.5x to 4x). You can record again
as soon as `Saving...` is gone. Stopped before the first frame was drawn,
there is nothing to save and the status line says so.

The recording is the canvas only, at its own resolution: the browser window
size times the screen's pixel ratio. Make the window the size you want the
video to be (a 1920x1080 window gives a Full HD video on a 1x screen).
No sound is recorded. The frame rate is the scene's: up to 30 frames a
second, fewer while the computer cannot draw that many.

`MediaRecorder` writes a live WebM whose header has no duration, so players
showed none and some could not seek. Before saving, Code-XR adds the
`Duration` element to the file's Segment Info (`withWebmDuration` in
`webmDuration.js`; the other bytes are unchanged, and a file it does not
recognise is saved as recorded).

`Record video` is not shown where the browser has no `MediaRecorder` or the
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
- every absolute path in any text of the dataset (step titles, commands,
  sub-agents' labels, the test commands of a turn summary, warnings, the
  forecast, and any field a later Code-XR adds) becomes `<path>/name.ext`
  (a file name stays, it says what was read) or `<path>` (a folder name
  could be a user name). POSIX (`/home/...`, `/Users/...`, `~/...`), Windows
  (`C:\Users\...`, `C:/...`), UNC shares (`\\server\share\...`) and
  `file://` URLs are recognised, also right after `>`, `&`, `|`, `@`, `!`, a
  curly quote or a flag (`-I/home/...`), and when a folder name has spaces
  (`C:\Users\Ana Lopez\Desktop\app\main.ts` becomes `<path>/main.ts`).
  After those signs and flags only the known roots of a system count, so
  `@/components/Button` and `#!/usr/bin/env` stay. So do relative paths, URLs
  and one-segment paths such as `/tmp`.

One limit: a path whose **last** folder name has a space and nothing after
it (`cd /Users/Ana Lopez`) keeps that last word (`<path> Lopez`), because it
cannot be told from the next word of the sentence.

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
- `Close replay` (on the chip, or `Close` in the controller panel) leaves the
  replay and goes back to the shared session (without closing it for anyone
  else); picking a session in the list does the same.
- a file that is refused leaves the scene as it was (an open replay stays)
  and the status line names the file and the reason.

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
| The same in the runtime, the recorder state machine, the WebM duration, the Share place | `templates/components/codexr/agent-flow/agentFlowRuntime/`: `replayFile.js`, `replayRecorder.js`, `webmDuration.js`, `replayShare.js` and `replayShareMenu.js` |
| Export metrics' result on the Share status line | `templates/components/codexr/agent-flow/agentFlowRuntime/metricsExport.js` (`shareMetricsResult`) |
| App name and version in the session descriptor | `src/core/server/collaboration/collaborationSessionApi.ts` (`appIdentity`) |
| IDE save dialog | `apps/ide/src/shared/sceneBridge.ts`, `src/sceneBridge/index.ts`, `src/sidecar/tauriHost.ts`, `src/main/ipc.ts`, `src/main/analysis/sceneSaveFile.ts` |

The runtime cannot import the core (runtimes never import host code), so
`replayFile.js` mirrors `agentFlowReplay.ts`;
`test/analysis/agentFlowReplay.test.cjs` runs both on the same inputs and
requires the same answers, and covers the recorder against a mock
`MediaRecorder`, the WebM duration, the export payload, the IDE bridge path
and a replay opened locally. `apps/ide/test/sceneSaveFile.test.ts` covers the
IDE side. `node test/runners/run-agent-flow-harness.cjs --share` drives the
Share place in Chromium with a real `MediaRecorder`: a whole replay recorded
and saved with its duration, a second recording stopped early, one stopped in
the lead-in, one cut by a session change, replays exported with and without
privacy and reopened (same steps and turns), a bad file, a session picked
over a replay, Export metrics from the menu, the keyboard, and a narrow
window with the Director's bar.

## Known limits

- The saved WebM has its duration but no seek index (cues): players show its
  length and play it everywhere; a few seek slowly in a long one until it is
  re-muxed (`ffmpeg -i in.webm -c copy out.webm`).
- In the Code-XR IDE the scene hands the file to the IDE's save dialog and
  cannot hear back: the status line says `choose where to save <file>`, and
  a cancelled dialog saves nothing.
- In VS Code's own side panel (the scene in an iframe of a webview) a
  download depends on VS Code letting the webview download; open the scene
  in the browser to record or export there.
- Long recordings at high resolution are large (about 1 MB per second at
  8 Mbit/s). The IDE path refuses files over 256 MB: record a shorter part.
