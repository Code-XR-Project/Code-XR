# The risk lens (#637)

While an XR analysis of a folder is open, every file of it shows its **Code-XR risk on line 1** of the editor, as a CodeLens:

```
$(zap) High risk · Storm: 41% bug-fix · in a dependency cycle · complex functions · unusual history · why?
```

It is the briefing AI agents get from the Code-XR MCP tool `get_file_risk` ([code-xr-mcp.md](../agents/code-xr-mcp.md)), summarised: the editor and the agents read **one assessment** (`assessFileRisk` in `core/agent-context/riskReports.ts`) and never disagree.

## What the lens says

| Part | Meaning |
|---|---|
| Icon | The forecast weather when it warns: `$(zap)` storm (top bug-fix risk), `$(sync)` rain (top change risk), `$(cloud)` cloud (above-average change). Otherwise the level: `$(warning)` HIGH, `$(info)` MEDIUM, `$(pass)` LOW. Codicons, never emoji (the `uiPolicy` test). |
| Level | HIGH / MEDIUM / LOW from the briefing's score (forecast, smells, metrics and history findings, weighted). |
| Weather | `Storm: 41% bug-fix`, `Rain: 30% change`, `Cloud: 20% change`, `Clear: 3% bug-fix`; `no forecast yet` until someone opens the Forecast mode once (it is never computed in the background); `not in the forecast` for a file the forecast does not cover. |
| Flags | Up to three of the other findings, heaviest first: `in a dependency cycle`, `hub`, `unstable dependency` (SDP violation), `complex functions`, `low maintainability`, `large file`, `unusual history` (an evolution anomaly). |
| `why?` / `details` | Click: the quick pick below. `details` when nothing flags the file. |

The tooltip repeats the level and lists the first four reasons.

## Clicking it

A quick pick with:

- **Be careful because**: each finding, its full reason below;
- **Before editing**: the precautions (run the tests before and after, keep the exported API stable, do not add imports inside the cycle...);
- **Show in XR**: runs *Reveal in XR Scene* with `{ mode: 'forecast' }`. Every running scene whose analysed folder holds the file switches to the **Code Forecast** and focuses the file's building (tooltip and highlighted row). An open forecast just refocuses. No scene: the usual "No running Code-XR scene shows this file" message;
- **Ask agent about this risk**: drafts a prompt with the whole briefing (so the agent needs no tool call) asking for a safe plan before editing; like every "Ask agent", it opens in a new editor and is copied to the clipboard, nothing is sent;
- **Open the full briefing**: the briefing as Markdown beside the file.

Commands (also in the palette, on the active editor's file): `Code-XR: Show the Risk of This File` (`codeXR.editor.riskLens.show`), `Code-XR: Show This File in the XR Code Forecast` (`codeXR.editor.riskLens.showInXR`, enabled while a scene runs), `Code-XR: Ask Agent About This File's Risk` (`codeXR.agents.askAboutFileRisk`).

## Settings

- `codeXR.editor.riskLens.enabled` (default `true`) turns the lens off.
- `codeXR.problems.metrics.showInEditor` (the metric lenses' switch) off also hides it: one switch silences every Code-XR lens.
- VS Code's own `editor.codeLens` hides all lenses.

## When it refreshes

No polling and no Git from the editor. The lens reads the analysis folder once (data.json, dependency-graph.json, forecast/forecast.json, the last evolution manifest) and reads it again when:

- an analysis session starts, refreshes or closes (`UnifiedSessionRegistry.onSessionChanged`, the event the MCP provider follows);
- one of those files is created, rewritten or deleted (a file-system watcher on the analysis folder): the forecast appearing when someone opens the Forecast mode, the dependency graph or the movie landing in the background.

Which analysis covers a file: the same pick as the agents' state file (live folder analyses with a data.json; the widest first, then the newest), among those whose target folder holds the file (`pickAnalysisForFile`, `core/agent-context/sessionStatePicker.ts`).

## Code map

| File | Role |
|---|---|
| `src/core/agent-context/riskReports.ts` | `assessFileRisk` (structured briefing, finding kinds), `fileRiskText` / `fileRiskReport` (the `get_file_risk` text, unchanged). |
| `src/core/agent-context/riskLens.ts` | Editor-neutral: `readRiskSources`, `fileRiskOrNull`, `riskLensTitle`, `riskLensTooltip`, `findingLabel`, `riskBriefingMarkdown`, `riskAgentPrompt`. Shared with the IDE. |
| `src/core/agent-context/sessionStatePicker.ts` | `pickAnalysisForFile`. |
| `src/features/ai-agents/services/riskLens.ts` | The VS Code `CodeLensProvider`, cache, watchers, setting. |
| `src/features/ai-agents/commands/riskLensCommands.ts` | The quick pick and the three commands. |
| `src/core/server/analysis/sceneReveal.ts`, `httpServer.ts` | `reveal-in-scene` carries an optional `mode`: `'forecast'` here; `'dependency-graph'` and `'evolution'` for the project briefing's cycle items and history events (#646). |
| `templates/.../analysisTableRuntime/sceneReveal.js`, `forecastRuntime/modeLifecycle.js` | The scene hands a forecast reveal to `CodeXRForecastRuntime.reveal(path)`, which switches mode or refocuses. An older scene without it marks the file as before. `'dependency-graph'` switches through `CodeXRAnalysisModeRuntime.selectModeOption` (as a selector click) and marks the file's node once the graph draws it (polled every 250 ms, about 15 s at most; a newer reveal cancels the wait); `'evolution'` opens the project evolution (no per-file mark). A mode that cannot open (missing, disabled) falls back to marking the file in the analysis on show. Tests: `test/analysis/sceneReveal.test.cjs`, `test/servers/sceneReveal.test.cjs`. |

## The IDE (Monaco, branch `ide`)

Ported in #641 on the same core modules (`@codexr/core/agent-context/riskLens`, `.../riskReports`):

| Where | What |
|---|---|
| `apps/ide/src/main/analysis/riskLensService.ts` | Main process: `riskOf(window, absPath)` reads the window's analysis folder (`data.json`, `dependency-graph.json`, `forecast/forecast.json`, the evolution result), cached on their modification times, and answers a `RiskLensInfo` (`apps/ide/src/shared/riskLens.ts`) or `null` for a file outside the analysed folder. A recursive watcher on the analysis folder (debounced) sends `codexr:analysis:risk-changed`, so the lens gains its weather when the forecast is written without touching the editor. |
| `apps/ide/src/shared/api.ts`, `src/bridge/codexrApi.ts`, `src/main/ipc.ts` | `analysis.riskOf(path)`, `analysis.onDidChangeRisk(listener)`, and `analysis.revealInScene(path, { mode: 'forecast' })` (the options are filtered by `toRevealOptions`: only `mode: 'forecast'` passes). |
| `apps/ide/src/renderer/editor/riskLens.ts` | `registerCodeLensProvider` for the workspace scheme: one lens on line 1 with the core's title and tooltip; it refreshes on the risk event and when a scene opens, updates or closes; it follows `problems.metrics.showInEditor` like the function-metric lenses. |
| `apps/ide/src/renderer/riskLensPick.ts` | The click opens the IDE's own quick input (`pickListView`, no new component): "Be careful because: …" per finding, "Before editing: …" per precaution, **Show in XR** (reveal in the window's scene with the forecast mode; a status message says whether a scene showed it) and **Ask agent about this risk** (the core's `riskAgentPrompt` drafted in the active chat, or a new one with the agent picked next to New chat; never sent). |

There is no separate `riskLens.enabled` setting in the IDE; strings are in the IDE's i18n (`riskLens.*`, English and Spanish).

Automated: `apps/ide/test/riskLens.test.ts` (service, watcher refresh, pick items and actions, reveal options) and the acceptance scenario `ide-agent-context`.

## Manual test guide

1. F5 "Run CodeXR Extension", open a Git project with some history, run **Code-XR: Analyze Project (XR)**.
2. Open a file of it: line 1 shows `... Low/Medium/High risk · no forecast yet ...` once data.json exists (the dependency graph and the movie add cycle/hub/history flags a moment later; the lens refreshes by itself).
3. In the scene, open **Code forecast** in the mode switcher. Without touching the editor, the lens gains its weather (`Storm: ..`, `Rain: ..`).
4. Click the lens: reasons, precautions, actions. **Show in XR** in another scene mode switches to the forecast city with the file's building focused; again while the forecast is open just refocuses.
5. **Ask agent about this risk**: a Markdown draft opens and is in the clipboard; paste it into any agent.
6. Set `codeXR.editor.riskLens.enabled` to false: the lens disappears; true: it is back. Same with `codeXR.problems.metrics.showInEditor`.
7. Close the analysis: the lenses disappear. A file outside the analysed folder never has one.

Automated: `test/ai_agents/riskLens.test.cjs` (titles for HIGH/MEDIUM/LOW fixture briefings, missing forecast, setting off, no analysis, refresh on session change and on a rewritten analysis file, quick pick and actions, manifest), `test/analysis/forecastRuntime.test.cjs` and `test/analysis/sceneReveal.test.cjs` (#637 cases), `test/servers/sceneReveal.test.cjs`.
