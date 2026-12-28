# Agent Flow: function floors

Story #413 (epic #319). Each building of the Agent Flow city is split into one floor per function of its file, so the scene shows **which function** the agent works on, and builds a new floor when it writes a new function.

## What the scene shows

| Floor state | Look |
|---|---|
| Untouched | The building's colour (grey for an untouched file), in two tones alternating floor by floor |
| Read or written earlier | A soft cyan (read) or orange (written) tint of its own |
| Worked on by the current step | The step's verb colour (cyan read, orange edit, green for a function the step created) plus a pulsing outline |
| Not written yet | Not there: floors of new functions appear at the step that wrote them, growing in |

The building's height (code lines) is split evenly between the floors standing at the playhead. A file with no known functions, or more than 80, stays one block.

## Data flow

1. **Functions** (`AgentFlowService` option `functions`): the backend's `--mode functions` (the same one the IDE's Problems panel uses) runs once over the analysed folder when a session opens, then again only for the files the agent wrote, after each re-analysis. Wiring: `createPythonFunctionProvider` in `core/server/analysis/agentFlowHostWiring.ts`, shared by the VS Code extension and the IDE.
2. **Lines per step** (`AgentTraceEvent.step.lines`): Claude Code `toolUseResult.structuredPatch` (Edit, MultiEdit, Write over a file), `type: 'create'` content (a new file), `file.startLine/numLines` (Read). ACP: a created diff, else the tool location's line. Codex rollouts carry no line numbers: whole-building lighting. Parsing: `core/agent-flow/lineTouches.ts`.
3. **Floors** (`core/agent-flow/agentFlowFloors.ts`): a step's lines are in the numbering right after that step, so they are carried forward through every later edit of the file (`mapLineThrough`) and then matched with the functions as they are now. Nested functions belong to their parent's floor; an anonymous wrapper (an IIFE) is opened up.
4. **New functions**: a function is new when its signature line was added by a write whose removed lines do not mention its name (a rewrite keeps the name on a removed line). The earliest such write builds the floor. Every function of a file the agent created is built by the creating step.

Dataset (additive, schema 1): `files[i].floors = [{ name, lineStart, lineEnd, bornStep }]`, `steps[j].floors = [{ file, floors: [floorIndex] }]`.

## Runtime

`floorModel.js` (pure: normalization, floor state per step, colours) and `cityFloors.js` (one InstancedMesh `agentFlowFloors` for every floor; a building with floors hides its own block). Hooks for other parts: `city.getFloorRects(i)`, `city.setFloorOffsets(i, offsets)`, `city.floorInstances(i)`, `city.hasFloors(i)`.

The facades, the shapes and the lights are in [buildings.md](buildings.md).

## Limits

- Line data depends on the agent source: Claude Code transcripts and IDE chats with tool locations. Codex steps light the whole building.
- New-function detection is a heuristic (signature line added, name not removed); a renamed function counts as new.
- Deleted functions are not drawn (only the functions of the file as it is now are known).
