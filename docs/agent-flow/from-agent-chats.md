# Agent Flow from an agent chat (`/code-xr`)

Stories: #1124 (KX1, Claude Code follows its own chat), #1126 (KX3, `/code-xr
stop`), #1125 (KX2, Codex and the Gemini CLI). Epic #1100, Agent Kit:
[apps/agent-kit/README.md](../../apps/agent-kit/README.md).

`/code-xr` in an agent chat opens the project's XR scene **already in Agent
Flow, following that chat live**: every file the agent reads, edits or runs
moves in the city while the person watches.

## How the session is chosen

The action tools `analyze_project` and `open_scene` (shared contract,
`core/agent-context/agentActions.ts`) take `view: "agent-flow"` and `follow`.
`core/agent-flow/agentFlowFollow.ts` resolves `follow` against the project's
sources (`listAgentTraceSources`), purely:

| `follow` | Session followed |
|---|---|
| a session id (what `/code-xr` passes in Claude Code: `${CLAUDE_SESSION_ID}`) | that Claude Code transcript (`claude-code:<id>`), or a Codex rollout whose name ends with it |
| `current` (default; also an unsubstituted `${…}` placeholder) | the asking agent's session: Claude Code → the `CLAUDE_CODE_SESSION_ID` of the environment when it has a transcript, else its newest live session; Codex → its newest live rollout; an unknown client → the newest live session of any agent |
| `claude-code`, `codex` | the newest live session of that agent in the project |
| `newest` | the newest session of any agent |
| `gemini` (or a Gemini client asking for `current`) | none: the Gemini CLI writes no transcript Code-XR can read, so the scene keeps its default view and the answer says so |

The asking agent is read from the MCP `clientInfo.name` (`claude-code`,
`codex-mcp-client`, `gemini-cli-mcp-client`). Claude Code documents no
session-id variable for MCP servers, which is why the command passes the id
itself (`${CLAUDE_SESSION_ID}` substitution); the environment variable is a
fallback only.

Whenever the answer is not what was asked (the id is not in the project, no
session of that agent runs now, no session at all) the tool's text carries one
`Agent Flow:` line saying what is followed instead and why, and
`structuredContent.agentFlow` carries `{ sourceId, agent, label, live, summary }`.
No analysis data is returned: `/code-xr` stays a launcher.

## Why a page opened later still lands in Agent Flow

The runtime calls `openAgentFlowInScenes(root, sourceId)` (the IDE's "Watch in
XR" path) after the scene server is up and **before** the browser opens. That
sets the server's analysis view (`analysisRefreshCoordinator`, mode
`agent-flow`) and opens the session in the server's `AgentFlowService`; both
are room entities (`analysis-view`, `agent-flow`). A page that connects later
receives them in the room snapshot it joins with, applied with the analysis
view last (`entitySync.js`), so it starts in Agent Flow on that session. No
URL parameter or retry is needed; verified end to end with a page opened 2.5 s
after the call (headless Chromium: `active: true`, the followed session id).

## The command runs without Claude

In Claude Code the plugin's hooks answer `/code-xr` and its arguments
(`/code-xr help` lists them, #1148) with no model turn (#1144), so they cost no tokens:
[the kit's README](../../apps/agent-kit/README.md#claude-code-plugin-local-install).
The hook knows the session id, and passes it as `follow`. A chat whose first
input is `/code-xr` has no transcript yet; the scene switches to it as soon as
Claude Code writes the file.

## How it starts

The person's settings (#1154, `/config` or `/code-xr config`) say whether a new
scene opens in Agent Flow or in the city (`firstView`), and how Agent Flow
starts: `realTime`, `speed`, `director`, `seeThrough`, `flowHeat`. They reach the
scene as `agentFlow` in `#codexr-scene-preferences`, and an open one through the
room's `scene-preferences` message (`agentFlowRuntime/hostPreferences.js`).

## Playing a turn again

`/code-xr replay [n]` (#1148) plays the chat's last `n` turns that have steps. The
request is part of the room's `agent-flow` entity (`replay: { turns, at }`), not a
message, so a page the command itself opens finds it once its city is drawn. Each page
answers a request once, only within a minute of it, and only on this computer
(`startAskedReplay` in `datasetAndProtocol.js`): a guest or a headset keeps its own view.

It keeps the real pace between steps, but no wait is longer than 2.5 s (#1150): Claude can
think for a minute between two steps, and at the real pace the replay looked stuck on its
first one. The cap ends with the replay, or when the person moves the playhead. Pressing
Play in the controller still follows the real times.

## Pointing at a building

While the scene is open, Claude lights up the building its answer is about
(`focus_file`, #1141): [pointing.md](pointing.md).

## Stopping

`/code-xr stop` (in full `/code-xr:code-xr stop`; the bare name resolves because
the command declares `name: code-xr`, #1126): the MCP server stops its own scene, or,
when another `codexr` process serves the project's scene (its record
`scene.json` has the pid), sends it SIGTERM, waits up to 10 s and kills it
only if it hangs. `codexr stop` does the same from a terminal. The MCP server
also stops its scene and exits when the client closes stdin, hangs up
(SIGHUP), stops it (SIGTERM/SIGINT) or its stdout breaks; a stuck shutdown
exits after 5 s anyway.

The Claude Code plugin adds a `SessionEnd` hook (`hooks/hooks.json`, reasons
`logout|prompt_input_exit|other`, not `clear` or `resume`) running
`codexr stop --hook`. SessionEnd hooks share a 1.5 s budget, so it sends
SIGTERM, waits 0.7 s and never kills. It stops **only the scene of the ending
session**: the scene record carries an `owner` (the session id the scene
follows, or the environment's, and the serving process' parent chain); a
record with another session id is left alone, and one without an id is
stopped only when the serving process' parent or grandparent (Claude Code,
directly or through its shell) is an ancestor of the hook too.
