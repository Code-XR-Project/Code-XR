# Code-XR context for AI agents (MCP)

Story #632 (epic #617). AI agents (Copilot agent mode in VS Code, Claude Code,
Codex, Gemini CLI in the Code-XR IDE) can ask Code-XR for the project's
measurements and predictions through the **Model Context Protocol**, so they
reason with the same context the person sees in XR: they are extra careful in
a file with a forecast storm, inside a dependency cycle, or one that took part
in an unusual burst of history.

One implementation serves both hosts:

| Piece | Where | What |
|---|---|---|
| Queries | `apps/vscode-extension/src/core/agent-context/analysisQueries.ts` (+ `analysisFiles.ts`, `metricReports.ts`, `riskReports.ts`, `queryArgs.ts`) | One definition per tool: name, description, JSON Schema, `run(args, analysisDir, sources)`. vscode-free, erasable TypeScript. |
| Live state | `core/agent-context/analysisState.ts` | The state file a host rewrites when an analysis opens, refreshes or closes (IDE design O22, #524), the answer preamble and the staleness warning. |
| MCP server | `core/agent-context/codexrMcpServer.ts`, `mcpProtocol.ts`, `mcpStdioTransport.ts` | A dependency-free MCP server (JSON-RPC 2.0: `initialize`, `ping`, `tools/list`, `tools/call`), newline-delimited JSON over stdio. |
| Stdio entry | `src/app/mcp/codexrMcpMain.ts` → `dist/codexr-mcp.js` | Its own webpack bundle (~85 KB, no vscode, no third-party code). |
| VS Code registration | `src/features/ai-agents/services/codexrMcpProvider.ts`, `contributes.mcpServerDefinitionProviders` | Offers "Code-XR" to the agents of the window, one server per workspace folder. |
| Session picker | `core/agent-context/sessionStatePicker.ts` | Which open analysis a folder's server reads. |

## The tools

Every answer starts with `[Code-XR analysis from 14:02; up to date]` (age of
the analysis and, when the host gives a state file, whether a refresh is
pending). A call about one file that was edited after the analysis measured it
adds `Warning: <file> changed at …, after this analysis`. Paths may be
relative to the project root, relative to the analysed folder, or absolute.

| Tool | Arguments | Answers |
|---|---|---|
| `get_analysis_status` | none | Which parts exist yet (metrics, dependency graph and smells, forecast, evolution movie and anomalies, per-function metrics). Call it first. |
| `get_project_briefing` | `limit` (default 8, max 30), `locale` (`en` default, `es`: the briefing in Spanish, paths untranslated) | **The one to call at the start of a session** (#646, [docs/briefing](../briefing/README.md)): the morning "what to look at today" list. Merges the forecast, the Knowledge layer, the smells and recent history anomalies into ranked items (files, cycles, the truck factor, history events); a file several analyses point at is one item with every reason. Names the analyses that are missing. |
| `get_file_risk` | `path` (required) | **The one to call before editing a file.** Joins the Code Forecast, architecture smells, metrics, per-function metrics (where measured) and history anomalies into a `HIGH / MEDIUM / LOW` level, "Be careful because" reasons, "Before editing" precautions and the facts behind them. |
| `get_file_story` | `path` (required) | Why a file is the way it is (#995, [building-talk](../building-talk/README.md)): its numbered facts (`F1`, `F2`…) from the analysis (size, complexity, the most complex functions where measured, maintainability, forecast, dependencies, smells, risk) and from its own Git log (`git log --follow`, up to 400 commits: age, last change, authors, bug-fix commits by the forecast's SZZ-style subject rule, renames, the last 90 days). The same dossier the buildings answer from in the XR scene. Reads Git, so it takes a moment on a long history. |
| `get_forecast` | `target` (`fix` default, or `change`), `path`, `limit` | Top files by bug-fix or change probability for the next window, with weather, the history features that drive each, and the back-test quality of both models against their naive baselines, plus a verdict on how far to trust the ranking. |
| `get_knowledge` | `filter` (`all` default, `orphaned`, `single-owner`), `path`, `limit` | The Knowledge layer of the forecast (#640): the truck factor, the authors (name, initials, files owned, active or not) and the files nobody active knows or only one active person knows, busiest first. `get_file_risk` adds *nobody active knows it* / *only one active person knows it (ask them to review)* from the same data. |
| `get_health_timeline` | `span` (default 6, max 20) | How the project's health moved (#654, [docs/forecast](../forecast/README.md#health-timeline-654)): the headline trend ("Truck factor went 3 -> 1 in the last 6 windows (worse)"), per-metric trends, one row per forecast window (truck factor active and all-time, orphaned and single-owner files, storms of the model of that time) and the evolution movie's unusual events placed on their window. |
| `get_architecture_smells` | `kind` (`cycle`, `hub`, `sdp-violation`), `path`, `limit` | The `architectureSmells` report of `dependency-graph.json` (#624): cycles with one concrete loop, hubs, Stable Dependencies Principle violations, ranked by severity. |
| `get_evolution_anomalies` | `path`, `kind`, `limit` | The `anomalies` of the last project-evolution manifest (#622): churn bursts, complexity spikes, file growth, file-count jumps, mass deletes/renames, with commit, date, z-score and the files responsible. |
| `get_metrics` | `path` | One file's metrics, or totals and averages for a folder / the project. |
| `get_hotspots` | `metric`, `path`, `limit` | Files ranked by a metric (default `maxComplexity`). |
| `get_dependencies` | `path`, `limit` | A file's dependencies and dependents, or the most connected files and cycles. |
| `get_evolution` | `path`, `metric` | A metric across the Git snapshots of the evolution movie. |
| `get_functions` | `path`, `metric`, `limit` | Per-function CCN/NLOC/parameters, where the host measures them (the IDE does; VS Code answers that it has none). |

All tools are annotated `readOnlyHint: true, destructiveHint: false,
idempotentHint: true, openWorldHint: false`.

### What each tool reads

Only what an analysis already wrote into its static folder:

| File | Written by | Read by |
|---|---|---|
| `data.json` | every analysis | metrics, hot spots, file risk, project briefing, status |
| `dependency-graph.json` (+ `architectureSmells`) | the dependency service, in the background once the analysis opens | dependencies, smells, file risk |
| `forecast/forecast.json` | the Forecast service, **when the person opens the Forecast mode** (not in the background) | forecast, file risk |
| `evolution/revision-N/manifest.json` (+ `dataN.json`) | the project-evolution service, in the background shortly after the analysis opens (Git repositories) | evolution, anomalies, file risk |

A missing part never fails `get_file_risk`: the briefing ends with
`Not available yet: …` naming what is missing and how to get it.

### Safety

The server is read-only by construction: it opens the state file and the
files above, nothing else. It never starts an analysis, never runs Git, never
writes a file and has **no network listener** (stdio only). The forecast is
deliberately not computed on demand: mining the history is the Forecast
mode's job, started by the person.

## Example prompts

- "Ask Code-XR for the project briefing: what should I look at today?"
- "Before editing `src/core/server/collaboration/roomSharedState.ts`, ask Code-XR for its risk."
- "I want to refactor `functionMetrics.ts`. Is it in a dependency cycle? What depends on it?"
- "Which files are most likely to need a bug fix next, and how reliable is that forecast?"
- "Show me the architecture smells under `core/export`."
- "What were the strangest moments in this project's history, and which files were involved?"
- "Find the three most complex files and tell me which of them is also forecast as a storm."

A useful standing instruction for an agent (e.g. in `AGENTS.md` /
`.github/copilot-instructions.md`): *"Before editing a file, call the Code-XR
`get_file_risk` tool with its path and follow its 'Before editing' advice."*

## VS Code

`registerCodexrMcpProvider` (called from `extension.ts`) feature-detects
`vscode.lm.registerMcpServerDefinitionProvider` and `vscode.McpStdioServerDefinition`
(VS Code 1.101+). The extension's `engines.vscode` floor is 1.98 and it compiles
against `@types/vscode` 1.98, which lacks those typings, so they are reached
through a local type; on an older VS Code nothing is registered and nothing
else changes. A registration error is logged, never thrown into activation.

For each workspace folder it offers a stdio server definition **"Code-XR"**
(`Code-XR (<folder>)` in a multi-root window), run by VS Code's own runtime as
plain Node (`process.execPath` with `ELECTRON_RUN_AS_NODE=1`, so no system Node
is needed):

```
<VS Code runtime> <extension>/dist/codexr-mcp.js --root <folder> --state <workspaceStorage>/agent-context/folder-<n>-<name>.json
```

The state file is rewritten (atomically) on every change of the analysis
session registry and on workspace-folder changes. `sessionStatePicker` picks,
for the folder, the widest live (`analyzing` / `monitoring`) **folder** analysis
whose target is the folder or inside it and whose static folder has a
`data.json`; `analyzing` is reported as `refresh pending`. A closed analysis
writes `analysisDir: null`, and every tool then answers that no analysis is
open. The state carries `targetRoot` (the analysed folder), so an analysis of
`apps/vscode-extension/src` still answers to `apps/vscode-extension/src/…`
paths.

In Copilot Chat: open agent mode, the tools picker lists "Code-XR" under MCP
servers (VS Code asks to trust it the first time it starts).

### In the editor: the risk lens (#637)

The same `get_file_risk` briefing is shown to the person on line 1 of every analysed file, as a CodeLens (forecast weather, cycle / hub, unusual history, with "Show in XR" and "Ask agent about this risk"). Details: [../editor/risk-lens.md](../editor/risk-lens.md).

## Running it by hand / other clients

```
node apps/vscode-extension/dist/codexr-mcp.js --root <project> --analysis <analysis static folder>
```

`--state <file>` instead of (or beside) `--analysis` makes the folder follow
the host. For Claude Code: `claude mcp add code-xr -- node <…>/dist/codexr-mcp.js --root "$PWD" --analysis <dir>`.

To build a real analysis folder without VS Code (used for the showcase):

```
cd apps/vscode-extension && npm run compile-tests && npm run compile
node test/manual/agent-context/buildDemoAnalysis.cjs --target "$PWD/src" --out /tmp/codexr-demo
node test/manual/buildEvolutionAnomalyShowcase.cjs --repo ../.. --out /tmp/codexr-demo --frames 24
node dist/codexr-mcp.js --root ../.. --analysis /tmp/codexr-demo
```

### Interoperability

The protocol is implemented in-tree (about 300 lines) rather than taken from
`@modelcontextprotocol/sdk`, which is not in the extension's dependency tree
and would bring the SDK and zod into the VSIX. It speaks the protocol's
versions `2025-11-25`, `2025-06-18` (default), `2025-03-26` and `2024-11-05`.
Verified with the official SDK client (`Client` + `StdioClientTransport`,
SDK 1.32, the IDE's) driving `dist/codexr-mcp.js` over stdio: connect,
`tools/list`, every tool call.

## The IDE (branch `ide`)

Since #641 the IDE has no query code of its own; its MCP server and its
built-in agent read the same core as the extension:

- `apps/ide/src/main/agents/tools/analysisQueries.ts` only re-exports
  `@codexr/core/agent-context/analysisQueries`, `.../analysisFiles` and
  `.../metricReports`; `analysisState.ts` re-exports
  `@codexr/core/agent-context/analysisState` (the IDE keeps omitting
  `targetRoot`: the analysed folder comes from `data.json`).
- `apps/ide/src/codexrMcp/server.ts` re-exports `createCodexrMcpServer` (the
  dependency-free server, which maps project-relative paths and the schemas'
  `enum`/`required`), and `index.ts` connects it to `createStdioTransport`.
  The MCP SDK is no longer used by the server; the IDE's test still uses the
  SDK's client and `InMemoryTransport` against it, as an interoperability
  proof (`apps/ide/test/codexrMcp.test.ts`).
- The built-in agent's tools come from `ANALYSIS_QUERIES`, so it offers
  `get_file_risk`, `get_forecast`, `get_architecture_smells` and
  `get_evolution_anomalies` too (`READ_TOOLS` in `agentProfiles.ts`).
  `get_knowledge` (#640) arrived the same way, with no IDE change: stored
  profiles are offered it once by the same migration.
  Profiles saved before #641 list the six older tools explicitly; on first
  read they are given the four new ones once (`withNewAnalysisTools`, the
  offered set is remembered under `agents.profiles.analysisTools`, so a tool
  the person later removes is not added back).
- The risk lens in Monaco is described in `docs/editor/risk-lens.md`
  ("The IDE").

Acceptance: `acceptance/scenarios/ide/ideAgentContext.scenario.mjs`
(`ide-agent-context`) starts `out/codexrMcp/index.cjs` with the command the
IDE hands every chat, on the IDE's own analysis folder of a long-history
project, and checks the tools list and the answers of the four new tools;
then it drives the lens in the real IDE window.

## Manual test guide

1. VS Code ≥ 1.101 with Copilot Chat. Open this repository, F5 "Run CodeXR
   Extension".
2. Before any analysis: Copilot agent mode → tools picker shows **Code-XR**
   with 12 tools. Ask "Ask Code-XR what the analysis holds" → it answers that
   no analysis is open.
3. Run an XR analysis of `apps/vscode-extension/src` (or the whole folder).
   Without restarting the chat, ask again → metrics are available; a few
   seconds later the dependency graph and smells too.
4. In the scene, open the **Forecast** mode once. Ask "Which files are most
   likely to need a bug fix next?" → `get_forecast` with the back-test line.
5. Ask "Before editing `core/server/collaboration/roomSharedState.ts`, ask
   Code-XR for its risk" → a `get_file_risk` briefing with a level, reasons
   and "Before editing" advice. Edit and save the file, ask again → the
   staleness warning appears until the analysis refreshes.
6. Ask "Ask Code-XR for the project briefing" → `get_project_briefing`
   returns the ranked list (the same as the **Code-XR: Project Briefing**
   panel, docs/briefing/README.md).
   Ask "Is the project getting riskier?" → `get_health_timeline` with the
   trend and the table per window.
7. Close the analysis server → the tools answer "No Code-XR analysis is open".
8. VS Code < 1.101 (e.g. 1.98): the extension activates normally and no MCP
   server is offered.

## Using it without VS Code or the IDE

A study of how to bring this server, and the scene itself, into Claude Code, Codex and other agent tools without the extension or the IDE: [code-xr-in-agent-chats.md](code-xr-in-agent-chats.md).

Implemented as the **Agent Kit** (`apps/agent-kit/`, epic #1100): `codexr mcp`
serves the read tools above plus four action tools defined in the shared core
(`core/agent-context/agentActions.ts`: `analyze_project`, `refresh_analysis`,
`open_scene`, `focus_file`, all `readOnlyHint: false`) and `show_city`, whose
result is drawn in the chat as an MCP App (`ui://codexr/city`) by clients that
render them. The extension and the IDE servers do not register the action
tools yet: there the person starts the analysis from the host itself.

**Paused (Adrián, 2026-12-21, #1120).** For now Code-XR gives agents no
analysis data: the switch in `core/agent-context/agentDataTools.ts` makes
every host offer only the launcher. The VS Code extension registers no MCP
server, and the Agent Kit's `/code-xr` only analyses and opens the scene. The
code and tests above stay; set the switch to false (or
`CODEXR_AGENT_DATA_TOOLS=1` for one process) to bring the tools back.

**Lifted for three kinds of data (Adrián, 2026-12-23, #1215).** The
experiments of 2026-12-22/23 (88 runs) found three kinds of data an agent
cannot work out from the code and that changed what it did. While the rest
stays paused, every host offers their tools, each kind chosen by the person
in its settings (`agentData.*` of packages/user-preferences: VS Code
`codeXR.agentData.*`, the IDE's Settings > AI Data, the Claude Code plugin's
`/config` rows `claudeSeesSelection`, `claudeSeesTurns`, `claudeSeesMetrics`,
all on by default):

| Kind | Tools | Source |
|---|---|---|
| `sceneSelection` | `get_scene_selection` | `<analysis>/scene-selection.json`, written by the analysis server when a page of this computer sends `scene-selection` (a pinned building, floor, card or graph node; never a guest's click) |
| `agentTurns` | `get_agent_turns` | `<analysis>/agent-flow/agent-flow.json`: the files each turn created, edited, moved or deleted, lines, functions, complexity, tests. Answered as a starting point, not a review |
| `metrics` | `get_hotspots`, `get_metrics`, and `get_functions` in the IDE (the only host that measures functions) | `data.json` (and the IDE's per-function snapshot) |

Hosts hand the kinds to the server as `CODEXR_AGENT_DATA` (comma list, `none`
for none); the Agent Kit also refuses a tool whose kind was turned off with
`/code-xr config` after the chat started. Answers are compact text: on the
same real answers JSON cost about 44% more tokens for the turns and 17% more
for a selection (`AGENT_DATA_FORMAT` in `agentDataReports.ts`). Without the launch
actions (VS Code) the server's instructions name only the data tools.
