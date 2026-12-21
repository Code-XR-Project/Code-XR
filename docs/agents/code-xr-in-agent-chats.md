# Code-XR inside agent chats: feasibility study

Status: study approved on 2026-12-20 (section 8); implementation tracked in the Agent Kit epic.

## 1. The question

Can a person who works with an AI agent (Claude Code in the terminal, the
Claude desktop app, claude.ai, Codex, Gemini or Antigravity CLI) ask that
agent for the Code-XR analysis of the code they are discussing and **see it
right there**, without installing the VS Code extension or the Code-XR IDE?
In other words: can Code-XR become an app *of those tools*, so it is even
more integrated with the way the person already works?

Short answer: **yes, with one honest limit.** Every one of those tools can
run Code-XR and talk to it today through the Model Context Protocol (MCP).
Whether the *picture* appears inside the chat depends on the tool:

| Where the person chats | Can the analysis appear inside the chat? | Best way to show it |
|---|---|---|
| Claude desktop app, chat tab | Yes: MCP Apps render, also for local stdio servers | Inline MCP App view |
| Claude desktop app, Code tab | Not as an MCP App; it has a built-in Browser pane that opens `localhost` | Local scene server shown in the Browser pane |
| claude.ai (web) | MCP Apps render, but only from a publicly reachable HTTPS server | Static export or a remote connector (later) |
| Claude Code in a terminal | No: it calls MCP tools as text and hides `ui://` views | Text answers + scene opened in the system browser / headset |
| VS Code Copilot, Goose, M365 Copilot, Postman, MCPJam | Yes: MCP Apps render | Inline MCP App view |
| Codex (CLI / app / VS Code), Gemini / Antigravity CLI | No MCP Apps rendering documented | Text answers + scene in the browser |

The recommended design (section 5) is one **Code-XR Agent Kit**: a headless
`codexr` command and an extended Code-XR MCP server, packaged as a Claude
Code plugin (and, from the same files, a Codex plugin, a Gemini/Antigravity
extension and a Claude Desktop bundle). It always answers in text, shows the
analysis inline where the client can render MCP Apps, and otherwise opens the
same scene the extension serves, in the browser pane, the browser or the
headset.

## 2. What Code-XR already has

The study starts from what is in the repository (branch
`experimental/night-11dic`), because most of the hard parts exist:

| Building block | Where | Why it matters here |
|---|---|---|
| A vscode-free core | `apps/vscode-extension/src/core/` (363 TypeScript files, **0** import `vscode`) | The analysis, the Python runner, the scene servers, history and forecast already run outside VS Code. |
| The host seam | `core/host/codeXRHost.ts` (`getHost()`), implemented by the extension (`app/host/vscodeHost.ts`) and the IDE (`apps/ide/src/sidecar/tauriHost.ts`) | A third, headless host (terminal) is an implementation of the same interface, not a fork. |
| The Code-XR MCP server (#632) | `core/agent-context/codexrMcpServer.ts`, entry `src/app/mcp/codexrMcpMain.ts` → `dist/codexr-mcp.js` | Dependency-free stdio server (~85 KB), 14 read-only tools (`get_project_briefing`, `get_file_risk`, `get_forecast`, …). Already documented for `claude mcp add` in [code-xr-mcp.md](code-xr-mcp.md). |
| A headless analysis builder | `test/manual/agent-context/buildDemoAnalysis.cjs` | Proof that `data.json`, `dependency-graph.json` + smells and the forecast can be produced from a plain Node process and the Python backend, with no editor. |
| The Python backend | `backend/src/` (~0.5 MB) | Metrics for 28 languages; the CLI needs it exactly like the hosts do. |
| Scene templates and runtimes | `apps/vscode-extension/templates/` (~4 MB) | The XR scene, LivePanel and guide pages the servers serve. |
| Static export | `core/export/` | A self-contained folder with `index.html` (what the website's dashboards are). The answer for places that cannot reach the person's `localhost`. |
| Shared packages | `packages/connectors`, `mcp-config`, `user-preferences`, `experiment-mode` | Pattern for plain-JS shared code; `packages/core` and `packages/xr-scenes` are still planned ([packages/README.md](../../packages/README.md)). |

What is **missing** for the goal:

1. A headless host (`CodeXRHost` for a terminal: logging notifier, file-based
   key/value store, no UI) and a command to *start* an analysis and a scene
   server without an editor. Today only the extension and the IDE start one.
2. MCP tools that **act** (start an analysis, open the scene, focus a file),
   next to the read-only ones. The #632 server deliberately never starts
   anything.
3. A view that fits inside a chat (an MCP App), plus packaging for each tool.

## 3. The landscape (December 2026)

### 3.1 MCP Apps

MCP Apps is the first official MCP extension (`io.modelcontextprotocol/ui`,
announced 2026-01-26). A tool declares `_meta.ui.resourceUri` pointing to a
`ui://` resource whose content is HTML (`text/html;profile=mcp-app`); the
host renders it in a **sandboxed iframe** and talks to it with JSON-RPC over
`postMessage`. From the view the app can call server tools
(`callServerTool` / `tools/call`), send a message to the chat (`ui/message`),
update what the model sees (`ui/update-model-context`) and ask to open a link
(`ui/open-link`). The SDK is `@modelcontextprotocol/ext-apps`.

Limits that matter for a 3D scene:

- Default CSP is `default-src 'none'`, scripts only inline or same origin,
  **`connect-src 'none'`**. The server may request `resourceDomains`,
  `connectDomains`, `frameDomains` and `permissions` (camera, microphone,
  geolocation, clipboard) in `_meta.ui.csp`; these are requests the host may
  narrow. Nothing in the spec or the hosts' docs grants `xr-spatial-tracking`,
  so **immersive WebXR inside the chat should be assumed impossible**; WebGL
  (desktop 3D) works, as the official three.js, CesiumJS globe and ShaderToy
  examples show.
- The host chooses the size (`containerDimensions`); the view may ask for
  another display mode (`ui/request-display-mode`, e.g. fullscreen).
- Claude asks the person for permission before displaying an app.

Clients that render MCP Apps (official overview): Claude (web), Claude
Desktop, VS Code GitHub Copilot, Microsoft 365 Copilot, Goose, Postman,
MCPJam and Archestra.AI. Claude Desktop renders them for **local** servers
configured in `claude_desktop_config.json`; claude.ai needs a publicly
reachable server, since a `localhost` address is not reachable from it.

**Claude Code does not render MCP Apps**, neither in the terminal nor in cloud
sessions: it does not advertise the UI extension, calls the tool as text and
hides `ui://` resources. The feature request is open
([anthropics/claude-code#116997](https://github.com/anthropics/claude-code/issues/116997),
filed 2026-12-14, a re-file of an earlier one closed as stale). Codex and the
Gemini/Antigravity CLIs are text-only for MCP Apps as well.

### 3.2 Claude Code: plugins and the desktop Browser pane

A Claude Code **plugin** (`.claude-plugin/plugin.json`) can bundle skills,
slash commands, sub-agents, hooks, MCP servers (`.mcp.json`, with
`${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}` and `${CLAUDE_PROJECT_DIR}`),
LSP servers, output styles, monitors (experimental) and executables in `bin/`
that are put on the Bash `PATH`. `userConfig` declares typed options the
person fills in at install time. Plugins are distributed through
marketplaces (any Git repository) and can be submitted to Anthropic's
directory.

The **Claude Code desktop app** has a built-in Browser pane: Claude can start a
dev server, configured in `.claude/launch.json`, and open it in the pane to
verify its changes. `localhost` addresses open directly. It is not available
in SSH sessions. This is the closest thing to "the analysis inside the chat"
for Claude Code today, and it uses the scene server Code-XR already has.

### 3.3 Other agent CLIs

- **Codex** has plugins (since March 2026) that bundle skills, MCP servers and
  app connectors, working across the Codex app, CLI and VS Code extension.
- **Gemini CLI** extensions (`gemini-extension.json`) bundle MCP servers, a
  context file (`GEMINI.md`), custom commands (`commands/*.toml`), hooks,
  skills and settings. For unpaid and Google One users Gemini CLI was replaced
  by **Antigravity CLI** on 2026-06-18; the extension format is the migration
  path.
- All three run MCP stdio servers, so the same `codexr-mcp` binary serves them.

## 4. Options

| | Option | What the person gets | Works in | Effort | Main risk |
|---|---|---|---|---|---|
| A | **MCP tools only** (today's #632 server) | Text answers from an analysis that *already exists* | Every client | Done | Needs the extension or the IDE to have run an analysis first |
| B | **Headless `codexr` CLI + local scene server** | `codexr analyze`, `codexr open`: the real XR scene in the browser, the desktop Browser pane or the headset | Every client with a local shell | Medium | Python venv bootstrap and ports without an editor |
| C | **MCP action tools** on top of A+B (`analyze_project`, `open_scene`, `focus_file`, `refresh_analysis`) | The agent starts and drives the analysis from the chat | Every client | Small once B exists | Consent: these start processes and listeners |
| D | **MCP App view** (`ui://codexr/city`) | A compact interactive 3D city / dependency view *inside the chat*, with "Open in XR" | Claude Desktop chat, VS Code Copilot, Goose, claude.ai (remote) | Medium-large | CSP and size limits; no WebXR in the iframe |
| E | **Static export / artifact** | A self-contained HTML of the analysis, publishable as a page | claude.ai, cloud sessions, sharing | Small | No live refresh; no access to the person's machine |
| F | **Terminal-native rendering** (ASCII treemap, sixel / kitty images) | A picture in the terminal itself | Terminals that support it | Small-medium | Low value: no interaction, no 3D, uneven terminal support |
| G | **Packaging**: Claude Code plugin, Codex plugin, Gemini/Antigravity extension, Claude Desktop `.mcpb` | One install command per tool | Each tool | Small per tool | Keeping manifests in sync |

A on its own does not meet the goal (it needs the extension or the IDE). F is
a gimmick next to the XR scene. E is useful only where the person's machine
is not reachable. B + C + D packaged with G meets the goal everywhere and
degrades gracefully.

## 5. Recommendation

Build the **Code-XR Agent Kit** = B + C + D, packaged with G, in that order.
The analysis is always reachable as text; the picture appears at the best
place the client allows:

```
1. Inline MCP App view            (Claude Desktop chat, VS Code Copilot, Goose)
2. Claude Code desktop Browser pane (localhost scene, via .claude/launch.json or open_scene)
3. System browser                 (terminal Claude Code, Codex, Gemini/Antigravity)
4. Headset                        (LAN HTTPS URL + QR, the existing servers)
5. Static export                  (claude.ai and cloud sessions that cannot reach localhost)
```

Why this order: B and C are what make Code-XR independent of the extension
and the IDE, and they work in *every* agent today; D is the "app inside the
chat" experience, but only some clients render it and it is the riskiest
part, so it comes after a solid base. Packaging is cheap and is where the
"one command to install" feeling comes from.

### 5.1 Architecture

```
            Claude Code / Codex / Gemini / Claude Desktop / Copilot
                         |  MCP (stdio)            | skills, /codexr:* commands
                         v                         v
   +----------------------------------------------------------------+
   |  codexr (headless host, Node)                                  |
   |   - mcp      : the #632 read tools + new action tools + ui://   |
   |   - analyze  : AnalysisOrchestrator via a HeadlessHost          |
   |   - serve/open: existing scene servers (HTTP/HTTPS, WebSocket)   |
   |   - export   : core/export static folder                        |
   +----------------------------------------------------------------+
        | Python backend (venv managed      | templates/ (scene, LivePanel)
        |  like the IDE does)               v
        v                         browser / Browser pane / headset / MCP App
   data.json, dependency-graph.json, forecast/, evolution/  (same files as today)
```

- **No new analysis code.** The CLI is a third host of the same core, so the
  product rule "every feature in the IDE and the extension, with shared code"
  still holds: the kit adds a host, it does not fork logic. The analysis
  folder format, the MCP queries and the scene are identical, so an analysis
  started from the terminal can also be opened by the extension or the IDE.
- **Bundling, not extraction.** Like `dist/codexr-mcp.js` today, the CLI is
  its own webpack entry that bundles from `apps/vscode-extension/src/core`.
  Extracting `packages/core` is still worth doing but is not a prerequisite;
  the kit can live in a new workspace `packages/agent-kit` (manifests,
  skills, the MCP App view) whose build pulls the core entry.
- **The MCP App view** (`ui://codexr/city`) is a small bundle inlined into
  the resource (no CDN, so the default CSP holds): a WebGL treemap/city of the
  current `data.json` (and the dependency graph), hover for metrics, click a
  building to call `get_file_risk` and post it to the chat with
  `ui/message`, plus an "Open in XR" button (`ui/open-link` to the local
  scene). The data travels in the tool result (`structuredContent`), not via
  `connect-src` to localhost, so no network grant is requested. The full
  A-Frame/BabiaXR scene stays in the browser and the headset; the in-chat
  view is a lighter sibling, not a copy of it.

### 5.2 Safety and project principles

- **Consent.** The #632 tools stay read-only. Action tools are separate,
  annotated `readOnlyHint: false`, and every client asks the person before
  running them; `open_scene` binds to `127.0.0.1` by default, LAN/headset
  access stays the explicit opt-in it is today, and tunnels are never started
  from the agent.
- **No downloads without consent.** The Python venv is created on first
  `codexr analyze` after an explicit prompt (or `--yes`), mirroring the
  IDE's decision; nothing is fetched at install.
- **No telemetry**, no network listener for the MCP server itself (stdio).
- Hooks (e.g. refresh the analysis after the agent edits files) are optional
  and off by default: a hook that runs on every edit costs time in every
  turn.

## 6. Plan

Proposed epic "Code-XR inside agent chats (Agent Kit)" with these stories.
Every story has acceptance criteria for the hosts it touches; the extension
and the IDE keep working unchanged.

| # | Story | Acceptance criteria (short) | Size |
|---|---|---|---|
| K0 | Spike: headless analysis + scene from a terminal | One script runs an XR analysis of a folder through `AnalysisOrchestrator` with a stub host and serves the scene on `127.0.0.1`; findings written down | S |
| K1 | `HeadlessHost` and the `codexr` command | `codexr analyze <dir>`, `codexr serve`, `codexr open`, `codexr status`, `codexr export`, `codexr mcp`; Linux, Windows, macOS; venv created only after consent; unit tests for the host | M |
| K2 | MCP action tools | `analyze_project`, `refresh_analysis`, `open_scene` (returns the URL and opens the browser unless told not to), `focus_file` (flies the scene to a file); read tools unchanged; tests with the official SDK client | S |
| K3 | Claude Code plugin (local install) | `.claude-plugin/plugin.json` with the MCP server, skills ("before editing ask Code-XR for the file risk", "show me the project in Code-XR"), `/codexr:analyze`, `/codexr:open`, `/codexr:briefing`; `bin/codexr` on PATH; `claude plugin validate` passes; installed from the repository folder, no published marketplace (decision 2026-12-20) | S |
| K4 | Claude Code desktop Browser pane | `open_scene` works inside the Code tab (documented `.claude/launch.json` entry); verified by hand | S |
| K5 | MCP App view | `ui://codexr/city` renders in Claude Desktop chat and VS Code Copilot; hover, click → risk in the chat, "Open in XR"; inline bundle, no CSP grants; text fallback unchanged in Claude Code | M-L |
| K6 | Other tools' packaging | Codex plugin, Gemini/Antigravity extension (`gemini-extension.json` + `GEMINI.md` + commands), Claude Desktop `.mcpb`; one smoke test per manifest | S |
| K7 | Cloud and web path | `codexr export` + publish flow for claude.ai and cloud sessions; documented limits | S |
| K8 | TFM evaluation hook | The experiment mode (#1024) can run a task "with the analysis in the chat" as a condition | S |

Order: K0 → K1 → K2 → K3 → K4 (first usable release, all text clients and
Claude desktop's Browser pane) → K5 → K6 → K7 → K8. K5 is the one to
re-evaluate if Claude Code ships MCP Apps rendering (#116997): it would then
light up in Claude Code too, for free.

## 7. Risks and open questions

1. **Claude Code may never render MCP Apps in a terminal.** Mitigation: the
   design never depends on it; the Browser pane and the system browser cover
   Claude Code.
2. **Python environment without an editor.** The extension and the IDE
   manage the venv; the CLI must do the same on three OSs. K0 should measure
   first-run time.
3. **Ports and certificates.** The headset needs HTTPS on the LAN; the
   existing certificate manager is reused, but a CLI started by an agent must
   not open LAN access by itself.
4. **MCP App size.** A city view with thousands of files in one tool result
   may be too big; the view should request detail with `callServerTool`
   (paging) instead of receiving everything.
5. **Spec churn.** MCP Apps moved fast in 2026 (deprecated flat
   `ui/resourceUri` key, new display modes); pin `@modelcontextprotocol/ext-apps`
   and test against the official client matrix.

## 8. Decisions (Adrián, 2026-12-20)

- **The epic is approved.**
- **Code location: `apps/agent-kit/`.** The kit is a third host of the core,
  next to the extension and the IDE, so it is an app, not a shared package.
  What both other hosts also need (the MCP action tools) goes in the shared
  core (`core/agent-context/`), so the extension and the IDE offer them too.
- **No marketplace publishing for now.** The Claude Code plugin is installed
  from the repository folder (`claude --plugin-dir`, or a local marketplace
  entry); K3 drops "install from the repo's marketplace".
- **The in-chat view (K5) is a TFM goal**, not a nice-to-have.

Later decision (Adrián, 2026-12-21, #1110): build the plugin progressively.
It starts with a **single command, `/code-xr`**, which in a chat working in a
Git repository opens the visualization as the IDE does by default; the
`analyze`, `open`, `briefing` and `city` commands and the skill of K3 were
removed. More commands are added only when they prove necessary.

## 9. Sources

- MCP Apps announcement: https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/
- MCP Apps overview and client list: https://modelcontextprotocol.io/extensions/apps/overview
- Claude docs, MCP Apps and quickstart: https://claude.com/docs/connectors/building/mcp-apps , https://claude.com/docs/connectors/building/mcp-apps/quickstart
- Claude Code feature request for MCP Apps: https://github.com/anthropics/claude-code/issues/116997
- MCP Apps guide (CSP fields, lifecycle; third party): https://ecorpit.com/mcp-apps-server-rendered-ui-extension-build-guide-2026/
- MCP Apps client support survey (third party, 2026-12-12): https://flaviocopes.com/ai-glossary/mcp-apps/
- Claude Code plugins reference: https://code.claude.com/docs/en/plugins-reference
- Claude Code desktop (Browser pane, `.claude/launch.json`): https://code.claude.com/docs/en/desktop , https://claude.com/blog/preview-review-and-merge-with-claude-code
- Codex plugins: https://thenewstack.io/openais-codex-gets-plugins/
- Gemini CLI extensions reference: https://geminicli.com/docs/extensions/reference/
- three.js MCP App example: https://archestra.ai/mcp-catalog/mcp__ext-apps__threejs-server
