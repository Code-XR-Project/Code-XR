# Part C: the XR scene

Issue #1242 (epic #1239). Folder: `apps/vscode-extension/templates`. Findings: [`audit-xr-scene.md`](audit-xr-scene.md). Rules: [`README.md`](README.md), section 5. Branch: `claude/project-thread-7quf5u`, 35 commits over `6f11d9c19`.

## Done

| Item | What changed |
|---|---|
| XR-B1 (fix) | Directory LivePanel: file rows look clickable only where something opens them (the IDE). In VS Code they are plain text, as they always behaved |
| XR-B2 (fix) | DOM scene: a save no longer leaves a copy of the previous page behind |
| XR-B3 (fix) | Preview that failed to load: "Open in Browser" works |
| XR-B4 (fix) | Video call: `destroy()` lets go of the room's greetings |
| XR-11 | 16 members nothing used are gone |
| XR-8 | Live reload: the XR mode flag nobody read is gone, the two refresh paths are one, one reader for a `babia-queryjson` url |
| XR-7 | Both LivePanels share the complexity ladder, the size format and the toast animation; the directory panel loads its own data; a message handler with no sender is gone |
| XR-2 | The 802 identical style lines are one file, `livepanel/panelTheme.css`; 12 unused classes are gone |
| XR-3 | `codexrCommonRuntime.js` (3,437 lines) is a folder of parts, joined into the same file for the scene |
| XR-5 | "Which entities are the normal chart" is answered once, for the three modes that ask |
| XR-4 | Texts, panel buttons, hover cards, table hints and the hover test come from common, each runtime with its own look as options |
| XR-1 | `createAnalysisModeShell`, `loadModeDataset` and `controllerPanelReady` in common: Agent Flow, Code Forecast and Alternative futures keep only what is theirs. The panel wait also serves the dependency graph and the project evolution |
| XR-9 | The lightning bolts' ribbon geometry is shared |
| XR-12 | Agent Flow's `replayShare`, `constructionSite`, `sceneOverlays` and `cityScene` are split by subject (4 files into 16), code moved as it was |
| XR-14 | `COMPONENTS.md`, the `runtime-component` skill and the feature docs name the files that exist |

## Left, and why

- **XR-6, XR-10, XR-13**: left out by the plan (they change behaviour, or are worth little).
- **`mixHex` (XR-9)**: not the same function. The forecast mixes with values below 0, which darkens the lower half of its clouds; Agent Flow clamps them.
- **`setText` (XR-4)**: four versions that differ on purpose (folding, caching, what `null` means). Sharing them would be longer than the copies.
- **Agent Flow's hover test (XR-4)**: it also picks turn chips, floors and stations.
- **Drill-down and dependency graph on the mode shell (XR-1)**: they have no option, panel or dataset in the same sense; the shell would need more switches than the lines it saves.
- **`briefingTour.js` and `teamLayer.js` (XR-12)**: the two files still over 1,000 lines. Paused features, left as the audit says.
- **Public-looking members nobody calls (XR-11)**: `setSeeThroughStyle`, voice `handleTranscript` / `selectAgent`, collaboration `startPresentation` / `stopPresentation`, `isHudEnabled`.
- **The same html sections in both LivePanel pages (XR-7)**: needs an include mechanism in `LivePanelParser` (part B).
- **`showError` / `serverError` in `previewRenderer.ts`**: no sender, but it is part A's folder.

## Before and after

Before is `c12b9c8a3`.

| Measure | Before | After |
|---|---|---|
| JS and CSS in `templates` | 79,003 lines, 3,712 KB | 77,529 lines, 3,681 KB |
| Runtime files over 1,000 lines | 7 | 2 (paused) |
| Largest runtime file | 3,437 lines | 1,219 lines |
| Futures runtime, assembled | 1,326 lines | 1,162 |
| Forecast runtime, assembled | 5,998 lines | 5,803 |
| Agent Flow runtime, assembled | 15,257 lines | 15,124 |
| Extension tests | 2,638 pass | 2,652 pass |
| Lint warnings | 151 | 151 |

### Checks

- **Extension gate**: typecheck, lint and 2,652 of 2,652 tests.
- **Agent Kit gate**: 114 pass, 3 skipped, as before.
- **IDE gate**: 1,879 of 1,881 pass, 1 skipped, 1 failed: `codexrMcp.test.ts`, "keeps only the newest of the writes that wait". This branch changes nothing in `apps/ide`; the test waits 5 ms for a write to start and misses it on a busy machine. Alone it passes 8 of 8 times in both versions.
- **New characterization tests**, written on the old code: live reload steps, LivePanel bands, normal chart roots, `sceneUiAtoms` (every text, button, card and hint), `modeShell` (mounting, loading, showing, leaving), and the bolt vertices.
- **LivePanels in a browser** (file and directory, light and dark): same DOM and computed styles, screenshots byte for byte equal after the last style change.
- **Scene harnesses in a browser, both versions**: voice, mode cycle, immersive, containment, chart bounds, panel placement, project evolution, futures, briefing and video call pass in both. Agent Flow (`--mcp`, `--pointing`, `--turn-summary`, `--share`, `--legend-approach`, `--forecast`) and Forecast (`--team`, `--lifecycle`, `--climate`) pass in both. The 8 futures screenshots are byte for byte equal; project evolution differs less between versions than between two runs of the old one.
- **Harnesses that already failed before this work, and fail the same way after it**: the full Agent Flow run ("the UFO flies through 0 in-between positions", then a timeout), `--director` (`requestReferenceSpace is not a function`) and the full Forecast run (not repeated after: it waits for the voice command box deleted on 22 December). With the failed checks written down instead of stopping the run, both versions of Agent Flow give the same log and the same 23 screenshots, apart from the moment of each animation. What the full runs check after their timeouts was not reached in either version.

## Files outside `templates`

Import and call-site changes, plus what XR-3 needs to read a shared runtime made of parts: `runtimeAssembly.ts`, `commonComponentAsset.ts`, `singleFileRuntimeAssets.ts` and `core/export/exportManifest.ts` (part B); `previewRenderer.ts` for XR-B3 (part A); one comment in `core/agent-flow/agentFlowReplay.ts` (part D). `resolveCodeXrCommonRuntimeSourcePath` and `assertCodeXrCommonRuntimeSourceExists` are gone, the assembler does that check.

## To look at by hand

1. In VS Code, the directory LivePanel: file rows are plain text now (XR-B1). Opening the file from there would be a new feature.
2. A DOM analysis: save the page several times; the scene keeps one copy (XR-B2).
3. Agent Flow, on a real session: the city, a legend pinned on a floor, Record video and the replay menu. No headset was used for any check here.
