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
| Idle | otherwise | calm; the caption says how to talk, "Choose a chat to talk" when there are several and none is chosen, or "Not connected" when no chat can take words |

- **Who**: the avatar of the shared sessions, Robot Expressive, in its own
  colours. Participants are always tinted, so the two are never confused. The
  model has no mouth: the runtime sets one on the front of its head.
- **Where it calls from**: the cockpit of its UFO, with the lights in the colour
  the agent has in the scene.
- **Sharing**: the Share button stays in the bottom right corner. Any share, own
  or foreign, takes the whole panel and the face returns when it ends. Stop
  while the face shows minimizes the screen, as it always did.
- **Where it runs**: any host that serves the scene (the extension, the IDE,
  `/code-xr`); there is no host code. Each viewer has its own call. The voice
  sounds for everybody in the room (#1191), so the mouth moves on every page; the
  caption says "Muted for you" to whoever muted it. Without the avatar model (exported scenes) the screen
  keeps its usual panel.

## Sub-agents

While sub-agents are out at the playhead the panel splits: two halves for one,
the main agent plus two stacked tiles for two, then a grid. Up to six tiles; the
last one counts the rest (`+2`).

- Each has its own character, tinted with its scene colour, in the same cockpit
  with its own lights.
- The tile says its task and what it is doing: "Getting ready" in its hangar
  bay, "Reading parser.ts", "Editing parser.ts", "Running a command", "Thinking"
  between two actions.
- Only the main chat has a voice, so a sub-agent's mouth never moves.
- One that comes back says "Done" for four seconds, then its tile closes. The
  same wait keeps the tile of a live one between two steps.

## Settings (#1168)

Shared by the extension, the IDE and `/code-xr config`; an open scene follows a
change at once.

| Setting | Values | What it does |
|---|---|---|
| `agentFlow.aiFace` (`aiFace`) | on, off | off: no call, the screen keeps its usual panel and the model is not loaded |
| `agentFlow.aiRobot` (`aiRobot`) | original, azure, amber, emerald, violet, rose, slate | the skin of the main agent's robot; sub-agents keep the colour they have in the scene |

With voice turned off (`voice.enabled`) the idle caption is empty.

## How it is built

`templates/components/codexr/agent-call/codexrAgentCallRuntime.js` only reads:

- `CodeXRAgentFlowRuntime.representedChat()`: `{ id, agent, live, working, color, crew }`
  or `null`; `crew` is the list of sub-agents out (`crewAt`).
- `CodeXRVoiceRuntime.getPresence()`: `{ agent, phase, level }`, read every frame.
- `CodeXRAvatarRuntime.getAssetManager()`: the model, loaded as a copy of its own.

The virtual screen decides who owns the panel. `setIdleContent(build)` mounts
what a broadcast screen shows while idle and `setIdleContentActive(on)` says
whether it wants the panel; `build(container, { width, height })` works at the
default screen size and is scaled with it.

Each face has its own scene and camera and is drawn into a texture of the size of
its tile (960x540 for the whole panel), so the panel crops it like a real call.
Characters are loaded when first needed and reused. At most 30 pictures a second, 15 when calm and for sub-agents,
none when it is settled, out of view or minimized. Drawing turns `renderer.xr`
off for its own pass, so a headset session is not disturbed. With reduced motion
only the mouth and the change of pose move.

## Tests

- `test/analysis/agentCallRuntime.test.cjs`: phases, captions, the idle slot.
- `node test/runners/run-agent-call-harness.cjs` (`--shots DIR`, `--frames DIR`):
  the whole call in Chromium, with real Web Audio.
