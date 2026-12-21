# Code-XR Agent Kit

The Code-XR analysis inside AI agent chats and terminals, **without the VS Code
extension or the Code-XR IDE** (epic #1100, study:
[docs/agents/code-xr-in-agent-chats.md](../../docs/agents/code-xr-in-agent-chats.md)).

It is one Node program, `codexr`, built from the same core as the extension
and the IDE (`apps/vscode-extension/src/core`, which has no `vscode` import),
plus a Claude Code plugin that wraps it.

| Piece | Story | What it does |
|---|---|---|
| Headless host | K0 #1101 | `src/host/`: the core's `CodeXRHost` for a terminal (files under `~/.codexr`, prompts on the TTY, the system browser). Findings: [docs/k0-spike.md](docs/k0-spike.md) |
| `codexr` command | K1 #1102 | `analyze`, `serve`, `setup`, `status`, `open`, `mcp` (below) |
| Action tools | K2 #1103 | `analyze_project`, `refresh_analysis`, `open_scene`, `focus_file`, defined in the shared core (`core/agent-context/agentActions.ts`) next to the 15 read tools of #632 |
| Claude Code plugin | K3 #1104 | `plugin/`: the MCP server and one command, `/code-xr` (#1110). Installed locally, not published |
| In-chat city | K5 #1106 | `show_city` + the `ui://codexr/city` MCP App: an interactive isometric city drawn in the chat by clients that render MCP Apps |

## Build and run

From the repository root:

```bash
npm ci
npm run build --workspace=code-xr-agent-kit   # dist/codexr.js, dist/view/, dist/claude-plugin/
node apps/agent-kit/dist/codexr.js help
```

```text
codexr analyze [folder]   Analyse (deep by default), serve the XR scene, open it; serves until Ctrl+C
codexr serve [folder]     The same without opening the browser
codexr setup              Create the Python environment (asks first: ~50 MB from PyPI, once)
codexr status             Is a scene running for this project, and where
codexr open               Open the running scene
codexr mcp                MCP server on stdio (read tools + action tools + show_city); --read-only for the read tools only
```

The analysis needs Python 3.9+ and the Code-XR Python environment. Nothing is
downloaded without a yes: at a terminal `codexr` asks; through MCP,
`analyze_project` answers that the environment is missing and tells the agent
to ask the person, then to call it again with `setup_python: true`.

Servers bind to `127.0.0.1` unless `--lan` is given. Storage: `CODEXR_HOME`
(default `~/.codexr`), one folder per project under `projects/`.
`CODEXR_NO_BROWSER=1` never opens a browser (tests, CI).

## Claude Code plugin (local install)

`npm run build` stages the plugin in `dist/claude-plugin/` (the bundle, the
scene templates, the Python backend: about 10 MB) and a local marketplace in
`dist/.claude-plugin/marketplace.json`.

```bash
claude --plugin-dir apps/agent-kit/dist/claude-plugin      # one session
# or, to keep it installed:
claude plugin marketplace add ./apps/agent-kit/dist
claude plugin install code-xr@code-xr-local
```

**For now `/code-xr` is only the launcher (Adrián, 2026-12-21, #1120):** the
plugin's MCP server offers just `analyze_project` and `open_scene`, whose
answers give the scene's URL and nothing about the code. The data tools
(metrics, briefing, file risk, `show_city`) are paused by one switch,
`core/agent-context/agentDataTools.ts`, not deleted; `CODEXR_AGENT_DATA_TOOLS=1`
turns them on for one process. The rest of this README describes them as
they are when the switch is off.

Then, in a chat working in a Git repository, type **`/code-xr`**: it does
what the Code-XR IDE does when a project opens (a deep XR analysis of the
whole project) and opens the scene in the browser; run again, it reopens the
running scene. Outside a repository it says so and does nothing. The agent
can still use the MCP tools when asked ("which file is riskiest?"). The plugin
has deliberately only this command (Adrián, 2026-12-21): more are added when
they prove necessary. Its MCP server follows `CLAUDE_PROJECT_DIR`.

**Where the city shows.** MCP Apps render in Claude Desktop (local servers
too), claude.ai (remote HTTPS servers only), VS Code Copilot Chat, Goose and
others. Claude Code in a terminal does not render them yet
(anthropics/claude-code#116997): there `show_city` answers in text and offers
the full scene in the browser. Codex and the Gemini CLI are text-only.

## Other MCP clients

Any client that starts a stdio server can use it:

```json
{ "mcpServers": { "code-xr": { "command": "node", "args": ["/path/to/apps/agent-kit/dist/codexr.js", "mcp", "--root", "/path/to/project"] } } }
```

## Tests

```bash
npm test --workspace=code-xr-agent-kit    # typecheck, lint, build, unit + stdio MCP tests
CODEXR_KIT_E2E=1 CODEXR_HOME=~/.codexr node --test apps/agent-kit/test/mcp.test.cjs   # + a real analysis
```

`test/cityView.test.cjs` renders the city with the official MCP Apps host
bridge (`AppBridge`, vendored in `test/vendor/`) in headless Chromium, clicks a
building and checks every message the view sends to the host. It skips where
no Chromium is installed; the `harnesses` CI job runs it for real.

## Layout

```
src/main.ts            the command
src/cli/args.ts        argv parsing (pure)
src/host/              headless CodeXRHost, paths
src/runtime/           KitRuntime: the AgentActions over the core (analysis queue, scene, focus)
src/mcp/               the MCP server: core tools + show_city + the view resource
src/view/              the city view (Canvas2D, no network) and its HTML template
plugin/                Claude Code plugin sources
scripts/stagePlugin.cjs  stages dist/claude-plugin
vendor/ext-apps/       @modelcontextprotocol/ext-apps 2.2.0 App SDK (MIT), bundled into the view
spike/                 the K0 spike, kept as the record of the first headless run
```

Third-party code: [THIRD_PARTY.md](THIRD_PARTY.md).
