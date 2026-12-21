# Agent Flow: MCP servers as planets (#601)

Every MCP (Model Context Protocol) server the agent had loaded shows as a
planet in the sky behind the city. When the agent or one of its sub-agents
calls a tool of a server, its UFO opens a telecommunication link to that
planet.

## The planets

Eight procedural models, one per body of the solar system except the Earth
(the city stands on it), plus the Moon. No image assets: each surface is
painted once into an equirectangular canvas from 3-D value noise sampled on
the sphere (no seam at the date line, no pinch at the poles) with a seeded
generator, so every run looks the same. Runtime part `planets.js`.

| Order | Body | What makes it recognisable |
|---|---|---|
| 1 | Jupiter | belts and zones, the Great Red Spot |
| 2 | Saturn | pale bands, rings with the Cassini division and the Encke gap, 27 degree tilt |
| 3 | Mars | rust terrain, dark albedo marks, polar caps, Valles Marineris |
| 4 | Neptune | deep blue, the Great Dark Spot, white cirrus streaks, thin atmosphere |
| 5 | Venus | sheared cloud deck, atmosphere |
| 6 | Uranus | pale cyan, thin dark rings almost vertical (98 degree tilt) |
| 7 | Mercury | dense small craters, smooth plains |
| 8 | Moon | maria, highlands, the rayed crater Tycho |

Servers take the bodies in this order (the most recognisable first) in the
order they were first seen. A ninth server and on reuse the bodies repainted
with another seed and a shifted tint (`planetForIndex`). Each planet turns
slowly; reduced motion stops it.

Shots: `/mnt/project-files/agent-flow/mcp-planets/models/` (models) and
`.../scene/` (in the scene) in the project files.

## Where they are

`skyLayers.js` has a third band: `SKY.planetLift` (0.72 m over the skyline),
above the legend cards (`legendLift` 0.3 m). The planets stand in a row
behind the city's back edge (`MCP_SKY.z`, -1.55 m), alternately a little
higher and lower. Each carries a name plate above it ("MCP SERVER" and the
server's readable name), turned to the viewer.
`mcpServerLabel` drops Claude Code's prefixes: `plugin_pdf-viewer_pdf` reads
"pdf (pdf-viewer)", `claude_ai_Google_Drive` reads "Google Drive".

### Only the servers the agent calls (#1112)

With every connector and plugin loaded a session easily has 30 MCP servers,
and a planet per server piled 30 bodies and plates into one band. So:

- **A planet only for a called server.** Slots go to the servers called
  anywhere in the session, in order of first call (`calledServerOrder`), and
  bodies follow that slot order (Jupiter first). A planet keeps its place
  while the session plays.
- **It rises at the first call** (`mcpFirstCalls`), not when the server is
  loaded; seeking back before that call hides it again.
- **The rest fold into one idle cluster**: a huddle of small grey moons in
  the last slot of the row, with one plate, `MCP SERVERS / 27 idle of 31`:
  the servers loaded (`since`) and not called yet at the playhead
  (`idleServersAt`). It shrinks as servers get their first call and goes
  away when none is idle. Its card (station `planet:idle`) gives loaded,
  called so far, idle and the first idle names.
- **More than seven called servers** wrap into a second row, 0.42 m higher
  and 0.3 m further back (`MCP_ROW`).
- A live session that calls a new server rebuilds the sky (the signature is
  the called servers), keeping the planets already up at their size.

Stations, plates and links stay keyed by the server's dataset index
(`planet:<index>`, `planet-plate:<index>`, `mcpSky.byServer`), so the
Director camera and the step's `mcp` field need no mapping.

Hover or click a planet: the station legend shows the server, its body, its
calls up to the playhead (of its total), the tools used, the last tool, how
many agents called it and when it was loaded (`planetCardModel`).
The card stands right over the planet's name plate (`planetCardSpot`), out of
the legend band: down in the band it sat in front of the other planets. A live
session refreshes the servers' totals without rebuilding the sky (#604).

## An MCP call

A step of kind `mcp` (it used to be `fetch`):

- the worker wears the **`mcp` skin**: magenta (`COLORS.mcp`, `#e879f9`) hull
  and ring, and a satellite dish on a mast whose feed horn blinks; the dish
  turns to the planet it calls;
- its UFO flies to a relay point under and left of the planet, over the back
  of the city (`mcpRelaySpot`), so the step label over it does not cover the
  link;
- once it arrives the link opens: a dashed arc from the dish to the planet,
  signal rings climbing it and widening (the request), small data cubes
  falling back (the answer), and the planet answers with a pulsing ring and
  a slight swell.

It works the same for the main agent and for any sub-agent; two agents
calling at once get two links. Which planets stand and which links are open
is a pure function of the playhead (`syncMcpSky`), so seek and play agree;
the waves themselves are transient. The timeline legend has an `mcp` swatch.

## Where the data comes from

Shared core, `src/core/agent-flow/mcpServers.ts` (both hosts):

- **Claude Code transcripts**: tool names `mcp__<server>__<tool>` (the server
  ends at the first `__`); the loaded servers come from the transcript's
  attachments `mcp_instructions_delta` (servers with instructions) and
  `deferred_tools_delta` (every deferred MCP tool), plus any server called.
  A sub-agent's own transcript does not re-announce them.
- **Codex rollouts**: `mcp_tool_call_begin` events carry `{ server, tool }`
  for the call with the same `call_id`; a function name `<server>__<tool>`
  is read the same way.
- **Code-XR IDE (ACP)**: Claude Code names the tool in
  `_meta.claudeCode.toolName`; a host may also send the servers it started the
  agent with as an `mcp-servers` session event.

The trace carries `{ type: 'mcp-servers', servers }` events and `mcp` on a
step event; the dataset adds `mcpServers` (`name`, `label`, `since`, `calls`,
`tools`) and, per MCP step, `mcp` (server index) and `mcpTool`. Two
spellings of one server (`plugin:a:b` in a status list, `plugin_a_b` in tool
names) are one planet (`mcpServerKey`).

## Tests

- `test/analysis/agentFlowMcp.test.cjs`: parsing, the three sources, the builder.
- `test/analysis/agentFlowRuntime.test.cjs`: bodies, normalisation, skin, sky layout, first calls and the idle cluster (#1112).
- Agent Flow harness, MCP section: `test/manual/agent-flow/mcp-dataset.json`
  (`node test/manual/agent-flow/sampleSession.cjs --mcp`), open the harness with
  `?dataset=mcp-dataset.json`.
