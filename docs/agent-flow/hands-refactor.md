# Refactor with your hands (epic: see the `stream: hands-refactor` label)

In the Agent Flow city every building is a file and every floor a function
(floors.md). This feature lets a person **pick a floor up and drop it on
another building**: "move this function to that file". The gesture never
edits code. It produces a *refactor proposal* that goes to the person's agent
(Claude Code, through the host), which does the real work (move the function,
fix its imports and its callers) through its normal permission flow. The city
then shows the result like any other agent change: the floor is demolished in
the old building and built in the new one (timeline.md).

## Prior art

- Giannaccari, Raglianti, Lanza, *Code Refactoring in Virtual Reality*,
  IDE workshop at ICSE 2025, and Giannaccari, *System Comprehension and Source
  Code Manipulation in eXtended Reality*, ICSE-Companion 2026. Unity + Quest 3
  controllers: grab a class with the trigger and drop it on a package ("move
  class"), or anchor and drag statements out ("extract method"). The backend
  applies the refactoring directly through a language server. An invalid drop
  turns the glyph red and it flies back; a valid spot shows a preview and the
  move applies on release. No undo, no user study yet.
- Code cities (CodeCity, VR-City, BabiaXR) are read-only: they show structure,
  nobody edits through them.

What Code-XR adds: (1) the refactoring is done by an **AI agent**, so it is
language-agnostic (28 languages, no language server per language) and can fix
callers, imports and tests; (2) a **proposal and a preview before anything
happens**, then the agent's own permission prompt with the diff and the
metric impact (#948), then the IDE's per-turn checkpoint (or Claude Code's
`/rewind`) as undo; (3) the gesture works with a **mouse, controllers and bare
hands**, so it can be tested without a headset; (4) the city shows the
refactor *happening*, because Agent Flow replays what the agent does.

## The gesture

| Input | Pick up | Carry | Drop | Cancel |
|---|---|---|---|---|
| Mouse (desktop, IDE scene view) | press and hold a floor 0.45 s without moving | move the mouse; the camera does not turn while carrying | release over another building | release over nothing, the same building, or Escape |
| Controller (Quest Touch, any laser-controls pad) | grip while the laser is on a floor (immediate), or hold the trigger 0.45 s | point | release grip / trigger | same; B/Y also cancels |
| Hands (WebXR hand tracking) | pinch with the fingertips on a floor (within 6 cm) | move the pinching hand | open the pinch over/at another building | open the pinch anywhere else |

A short click keeps its meaning (pin the legend), so the hold is what tells a
pick-up from a click. While carrying, a translucent copy of the floor (the
*ghost*) follows the pointer, the target building is outlined, and a thin bar
shows **where** the function will land between the target's floors (computed
from the pointer height over the target, `refactorSlotAt`: the floor below
and the floor above the pointer, so the prompt says "between a() and c()").
The target is the building the ray hits (the footprint test is only the
fallback when the ray is over open ground). A building of another language
family is no target (by extension: JS/TS/Vue together, C/C++/Objective-C
together; a file the scene's table does not know is left to the host), and
carrying never changes whether the mouse turns the camera once it ends. The source floor is drawn with a
dashed outline while it is in the air.

## The proposal and its preview

Dropping opens a card over the target building:

    Move parseRows() to src/io/csv.ts
    from src/app/table.ts (lines 40-88, 49 lines)
    between loadFile() and saveFile()
    [Checking impact...]  ->  4 files mention it; same language; no name clash
    [ Send to agent ]  [ Cancel ]

The preview is computed by the host (core `handsRefactorPreview`), never by
the page, from the files on disk:

- the function still is where the scene says (a definition of its name, not a
  call, within 4 lines of its first line); otherwise "the file changed since
  the scene was drawn";
- source and target languages (a cross-language move is refused);
- a function of the same name already in the target (warning);
- the files outside the source that mention the name (whole word), so the
  person sees how many callers and imports the agent will touch (at most
  4,000 files of known languages read, 1 MB each, 16 at a time, dot
  folders and build folders skipped; about 0.2 s on the Code-XR repository; 8 named, "at least" when the cap was hit);
- line counts before and after for both files, and a warning for a function
  over 150 lines.

"Send to agent" sends the proposal. Nothing is ever sent without that press.

## How the proposal reaches the agent

One shared definition, `core/agent-prompts/handsRefactor.ts` (shape,
validation, prompt text), and one shared server side,
`core/server/analysis/handsRefactor.ts` (place the paths inside the analysed
folder and an open workspace folder, compute the preview, keep the proposals
waiting, tell the scenes which are waiting). Room messages:

| Message | Direction | Payload |
|---|---|---|
| `scene-refactor-preview` | scene to server | `{ requestId, proposal }` |
| `scene-refactor-preview-result` | server to scene | `{ requestId, ok, preview?, reason?, message? }` |
| `scene-refactor` | scene to server | `{ proposal }` |
| `scene-refactor-added` / `scene-refactor-refused` | server to scene | `{ id? , reason? }` |

The proposals still waiting are an entity of the room, `scene-refactor-markers`
(`{ items: [{ source, name, target }] }`), so everyone sees their frames, also
who joins later. While a function is carried, everyone sees it and the building
under it (`agent-flow:carry`, see
[`shared-interactions.md`](../collaboration/shared-interactions.md)).

Like scene notes (#591), only a page on this machine may send them: a
proposal becomes a prompt that leads an agent to edit code, and a guest over
the LAN or a tunnel is not the owner of the code.

- **Code-XR IDE**: the scene view's bridge (`CodeXRHostBridge.proposeRefactor`)
  hands the proposal to the window; it goes to the active chat as a message
  (queued if a turn is running). The agent's permission prompt shows the diff
  and the metric impact (#948); the turn's checkpoint restores everything
  (Undo). A scene opened in a browser on the same machine reaches the window
  through the room, as notes do.
- **VS Code extension**: there is no agent chat in the extension yet (#216),
  so the proposal waits; a notification offers **Copy as prompt** (clipboard
  plus an untitled Markdown editor, the same text the IDE sends) and
  **Discard**; commands `Code-XR: Copy Refactor Proposals as Prompt` and
  `Code-XR: Discard Refactor Proposals`. Undo is Claude Code's `/rewind` or git.

Waiting proposals draw a dashed amber frame round the target building and a
dashed outline round the source floor, until they are sent, copied or
discarded (the IDE clears them as soon as the chat takes the message).

## Prompt

English whatever the display language (addressed to the agent):

    Refactor requested from the Code-XR scene (the person dragged a function
    to another file): move the function `parseRows` from `src/app/table.ts`
    (lines 40-88) to `src/io/csv.ts`, after `loadFile`.
    - Keep its behaviour and its name; update every caller and import
      (Code-XR found 4 other files that mention `parseRows`: ...).
    - If moving it would create an import cycle or break a public API, stop
      and explain instead of editing.
    - Make the change as one step I can review; do not commit.

## Decisions taken (night 12-dic) and open questions

- Floors exist only in Agent Flow, so the gesture lives there. The classic
  city has no floors; extending it would need function data per building.
- Hold time 0.45 s, hand grab radius 6 cm: guesses to tune with the headset.
- Over the LAN (Quest Browser on Wi-Fi) the proposal is refused, as notes are.
  Open: a paired headset (QR / one-time code) could be trusted.
- Open: answering the agent's permission prompt from inside VR.
- Open: other moves (extract a function, rename by voice, move a file to
  another district).
</content>
</invoke>

## Verification

- Unit: `test/agent_prompts/handsRefactor.test.cjs` (validation, languages,
  prompt, placing, preview, refusals, markers) and
  `test/analysis/agentFlowHandsRefactor.test.cjs` (slot, proposal, gesture,
  card, sink, markers); IDE `apps/ide/test/sceneRefactor.test.ts`.
- Acceptance (`node acceptance/run.mjs --scenario agent-flow-hands-refactor`):
  the real runtime in Chromium with the real mouse: a short click still pins
  the legend, a hold picks the floor up, carrying over another building shows
  the ghost, frame and bar, the drop asks only for a preview, the preview is
  computed by the real core on the demo project, Send hands the proposal to
  the host, markers show. Controllers, hands and legibility in the headset are
  manual (see `test-guide.md`).
