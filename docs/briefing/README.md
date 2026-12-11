# Project briefing (#646)

One ranked morning list, "what to look at today", that merges the analyses
Code-XR already makes of a project:

| Source | Story | What the briefing takes from it |
|---|---|---|
| Code Forecast | #618, #626 | storm / rain / cloud files (bug-fix and change probability), whether the bug-fix model beat its naive baseline |
| Knowledge layer | #640 | orphaned files, files only one active person knows, the truck factor |
| Architecture smells | #624 | dependency cycles, hubs, Stable Dependencies Principle violations |
| Evolution anomalies | #622 | churn bursts, complexity spikes, file growth... in the project-evolution movie |
| Metrics | - | complexity, maintainability, size, **only as an amplifier** of a file another analysis flagged |

It is shown three ways, all from the same core:

- **VS Code**: the command **Code-XR: Project Briefing**
  (`codeXR.agents.showProjectBriefing`) opens a panel;
- **Agents**: the MCP / agent-context query **`get_project_briefing`**
  ([code-xr-mcp.md](../agents/code-xr-mcp.md)) returns the same list as text;
- **Code-XR IDE**: the same panel HTML (see "IDE port" below);
- **XR scene**: the **Briefing tour** walks the forecast city through the top
  items with a caption card per stop ([tour.md](tour.md)); the panel's
  **Tour in XR** starts it in the running scene.


## Where the code lives

| File | Role |
|---|---|
| `apps/vscode-extension/src/core/briefing/briefingModels.ts` | Types: the structural inputs (`BriefingInputs`: records, forecast, graph, movie, each optional), `BriefingItem`, `ProjectBriefing`. |
| `apps/vscode-extension/src/core/briefing/projectBriefing.ts` | `buildProjectBriefing(inputs, { limit, recentFrames })`: pure and deterministic. |
| `apps/vscode-extension/src/core/briefing/fileItems.ts` | The file items: every reason each analysis gives about a file, merged into one item per file. |
| `apps/vscode-extension/src/core/briefing/briefingLocale.ts` | N29: the catalogue of every user-facing string in English and Spanish (`BRIEFING_STRINGS`, `briefingStrings(locale)`, `briefingLocaleOf(tag)`); see "Languages" below. |
| `apps/vscode-extension/src/core/briefing/briefingShared.ts` | Shared helpers (paths, plurals, levels, labels of sources and XR modes). |
| `apps/vscode-extension/src/core/briefing/briefingText.ts` | `briefingText` (the `get_project_briefing` answer) and `briefingAgentPrompt` (a card's "Ask agent"). |
| `apps/vscode-extension/src/core/briefing/briefingPage.ts` | `briefingPageHtml(briefing, { nonce })`, the panel page for both hosts, and `isBriefingAction` to validate what it posts. |
| `apps/vscode-extension/src/core/agent-context/analysisQueries.ts` | The `get_project_briefing` query (reads with the agent-context readers). |
| `apps/vscode-extension/src/features/ai-agents/services/briefingPanel.ts` | The VS Code webview: picks the analysis, reads it, shows the page, maps its actions. |
| `apps/vscode-extension/src/features/ai-agents/commands/briefingCommands.ts` | The command registration. |

`core/briefing` imports only types from `core/forecast`, `core/dependencies`
and `core/history`; `core/agent-context` imports it (one direction, no
two-way folder pair). Every host reads an analysis with the agent-context
readers (`readRiskSources` in `core/agent-context/riskLens.ts`: `data.json`,
`dependency-graph.json`, `forecast/forecast.json`, the last evolution
manifest), the same files the risk lens and `get_file_risk` read, and hands
the result to `buildProjectBriefing`. Erasable TypeScript only (no enums,
namespaces or parameter properties): the IDE strips the types.

## Scoring

Weights follow the risk lens (#637), so the briefing and a file's line-1 lens
agree on what each signal is worth.

**Files.** Every reason any analysis gives about a file is collected under its
relative path, and the file becomes **one item** with all of them:

| Reason | Weight |
|---|---|
| Forecast storm | 3 (2 when the bug-fix model lost to its naive baseline in the back-test) |
| Forecast rain / cloud | 2 / 1 |
| Knowledge: orphaned (no active owner) | 2 |
| Knowledge: one active owner | 1, and **dropped** when more than half of the project has a single active owner (a one-person project: the truck-factor item says it once instead) |
| Knowledge on a file the forecast calls clear | halved (lost knowledge matters where code changes) |
| In a dependency cycle | high 3, medium 2, low 1 |
| Architecture hub | 2 |
| Part of an SDP violation | 1 |
| Took part in unusual history | 2 (1 when every event was only "notable"), halved when the strongest event is not among the last `recentFrames` (default 5) snapshots |
| Metrics | complex (CC >= 20 or a critical function) 2, CC >= 10 1, maintainability < 50 1 (only for files with functions), > 600 lines 1; **at most 2 in total, and never on their own** |

Score = the sum, **plus 1 for each extra analysis** (forecast, knowledge,
smells, history) pointing at the file: convergence is what a briefing is for,
so a storm that sits in a cycle and that one person knows outranks a storm
alone.

**Project-level items.**

| Item | Score |
|---|---|
| Dependency cycle (the 3 worst) | severity (3/2/1) + 1, plus 1 per member in storm or rain (max 3), plus 1 when any member is |
| Truck factor | 0 -> 6, 1 -> 5, 2 -> 3, larger -> no item. Lists the busiest files its authors own. |
| History event in the last `recentFrames` snapshots (the 3 strongest) | extreme 5, strong 4, notable 2 |

**Ranking.** Items under 3 are dropped (not worth a card). The rest are
sorted by score, then kind (file, cycle, author, event), then id: same inputs,
same list. Levels: `HIGH` >= 6, `MEDIUM` >= 3. With a limit of 5 or more, the
best cycle, truck-factor or event item scoring 4 or more always gets a place,
replacing the lowest file (eight files in a row would hide the cycle that
explains them).

**Headline.** `act` when any item is HIGH ("N things need attention today"),
`watch` when items exist but none is HIGH, `calm` otherwise ("Nothing stands
out today"), and "No analysis to brief from yet" when only the metrics exist.
The summary starts with the top item and its strongest reasons.

**Missing analyses.** Each is optional. A missing one is named in
`missing` (and in the panel and the text) with how to get it: the forecast
comes from opening the Forecast mode once; the dependency graph and the
evolution movie are computed in the background.

## Languages (N29)

The briefing is bilingual: `buildProjectBriefing(inputs, { locale: 'es' })`
builds it in Spanish, the default is English. Every user-facing string the
core produces (titles, reasons and their labels, advice, the headline and its
#654 trend line, the analysis tiles, the missing-analysis hints, the page's
buttons, the agent text and prompts, the panel's messages) comes from one
catalogue, `core/briefing/briefingLocale.ts`. The briefing records its
language (`ProjectBriefing.locale`), so `briefingText`, `briefingAgentPrompt`,
`briefingGoThrough` and `briefingPageHtml` follow it (`<html lang="es">`).

Rules:

- **Only the words change.** The items, their order, scores, levels, paths
  and reason weights are the same in every language; the logic reads
  `BriefingReason.key` (stable id), never `label` (display text).
- **Never translated:** file paths, identifiers, commit hashes and subjects,
  author names, tool names (`get_project_briefing`), numbers, and the terms
  "truck factor", "churn" and "SDP".
- **English is byte-for-byte what it was** before the catalogue (the
  existing tests and the committed sample prove it).
- A history event's reason is composed from the anomaly's fields in Spanish
  ("Pico de churn: 3 archivos, z=6.4, en el commit «...»"): the evolution
  analysis writes its explanation sentence in English only. Likewise a
  forecast error message is not passed through in Spanish; a generic hint
  points at the forecast panel.

Where the language comes from:

| Host | Language |
|---|---|
| VS Code panel | `vscode.env.language` (es-* -> Spanish). "Copy for an agent" stays English: it is the text `get_project_briefing` returns by default. |
| `get_project_briefing` | English unless the agent passes `locale: "es"`. |
| Briefing tour (scene) | The page language; the server writes `briefing-<rev>.json` and `briefing-<rev>.es.json` (see [tour.md](tour.md)). |
| Code-XR IDE | Its UI locale (see "IDE port"). |

`projectBriefing.test.cjs` "N29" checks the catalogue's parity (same keys,
types and function arities in both languages, no empty string), that a
Spanish briefing has the same structure as the English one with no English
sentence left, the Spanish page, text and trend, `get_project_briefing` with
`locale`, and the VS Code panel under `env.language = 'es-ES'`.

## The panel

Header: project, head commit, the headline with its health badge, the trend
line of the forecast's health timeline (#654, red when worse, green when
better; absent for a forecast from before it), one tile per
analysis (what it found, or why it is not there). Then the ranked cards: rank,
level, kind, score, the source chips, the title (a file path shows its folder
dimmed), a score bar, one line per reason with a coloured tag, the "Today:"
advice, the files a cycle / truck factor / event involves, and the actions:

| Action | VS Code |
|---|---|
| Open file | opens `item.path` under the analysed folder |
| Show in XR | `codeXR.analysis.revealInScene` with `{ mode: item.xrMode }`: `'forecast'` for forecast and knowledge items (the scene switches to the Code Forecast and focuses the file), `'dependency-graph'` for cycles (the scene opens the dependency graph and marks the file's node once drawn), `'evolution'` for history events (the scene opens the project evolution). A mode the scene cannot open falls back to marking the file in the mode on show (#646, `docs/editor/risk-lens.md`) |
| Ask agent | drafts a prompt (`briefingAgentPrompt`) with the item and the tool to call first, through the same "Ask agent" draft as the risk lens |
| Refresh / Copy for an agent / Ask agent about the briefing | rebuild; copy `briefingText`; draft a prompt with the whole briefing |

Theming: every colour is a `--vscode-*` variable (editor background,
foreground, widget, buttons, `charts-*`) with a light fallback and a dark one
under `prefers-color-scheme: dark` or the `vscode-dark` body class. CSP:
nothing loads from anywhere, the style and the script carry a nonce (score bar
widths are nonce'd rules, no `style` attributes). No emoji (uiPolicy); icons
are inline SVG.

## IDE port

The IDE (branch `ide`) needs:

1. `apps/vscode-extension/src/core/briefing/*` (6 files) and the
   `get_project_briefing` entry in `core/agent-context/analysisQueries.ts`
   (plus the one-line MCP `instructions` change in `codexrMcpServer.ts`). The
   IDE's agent tools and MCP server get the query for free from
   `ANALYSIS_QUERIES`. N29: `briefingLocale.ts` is the seventh file; the
   query accepts `locale` the same way in the IDE.
2. A command-palette entry "Project briefing" whose handler:
   - takes the current analysis folder (the one the IDE's O22 state file
     names) and calls `readRiskSources(dir)` from
     `@codexr/core/agent-context/riskLens`, then
     `buildProjectBriefing(sources, { locale: briefingLocaleOf(<IDE UI locale>) })` from
     `@codexr/core/briefing/projectBriefing` (N29; `briefingLocaleOf` from
     `@codexr/core/briefing/briefingLocale`; the panel messages are in
     `briefingStrings(locale).panel`);
   - renders `briefingPageHtml(briefing, { nonce })` from
     `@codexr/core/briefing/briefingPage` in a panel (a sandboxed iframe with
     `srcdoc` and `allow-scripts`, or an Electron `BrowserView`). Without
     `acquireVsCodeApi`, the page posts its actions to `window.parent`;
   - listens for `message` events, validates them with
     `isBriefingAction(data, briefing)` and maps `open` (Monaco opens
     `item.path` under the analysed folder), `xr` (the IDE's reveal-in-scene,
     with `mode: item.xrMode`), `agent`
     (`briefingAgentPrompt(item, briefing)` into the built-in agent's input),
     `copy` (`briefingText` of the briefing built with `locale: 'en'`, so agents
     get the same text as `get_project_briefing`) and `refresh`.
3. Theme: set the `--vscode-*` variables the page reads on the iframe's root
   from the IDE theme, or let the fallbacks follow `prefers-color-scheme`.

## Test guide

Automated:

- `node --test test/ai_agents/projectBriefing.test.cjs` (after
  `npm run compile-tests`, from `apps/vscode-extension`): scoring,
  convergence, de-duplication, the one-person-project rule, missing analyses,
  determinism and limit, the text and agent prompt, the page (CSP, escaping,
  actions), `get_project_briefing`, and the VS Code command against
  `fakeVscode`.
- Spanish panel: `node test/runners/run-briefing-harness.cjs --locale es --prefix es-`
  (checks `lang="es"`, the Spanish toolbar and untranslated paths).
- `test/ai_agents/codexrMcpServer.test.cjs`: `get_project_briefing` over MCP.
- `projectBriefing.test.cjs` "#654": the headline's `trend` from the health
  timeline, in the text ("Trend: ...") and the page (`data-trend`).
- Browser: `node test/runners/run-briefing-harness.cjs [--analysis <dir>]`
  renders the panel in Chromium under Light+ and Dark+, checks one card per
  item, no horizontal overflow (also at 440 px), the theme background and the
  "Ask agent" action, and writes screenshots to `output/briefing-harness`.
  A real analysis of this repository:
  `node test/manual/agent-context/buildDemoAnalysis.cjs --target <repo>/apps/vscode-extension/src --out <dir>`
  then `node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <repo> --out <dir> --target apps/vscode-extension/src --fallback-target src`.

Manual (F5 "Run CodeXR Extension"):

1. Before any analysis, run **Code-XR: Project Briefing** -> an information
   message says there is nothing to brief from.
2. Run an XR analysis of `apps/vscode-extension/src`. Run the command -> the
   panel opens; with only the metrics it says "No analysis to brief from yet"
   and lists the missing analyses.
3. Wait a few seconds (dependency graph, evolution movie), **Refresh** ->
   Architecture and History tiles fill in, cycle / event cards may appear.
4. Open the **Forecast** mode in the scene once, **Refresh** -> Forecast and
   Knowledge tiles fill in; file cards list several reasons; the truck-factor
   card appears on a project with one or two main authors.
5. On a file card: **Open file** opens it; **Show in XR** switches the scene to
   the Code Forecast and focuses the building; **Ask agent** opens a drafted
   prompt and copies it.
6. **Copy for an agent** -> the clipboard holds the same text as asking an
   agent "Ask Code-XR for the project briefing" (Copilot agent mode ->
   `get_project_briefing`).
7. Switch VS Code between a light and a dark theme -> the panel follows.
