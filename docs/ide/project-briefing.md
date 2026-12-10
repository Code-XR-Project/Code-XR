# Project Briefing in the Code-XR IDE (#646)

**Code-XR: Project Briefing** (command palette) opens an editor tab with the
project's briefing: a headline ("N things need attention today"), one card per
source (Code Forecast, Knowledge, Architecture, History) and the ranked items,
each with **Open**, **Show in XR** and **Ask agent**. It is the same briefing
as VS Code's Project Briefing panel and the agents' `get_project_briefing`
tool, built by the shared core (`@codexr/core/briefing/*`), so the three never
rank differently.

## How it is built

| Piece | Where | What it does |
|---|---|---|
| Sources | `main/analysis/briefingService.ts` | `readRiskSources(dir)` (`core/agent-context/riskLens`) on the window's analysis folder (the scene's output directory), then `buildProjectBriefing(sources)` (`core/briefing/projectBriefing`). No `data.json` yet → the tab says there is nothing to brief from. |
| Page | same | `briefingPageHtml(briefing, { nonce })` (`core/briefing/briefingPage`), with a `<style nonce>` that sets the `--vscode-*` variables and `color-scheme` from the workbench. |
| Actions | same (`BriefingPages`) | The page posts its actions to `window.parent` (it has no `acquireVsCodeApi` here). The renderer forwards each message to main, which validates it with `isBriefingAction(data, briefing)` against **the briefing this window shows** and answers with a command, or null. |
| Tab | `renderer/briefingView.ts` | A custom editor (`briefing:project`) holding the page in `<iframe sandbox="allow-scripts" srcdoc>`: no same origin, so the page cannot reach `window.codexr`. Messages are taken only from that frame. |

The renderer never imports the briefing core (the IDE's lint keeps the shared
core in main, #15); IPC: `codexr:analysis:project-briefing` (theme in, page
out) and `codexr:analysis:briefing-action` (message in, command out).

Commands:

- **open**: Monaco opens the item under the analysed folder.
- **xr**: reveal-in-scene, in the Code forecast when the item comes from it
  (`item.xrMode === 'forecast'`); the status line says "Showing … in the XR
  scene." or that no scene shows it.
- **agent**: `briefingAgentPrompt(item, briefing)` (or the whole briefing)
  drafted in the built-in agent's composer, never sent.
- **copy**: `briefingText(briefing)` to the clipboard.
- **refresh**: rebuilds the page.

The tab also rebuilds itself when it is shown again after a theme change, and
when the window's scene opens or updates while it was still waiting for an
analysis.

## Theme

`pageTheme()` sends the webviews' `--vscode-*` set (`webviewTheme()`) plus the
chart and button colours the page uses, read from the IDE's tokens (`--crit`,
`--warn`, `--ok`, `--accent`, `--symbol`, `--button-bg`, …). Main keeps only
`--vscode-*` names with plain values (no `<>{};\`), so a theme cannot close the
style element. No hex in the renderer: the design-token test stays green.

## Security: one script hash in the workbench CSP

A `srcdoc` frame inherits the workbench's Content-Security-Policy
(`script-src 'self' 'wasm-unsafe-eval'`), which blocks the page's inline
script whatever its nonce. The sidecar therefore adds **the sha256 of that one
script** to `script-src` (`buildContentSecurityPolicy({ scriptHashes })`,
`briefingScriptHash()` over `BRIEFING_PAGE_SCRIPT`, exported by the core page).
Only that exact constant script may run; `security.ts` accepts only
`'sha256-…'` sources there, and `test/briefing.test.ts` checks that the hash
matches the page's single script. Any change to the page's script changes the
hash with it (it is computed at start, not copied).

## Limits

- The page's own text is English (the core page is shared with VS Code); the
  IDE's tab title, notices and status lines are in English and Spanish.
- A live theme switch is applied when the tab is shown again or refreshed, not
  while it is in front.

## Verification

- `apps/ide/test/briefing.test.ts`: build and no-analysis, path mapping, every
  action (and the invalid ones rejected), theme injection, per-window pages,
  the CSP hash.
- Acceptance: `ide-project-briefing` (real IDE window, the demo lab with 300
  extra commits): opens the tab from the palette, presses Show in XR and Ask
  agent inside the frame, then a light-theme window and Refresh. Manual row
  3.9 in [tauri-test-guide.md](tauri-test-guide.md).
