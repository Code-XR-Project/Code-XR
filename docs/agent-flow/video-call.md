# The video call with the AI (#1165)

In Agent Flow, while a chat is on the table and nobody shares on the main
virtual screen, the screen shows the AI's face instead of "Share a screen,
window, or browser tab in this XR scene.".

| Phase | When | What it does |
|---|---|---|
| Speaking | Code-XR's voice is sounding | the mouth follows the loudness, the head moves |
| Listening | the microphone is open | looks at the person, mouth shut, still (nothing is redrawn once it settles) |
| Thinking | transcribing, sending or waiting for the answer | looks up and aside |
| Working | a live chat is in the middle of a turn | looks down at its work |
| Idle | otherwise | calm; the caption says how to talk, or "Not connected" when no chat can take words |

- **Who**: the avatar of the shared sessions, Robot Expressive, in its own
  colours. Participants are always tinted, so the two are never confused. The
  model has no mouth: the runtime sets one on the front of its head.
- **Sharing**: the Share button stays in the bottom right corner. Any share, own
  or foreign, takes the whole panel and the face returns when it ends. Stop
  while the face shows minimizes the screen, as it always did.
- **Where it runs**: any host that serves the scene (the extension, the IDE,
  `/code-xr`); there is no host code. Each viewer has its own call, and nothing
  travels to the room. Without the avatar model (exported scenes) the screen
  keeps its usual panel.

## How it is built

`templates/components/codexr/agent-call/codexrAgentCallRuntime.js` only reads:

- `CodeXRAgentFlowRuntime.representedChat()`: `{ id, agent, live, working }` or `null`.
- `CodeXRVoiceRuntime.getPresence()`: `{ agent, phase, level }`, read every frame.
- `CodeXRAvatarRuntime.getAssetManager()`: the model, loaded as a copy of its own.

The virtual screen decides who owns the panel. `setIdleContent(build)` mounts
what a broadcast screen shows while idle and `setIdleContentActive(on)` says
whether it wants the panel; `build(container, { width, height })` works at the
default screen size and is scaled with it.

The face has its own scene and camera and is drawn into a 960x540 texture, so
the panel crops it like a real call. At most 30 pictures a second, 15 when calm,
none when it is settled, out of view or minimized. Drawing turns `renderer.xr`
off for its own pass, so a headset session is not disturbed. With reduced motion
only the mouth and the change of pose move.

## Tests

- `test/analysis/agentCallRuntime.test.cjs`: phases, captions, the idle slot.
- `node test/runners/run-agent-call-harness.cjs` (`--shots DIR`, `--frames DIR`):
  the whole call in Chromium, with real Web Audio.
