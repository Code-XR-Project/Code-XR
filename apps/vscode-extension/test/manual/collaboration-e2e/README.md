# Multi-client collaboration harness

Real browsers joining one real XR analysis, the way two or more people do: the host on this machine, a guest on the LAN, and guests through a stand-in for the Cloudflare tunnel. Written for the collaboration audit (`docs/collaboration/audit/README.md`); run it again after any change to the room, the screen broadcast or the live channel.

It is manual on purpose: it needs Chromium, a Python venv and about five minutes, so it is not part of `npm test`. What it checks is also covered by unit tests (`test/servers/collaborationRoom*.test.cjs`, `screenBroadcastSignalingServer`, `webSocketEndpoints`, `webSocketOrigin`, `hostOnlyMessages`); this harness is the end-to-end proof.

## Run

From `apps/vscode-extension`:

```bash
npm run compile-tests
CHROMIUM_PATH=/path/to/chromium LAN_HOST=<this machine's LAN address> \
  bash test/manual/collaboration-e2e/run.sh [folder-to-analyse]
```

- `CHROMIUM_PATH`: only when the installed Playwright has no browser of its own.
- `LAN_HOST`: defaults to the first non-internal IPv4 address.
- `CODEXR_VENV`: a venv with `backend/requirements.txt` (default `backend/artifacts/analysis-test-venv`, the one `npm run test:analysis` creates).
- The folder defaults to `backend/manual_test`.

Logs go to `$TMPDIR` (`codexr-e2e-server.log`, `codexr-e2e-proxy.log`, `codexr-e2e-screen-share.log`).

## The pieces

| File | What it does |
|---|---|
| `launch-server.cjs` | Runs a directory XR analysis through the core with a stub host (no VS Code), on `https://localhost:3000`, with a control API on `127.0.0.1:3999`: `/invite`, `/code` (last pairing code), `/participants`, `/kick?id=`, `/touch` (edit a file to trigger a re-analysis), `/info`. |
| `tunnel-proxy.cjs` | Behaves like a Cloudflare quick tunnel: TLS for `test-abc.trycloudflare.com:4443`, reaches the origin from `127.0.0.1`, adds `cf-connecting-ip` / `x-forwarded-for`, optional one-way latency (`LATENCY_MS`, 80 by default) and closes WebSockets idle for `WS_IDLE_MS` (Cloudflare: 100 s). The certificate is made on first run in `$TMPDIR`. |
| `restart-proxy.sh` | Restarts the proxy, which drops every tunnel socket at once (a cut connection). |
| `lib.cjs` | Launches one Chromium per participant (a shared browser hits the per-host WebSocket limit and hides bugs), serves the A-Frame libraries from `test/vendor/scene-libraries`, and logs every socket and broadcast message. `tunnelGuest` goes through the real pairing page. |
| `probes.js` | Injected into every page: counts encoders, decoders and frames, and replaces `getDisplayMedia` with an animated canvas plus a tone. |
| `screen-share.cjs` | Host shares a screen; a tunnel guest, a LAN guest and a second tunnel guest join. Prints every screen's state and the frames each client sent or received. |
| `shared-interactions.cjs` | What one person does is seen by everyone (#1177), in every analysis. Run it alone: `node test/manual/collaboration-e2e/shared-interactions.cjs [--in extension\|claude\|codex\|gemini\|ide] [section...]`, sections `agent-flow city charts room drill-down graph evolution history file dom crowd`. It writes its own demo project and chat, and starts its own server and tunnel. It fails too when a guest receives the folder above the project or the words of a note. About eight minutes for all but `crowd`, which takes ten more. |
| `crowd.cjs` | The `crowd` section: everybody does random things at once, then every page must show the same. A failure prints what each person did and its seed: `CROWD_SEED=<n>` repeats the choices, `CROWD_ONLY=<words>` runs only the steps whose name has those words, `CROWD_LOG=1` prints every table. |
| `openers.cjs` | How each place opens the scene: the extension's core, the Claude plugin's launcher, the MCP builds of Codex and Gemini, and the real IDE window. |
| `room-load.cjs` | How many people a room holds (#1269): the server's processor time and the delay of a position with 5, 20 and 40 people, or as many as you say. Needs no browser: `node test/manual/collaboration-e2e/room-load.cjs [people...] [--seconds 6] [--stuck]`. |
| `reconnect-and-kick.cjs` | Host and a tunnel guest: a minute of silence through a tunnel that closes idle sockets at 40 s, a host reload, a tunnel drop, then the host removes the guest. |

| `headset.cjs` | A headset for any of these pages: IWER, Meta's WebXR emulator, with a real session, two views and the controllers of `DEVICES`, bare hands, or look and pinch. A-Frame learns the shape of the controllers from cdn.aframe.io; without that address, `CODEXR_CONTROLLER_MODELS` is a copy of `controllers/` of [aframevr/assets](https://github.com/aframevr/assets). |
| `vr.cjs` | The room with a headset on (#1583, #1584): `node test/manual/collaboration-e2e/vr.cjs [devices [device...] \| rooms [mode...]]`. Every kind of headset enters, points, presses, grips, walks, turns and leaves; then the laser goes over every button and legend it can reach in each analysis. Needs no voice models. About eight minutes. Ends with `EVERY HEADSET WORKS`. |
| `vr-room.cjs` | Everything a person does with the room, with a headset on (#1586, #1588): `node test/manual/collaboration-e2e/vr-room.cjs [section...]`, all of them without arguments (`SECTIONS` in the file; the later ones are in `vr-room-rest.cjs`). Each step presses the real control with the laser and reads what it did, also in the page of a guest. `HEADSET` is another of `DEVICES`. The list is `docs/xr-testing/VR_INTERACTIONS.md`. Needs `CODEXR_SPEECH_MODELS`, for the page with a chat. About twelve minutes. Ends with `THE ROOM WORKS WITH A HEADSET`. |
| `vr-voice.cjs` | Voice with a headset on (#1585): `node test/manual/collaboration-e2e/vr-voice.cjs [device...]`. Mute and unmute with the controller and with the button of the room, heard by a guest; "Code XR", push-to-talk, and the answer of the AI in the headset. Needs `CODEXR_SPEECH_MODELS` with both models. About 75 seconds each headset. Ends with `EVERY HEADSET TALKS`. |

## Expected output

`screen-share.cjs`: every client `"status":"live"` with `"audio":true`; the guests show `videoDecoders: 1`, `audioDecoders: 1`, `audioCfg: 1` and growing `videoOut`/`audioOut`. Low frame counts on a small machine are CPU, not a fault.

`reconnect-and-kick.cjs`:

```
START User1:host, User2:guest
IDLE-CLOSES after 60 s quiet (tunnel closes at 40 s idle): 0
AFTER-IDLE User1:host, User2:guest
AFTER-HOST-RELOAD User1:host, User2:guest
AFTER-TUNNEL-DROP User1:host, User2:guest
KICK {"removed":true,"keptOut":true}
AFTER-KICK User1:host
GUEST SOCKET EVENTS AFTER KICK: room, broadcast and live closed
REMOVED SCREEN: true
REOPENED AFTER KICK: 0
```

The names are random; what matters is that they and the roles do not change across the idle period, the reload and the drop.

`people-panel.cjs [claude|extension]` (#1228): the host, a visitor of the local network and one through the stand-in tunnel, every button of the People panel pressed with the mouse. The codes reach the host only, each person changes their name, the administration goes and comes back, and whoever is expelled is told so and kept out until let back in. Ends with `THE PEOPLE PANEL WORKS`.

`conversation.cjs` (#1202): a real scene of `/code-xr` with the host and four phones, on the local network and through the stand-in tunnel, two in before `/code-xr share chat on` and two after. The network reads the conversation beside the shared screen always, the tunnel from that command to `/code-xr share chat off`, and the panel is in the view of an upright phone. Needs no voice models. Ends with `EVERYBODY READS IT`.

`agent-voice.cjs [--in extension|claude]` (#1191): the host talks to a stand-in AI chat and the LAN and tunnel guests hear Code-XR's real voice, measured at each page's loudspeakers. First each is greeted by name as they arrive (#1200), also when one comes back in a new tab and not after a reload. A fourth browser, with the sound policy people have, checks that the click on the page that asks the name (#1203) is enough to hear it, and that a page with no click waits for one. Then each mutes it alone (under the virtual screen, folded away too), and no text of the chat reaches a guest. Needs `CODEXR_SPEECH_MODELS`, a `speech-models` folder with the voice downloaded. Ends with `EVERYBODY HEARS IT`.

`waves.cjs` (#1563): a real scene of `/code-xr` with the host and two people of the local network; one waves, then all, and each page must show the others waving and the AI waving back. Needs no voice models. About a minute. Ends with `EVERYBODY WAVES`.

`room-voice.cjs` (#367, #1227): the host, a LAN guest and a tunnel guest talk to each other with real voices, measured at each page's loudspeakers, with the delay from mouth to ear; each silences and turns down the others; the host says "Code XR" and the prompt reaches a stand-in chat, in a page and in an emulated headset; a guest who says it calls nothing, not even through the host's loudspeakers. The microphones have no echo cancelling, so it is the worst case. Needs `CODEXR_SPEECH_MODELS` with both models. About two and a half minutes. Ends with `EVERYBODY TALKS`.

## What it cannot do

Two real NATs, a real `trycloudflare.com` tunnel, a physical headset and real ears. Those are in `docs/collaboration/audit/manual-test-guide.md`.
