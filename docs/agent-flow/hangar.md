# Agent Flow: the sub-agent hangar and the control tower

Story: Code-XR#453 (epic #319). Proposed and approved on 3 Dec 2026.

## What it shows

Delegation used to read as saucers popping out of each other. The test-tower
corner is now an airfield:

- **Control tower.** The test tower doubles as the control tower. When the
  main agent delegates (Claude Code's Agent/Task tool) its UFO docks on top of
  the tower and wears the `control` outfit (a headset and a turning radar dish),
  with a radar ring round the cab. Runs still go to the tower's deck as before.
- **Hangar.** A vaulted shed beside the tower, its mouth to the city, with one
  bay per sub-agent out at the same time (1 to 4) and a launch pad per bay on
  the apron. A sub-agent waits in its bay between the delegate and its first
  step (lit amber, no name tag), taxis to its pad and lifts off on its first
  step (bay light blue), and when it is done flies back, lands on its pad and
  rolls in. A failed last step leaves its bay red until the bay is used again.
  The doors are open while any sub-agent is in a bay or out.
- **Radio links.** A dashed line in the sub-agent's colour joins every
  sub-agent out to the agent that sent it (the tower while the main agent
  controls from it). Each step of the sub-agent sends a packet home along it.

## Rules

All of it is derived from the playhead, so the timeline invariant holds
(`docs/agent-flow/timeline.md`): seeking to a step, playing into it and
stepping back to it draw the same airfield.

| State | Rule (`timelineModel.js`) |
|---|---|
| Sub-agent `docked` | its spawning delegate <= playhead < its first step |
| Sub-agent `present` (out) | first step <= playhead, until its last step is over (unchanged) |
| Worker `controlling` | its latest step is a delegate and at least one sub-agent it spawned is docked or out |
| Main UFO at the tower | its latest step is a delegate (`spotForStep`); it wears `control` while controlling |
| Worker `monitoring` (#544) | it works on (any step other than that delegate) while a sub-agent it spawned is docked or out: it flies to its work in its action outfit and adds a watch kit (mast, turning radar dish, radar ring sweeping from under the saucer); the tower card reads "Monitoring N sub-agents on the fly" |
| Bays | `hangarPlan`: lowest bay free over [spawn, last step]; bays = most sub-agents out at once, capped at 4; more queue in rows behind |
| Doors, bay lights, controller | `airfieldAt(timeline, workersAt(...))` |

If the main agent works while its sub-agents are out (background sub-agents),
its own work wins: it flies to it, the links and report packets follow its
UFO, and it is `monitoring` them (watch kit) until they are all back or its
next delegate takes it to the tower again. Nested sub-agents report to their parent
by link; only the main agent goes to the tower.

Transient, not part of the state: the take-off and landing flights (a route
of legs on the worker), the doors sliding (they stay open while a landing is
in progress), the radar sweep and the packets. With reduced motion the
saucers are placed directly, the doors snap and no packets are sent.

## Code

- `agentFlowRuntime/airfield.js`: hangar geometry, bay and pad spots, tower
  dock, doors, bay lights, radar, radio links and packets, the station cards.
- `agentFlowRuntime/timelineModel.js`: `parentActor` per lane, `hangarPlan`,
  `docked`/`controlling` in `workersAt`, `airfieldAt`.
- `agentFlowRuntime/constructionSite.js`: tower dock for a main delegate,
  bay start spot, launch and landing routes; `workerSkins.js`: the `control` outfit.
- `agentFlowRuntime/legendCards.js` and `legendLayout.js`: legends on stations. The hangar and
  tower carry invisible hit boxes on the raycastable buildings entity, so the
  same pointer poll and click pin them (`pickFromIntersection` returns
  `station`).
- Configuration: `HANGAR` in `configAndState.js`.

The runtime is shared, so the VS Code extension and the Code-XR IDE get it
alike; the core and the server are unchanged.

### Where sub-agents come from

The hangar only has something to launch when the trace names sub-agents
(`actor` on a step, `spawns` on its delegate):

- Claude Code transcripts (the extension, and IDE chats followed by their
  transcript): `claudeCodeTranscript.ts` reads the Agent/Task call and each
  `subagents/agent-<id>.jsonl`.
- IDE chats over ACP (#459): Claude Code's adapter names each tool and its
  sub-agent only in `_meta.claudeCode` (`toolName`, `parentToolUseId`). The
  IDE keeps both on its tool events and transcript cards (`acpMapping.ts`,
  `agentSession.ts`, `agentFlowFeed.ts`), and `acpSessionEvents.ts` turns an
  `Agent`/`Task` tool into a `delegate` that spawns a sub-agent and runs every
  tool stamped with its call id as that sub-agent. Chats stored before #459
  have no `_meta` and show the main agent only.

## Tests

- `test/analysis/agentFlowRuntime.test.cjs`: docked/controlling, bay plan
  (reuse, queue past four), airfield states, failed bay.
- `test/runners/run-agent-flow-harness.cjs` section (g): dock on the tower,
  sub-agents in their bays, links, landing, doors closing, station picks and
  cards; section (f) compares the airfield and each worker's docked/shown/skin
  state across seek, play and step back.
