# Talk to the buildings

Epic #994. In any Code-XR city a file's building can be asked about itself, by
voice, by typing or by picking a question, on the desktop and in a headset:
*"why are you so complex?"*, *"who knows you best?"*, *"¿por qué fallas
tanto?"*. The building answers in the first person, in a speech bubble above
it, and can read the answer aloud. The same answers are available in the
editors (*Code-XR: Ask This File...* in VS Code and in the Code-XR IDE) and to
coding agents (the `get_file_story` MCP tool).

| Story | What |
|---|---|
| #995 T1 | The file dossier: numbered facts from the analysis and the file's Git log; the `get_file_story` MCP query |
| #996 T2 | Local answers in English and Spanish, composed from the facts, offline |
| #998 T3 | Optional answers from the person's own AI, checked against the facts they cite |
| #1000 T4 | The scene: **Ask** on a file's card, the speech bubble, suggestion chips, read aloud |
| #1002 T5 | Voice: "ask parser why…", "parser, why are you…", "who knows you?" |
| #1005 T6 | The editors: *Code-XR: Ask This File...* in VS Code and in the IDE |

## Why this design

Prior art, read on 12-Dec-2026:

- **ExplorViz chat assistant** (Hansen, Issa, Hasselbring, 2026, arXiv
  2610.09901): an LLM chat sidebar beside a 3D software city, with tool calls
  into the visualisation. No voice, no Git history. Its 11-participant study
  liked the assistant but saw it invent options and asked for guardrails.
- **VR-GitCity** (Oberhauser): Git history as a VR city, no conversation.
- **HAFix** (Shi et al., 2025): giving an LLM a file's history (blame, past
  fixes) improves bug fixing by 45-50 %: history is the context that matters.
- **git-why**: a CLI that explains a file from its history, heuristics first,
  LLM optional.

So: the answer must be **grounded** (only what the analysis and Git say),
**work with no AI at all**, and when an AI is used, **say what it rests on**.
The building speaks in the first person because that is what makes the
metaphor work in a headset: you look at a tower and ask it, rather than open a
panel.

## How an answer is made

1. **Dossier** (`core/agent-context/building-talk/fileDossier.ts`). The file's
   facts, each with an id (`F1`, `F2`…), a topic and one English sentence:
   size, complexity (max, high and critical functions), the most complex
   functions (from the host's per-function snapshot when it covers the file,
   else one run of the backend's functions mode on that file, beside Git and
   bounded at 8 s), maintainability, the forecast
   (weather, change and bug-fix probability), dependencies (fan-in, fan-out),
   smells (cycle, hub, stable dependencies), history anomalies, the overall
   risk (the same assessment as `get_file_risk` and the risk lens) and, from
   `git log --follow --numstat` (`fileHistory.ts`, at most 400 commits, 10 s):
   creation, last change, commit count, authors and their shares, bug-fix
   commits (the forecast's SZZ-style subject rule, `isFixCommit`), renames and
   the last 90 days. What is missing is listed, never guessed.

   Performance: the analysis artefacts (data.json, the forecast, the
   dependency graph, the last movie manifest) are parsed once per version
   (`analysisInputs.ts`, keyed by size and modification time, last three
   analysis folders) instead of once per question, and a dossier is kept a
   minute per file, so follow-ups run neither Git nor the parse again.
   Measured on a synthetic analysis of 20,000 files (4.4 MB data.json, 4.2 MB
   graph): a question to a new building went from ~44 ms to ~0.5 ms after the
   first; `git log --follow` on a 6,186-commit repository takes 25-205 ms per
   file.
2. **Local answer** (`questionIntent.ts`, `localAnswer.ts`). The question is
   classified into one of nine intents (summary, complexity, history, authors,
   bugs, risk, dependencies, refactor, size) by cue words in both languages,
   and a deterministic composer says 2-4 sentences from the facts, citing them.
   It runs offline and instantly.
3. **AI answer, optional** (`aiAnswer.ts`). Only with the person's consent
   (below). The host's AI (`CodeXRHost.interpretWithAi`: Claude Code, else a VS
   Code chat model; in the IDE, Claude Code) gets the dossier text, the
   question and up to three earlier turns, and must return JSON with the
   answer and the ids it relies on. The answer is checked: ids written into
   the text are moved out, unknown ids are dropped and reported, and **an
   answer that cites no known fact is discarded** in favour of the local one,
   with the reason shown. The local answer is shown first; the AI one replaces
   it when it arrives.

## Where it shows

| Surface | How |
|---|---|
| XR scene (`drillDownRuntime/buildingTalk.js`) | **Ask** on a file's inspector card (or the voice) opens a bubble above the pinned card or the building: the answer, the facts it cites, three question chips, *My AI: on/off*, *Read aloud: on/off*, and on the desktop *Ask...* (a typed box with suggestions). Up to three bubbles at once; they close with the card, on a mode change and on Escape. |
| Voice (`codexrVoiceRuntime`) | The `ask` intent: a named building ("ask parser why…", "pregúntale al servidor por qué…", "parser, why are you…") or a pronoun question to the pinned / last asked building ("who knows you?", "¿quién te conoce?"). After **Ask** in a headset the bubble waits: hold Y or B and any phrase goes to that building. |
| VS Code | *Code-XR: Ask This File...* (palette, editor and tab context menus while a scene runs): suggested questions or your own, the answer as Markdown beside the editor with the facts it rests on. Setting `codeXR.editor.askFile.useAi` (off by default). |
| Code-XR IDE | The same command in the palette and the tab menu, answered in the main process from the window's analysis; the answer opens in an *Ask* tab with follow-up questions. |
| Agents | `get_file_story` in the Code-XR MCP server (both hosts): the dossier as text. |

## Privacy

- With the AI off (the default everywhere) nothing leaves the machine: the
  dossier is read from the analysis folder and the local Git repository.
- The AI consent is separate from the voice AI consent: in the scene it is
  stored as `codexr:talk:ai` and asked the first time *My AI* is pressed; in
  VS Code it is the setting above. With it on, the question, the dossier text
  (metrics, commit subjects, author names) and the earlier turns are sent to
  the person's own AI. Never file contents.
- Reading aloud uses only voices installed on the device
  (`SpeechSynthesisVoice.localService === true`), so no audio or text goes to
  a cloud TTS. It speaks the answer to a spoken question, and a typed one only
  with *Read aloud* on (off by default; `codexr:talk:speak`). With no local
  voice it says so once. Pinned by `test/analysis/audioPolicy.test.cjs`.
- Only a scene on this computer may ask (`building-ask` from a guest through a
  tunnel or the LAN is refused), one question at a time per peer.

## Files

| Part | Files |
|---|---|
| Core (shared by both hosts) | `apps/vscode-extension/src/core/agent-context/building-talk/` (`fileHistory.ts`, `analysisInputs.ts`, `fileDossier.ts`, `questionIntent.ts`, `localAnswer.ts`, `aiAnswer.ts`, `buildingTalk.ts`), `core/server/analysis/buildingTalkBridge.ts` (room handler), `core/agent-context/analysisQueries.ts` (`get_file_story`) |
| Scene | `templates/components/codexr/drill-down/drillDownRuntime/buildingTalk.js` (after `sceneNotes.js` in the manifest), `inspectorCard.js` (Ask), `modeLifecycle.js` (lifecycle, API `askBuilding` / `talk`) |
| Voice | `codexrVoiceRuntime/grammar.js` (ask rules), `executor.js` (`runAsk`), `registration.js` (armed building), `interpreter.js` (labels) |
| VS Code | `features/ai-agents/commands/askFileCommands.ts` |
| IDE | `apps/ide/src/main/analysis/askFileService.ts`, `apps/ide/src/renderer/askFileView.ts` |

## Tests

- `test/building_talk/buildingTalk.test.cjs`: a real temporary Git repository
  (two authors, a rename, fix commits): history, dossier, intents, local
  answers in both languages, the AI checks, the room handler, `get_file_story`.
- `test/building_talk/askFileCommand.test.cjs`: the VS Code command.
- `test/analysis/buildingTalkRuntime.test.cjs`: the scene part in a sandbox.
- `test/analysis/buildingTalkVoice.test.cjs`: the voice grammar and executor.
- IDE: `apps/ide/test/askFile*.test.ts`.

Manual: see the numbered checks in the night report
(`/mnt/project-files/night-12dic/talk-to-buildings/REPORT.md`): a microphone
and a headset are needed for the voice and VR parts.

## Open decisions

- Reading typed answers aloud is off by default.
- Whether "ask" should join the voice AI action catalogue, so free language
  that the grammar misses ("hey parser, what's up with you") also reaches a
  building.
- Quest Browser's `speechSynthesis` local voices are unverified.
