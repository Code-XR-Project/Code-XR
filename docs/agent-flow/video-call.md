# The video call with the AI (#1165)

In Agent Flow, while a chat is on the table and nobody shares on the main
virtual screen, the screen shows the AI's face instead of "Share a screen,
window, or browser tab in this XR scene.".

| Phase | When | What it does |
|---|---|---|
| Speaking | Code-XR's voice is sounding | the mouth follows the loudness, the head moves |
| Listening | the person talks to the AI (V held, or "Code XR") | looks at the person, mouth shut, still (nothing is redrawn once it settles) |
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

## The greeting (#1200)

The face greets by name whoever starts the session or joins it: "Welcome to the
session, Ana." or "Me alegro de que estés de vuelta, Paco." It waves, the words
show along the top of the panel for at least six seconds, and Code-XR's own voice
says them to everybody in the room.

- **When**: the page asks once, when the face is on the panel, it has joined the
  room, the person is looking at the tab and the browser gives it sound. Where
  sound is allowed that is at once. Most browsers keep a new page silent until the
  person does something in it, and no page can change that, so there the greeting
  waits for their first click, key, touch or "Enter VR", whatever it was for.
  Nothing on the screen asks for it. Who joins from another device has already
  pressed a button in the page that asks their name (#1203) or their code, and
  Chrome takes that click as enough.
- **Who counts as arriving**: a browser tab the room has not greeted yet. A
  dropped connection, a reload and a further view of the person on this computer
  do not. Once a room has been empty for two minutes it starts over.
- **Coming back**: a browser that was greeted before under the same name gets
  other phrases.
- **No name set**: it says "User" ("Usuario" in Spanish). The room numbers them
  (User1, User2, #1210) over their avatar and everywhere else, to tell people apart.
- **Phrases**: five for each case in Spanish and in English, never the same one
  twice in a row, in the language chosen on the page of the person who arrives.
  They are in `src/core/voice/agentGreeting.ts`.
- **Only shown, not said**: without Code-XR's voice on the computer, with
  `readAloud` off or with voice turned off. Whoever muted the sound does not hear
  it, the others do. With `aiFace` off nobody is greeted.
- **Protocol**: `agent-greet-me { lang, tab, back }` to the server, which answers
  the whole room with `agent-greeting { stream, text, lang }` and the sound as
  `agent-voice-heard`. The server chooses the words, so a guest may ask but cannot
  make the voice say anything else. A greeting is not played on a page whose
  microphone is open, and only in one of the tabs of a browser.

## The goodbye (#1563)

When somebody in the room waves, the AI waves back, and so do the sub-agents that
are out: the avatars' own goodbye, about three seconds, with the hand inside the
picture. One that is already waving goes on. With reduced motion it stays still.
How to start it: [`../collaboration/waving.md`](../collaboration/waving.md).

## Settings (#1168)

Shared by the extension, the IDE and `/code-xr config`; an open scene follows a
change at once.

| Setting | Values | What it does |
|---|---|---|
| `agentFlow.aiFace` (`aiFace`) | on, off | off: no call, the screen keeps its usual panel and the model is not loaded |
| `agentFlow.aiRobot` (`aiRobot`) | original, azure, amber, emerald, violet, rose, slate | the skin of the main agent's robot; sub-agents keep the colour they have in the scene |

With voice turned off (`voice.enabled`) the idle caption is empty.

## The conversation beside it (#1202)

A panel attached to the right edge of the screen, turned a little towards you,
keeps the conversation as a chat: what you said or typed on the right, what the
AI answered on the left, the newest below.

- While you talk, your words show there as they are heard, then as sent; then
  "Claude Code is working…", what it says between its steps and its answer. If the chat closes meanwhile,
  that line goes away on this computer.
  The message being read aloud has a blue outline.
- It follows the newest message, a long one from its start. The arrows and the
  mouse wheel over it move back, for you only; your next sentence, or going back
  to the end, follows again. Reading a long answer down to its end stays there
  until something new is said. **Next (N)** skips to the next message, and a click
  on the bottom line opens the box to type.
- It moves, grows, turns and folds away with the screen, and stays while
  somebody shares theirs. The legend of the screen goes to the left meanwhile.
- It is the only place where the conversation shows. Nothing of it pops up over
  the scene, also with the screen minimized or out of view; failures and notices do.
- On a phone held upright the panel would fall off the right side: the first time
  it shows, the person is turned a little so that the screen and the panel fit.
- Everybody on the local network reads it, always; a reload keeps it, and it ends with
  the scene. Guests from other networks do not see it unless the host runs
  `/code-xr share chat on`; the extension and the IDE never send it to them.
- Only what is said from the scene and its answers: a message typed in the
  terminal or in the chat of the IDE is not there.
- What the AI writes in Markdown reads as such: titles, bold, italic, lists,
  tasks, quotes, links (their words), code and tables. A table with too many
  columns for the panel reads row by row, each value with its title. A message
  over 4000 characters is cut; the whole of it is in the chat.

## How it is built

`templates/components/codexr/agent-call/codexrAgentCallRuntime.js` reads, and drives nothing but the greeting:

- `CodeXRAgentFlowRuntime.representedChat()`: `{ id, agent, live, working, color, crew }`
  or `null`; `crew` is the list of sub-agents out (`crewAt`).
- `CodeXRVoiceRuntime.getPresence()`: `{ agent, phase, level }`, read every frame.
- `CodeXRAvatarRuntime.getAssetManager()`: the model, loaded as a copy of its own.

The virtual screen decides who owns the panel. `setIdleContent(build)` mounts
what a broadcast screen shows while idle and `setIdleContentActive(on)` says
whether it wants the panel; `build(container, { width, height })` works at the
default screen size and is scaled with it.

The conversation is `templates/components/codexr/agent-chat/codexrAgentChatRuntime.js`,
one canvas on one plane, mounted with the screen's `setSidePanel(build)` and
`setSidePanelActive(on)`. It draws the room's `agent-chat` entity, which only the
server writes (`src/core/server/analysis/agentChatLog.ts`), plus the words being
said, from `CodeXRVoiceRuntime.getState()`.

Each face has its own scene and camera and is drawn into a texture of the size of
its tile (960x540 for the whole panel), so the panel crops it like a real call.
Characters are loaded when first needed and reused. At most 30 pictures a second, 15 when calm and for sub-agents,
none when it is settled, out of view or minimized. Drawing turns `renderer.xr`
off for its own pass, so a headset session is not disturbed. With reduced motion
only the mouth and the change of pose move.

## Tests

- `test/analysis/agentCallRuntime.test.cjs`: phases, captions, the idle slot.
- `test/analysis/agentGreeting.test.cjs`: the greeting's phrases, who arrives and what the room gets.
- `test/analysis/agentChatLog.test.cjs`, `agentChatRuntime.test.cjs` and
  `test/servers/remoteGuestView.test.cjs`: the conversation on the server, its
  panel, and who may read it (`networkListener.test.cjs`: the local network).
- `test/manual/collaboration-e2e/conversation.cjs`: a real scene of `/code-xr` with
  phones on the local network and through a stand-in tunnel, in before and after
  `/code-xr share chat on`.
- `test/manual/collaboration-e2e/agent-voice.cjs`: the greeting with the real voice and three browsers.
- `node test/runners/run-agent-call-harness.cjs` (`--shots DIR`, `--frames DIR`):
  the whole call in Chromium, with real Web Audio. `--chat` checks only the conversation.
