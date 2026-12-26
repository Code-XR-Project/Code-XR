# Part B: analysis, sidebar, backend

Issue #1241, epic #1239. Start: `6f11d9c19`. Branch: `claude/project-thread-xeq8yi`. One item per commit, with its id in the message. No published command, setting, stored key, template or `package.json` changed.

## Done

| Item | Result |
|---|---|
| ANA-1, ANA-2 | Click handlers, section headers, helpers, getters and backend functions without a caller are gone. The fields that are only pinned by tests stay (see below). |
| ANA-3 | The Analysis Settings are one list (`features/analysis/sections/settings/analysisSettings.ts`) with no cached state, and one command model (the platform's). +1294/-3728 lines. A golden test of every command was written first. |
| ANA-4, ANA-5 | One table of scene runtimes (`core/analysis/scene-assets/sceneAssets.ts`) in place of 29 wrapper files, and one builder for the file and directory scenes (`parsers/xrSceneParser.ts`). A new runtime is a row there and a script tag in `xr-visualization.html`. The session no longer keeps its files in memory. |
| ANA-6a | The analysis update events live beside the refresh code. |
| ANA-8 | Measuring a commit starts Python once for all its files (it was twice per file, up to 80 starts). |
| ANA-9 | One backend entry and one TypeScript method for the file and the directory analysis. |
| ANA-10 | The visualization settings are read once per launch. |
| ANA-12 | The two watchers share their helpers; the second reader of the view theme is gone. |
| ANA-13 | `activeAnalysesCommands.ts` goes from 850 to 421 lines: the export asks in `exportAnalysisPlan.ts` and writes in `exportAnalysisWriter.ts`. A successful, a cancelled and a failed export had no test; they do now. |
| ANA-14 | One search for the script block of a Vue file. |
| ANA-16 | The environment is measured only by its status command; old mode names and Spanish comments are gone. |

Bugs fixed, each in its own `fix:` commit: ANA-B2, B3, B4, B5, B6, B7, B9, B10, B12, B13, B14. Two more were found on the way and fixed: a setting that could not be saved said nothing, and a failing Reset to Defaults showed two messages.

## Left, and why

- **ANA-11**: nothing left to do. After ANA-3 the type and "off" rules live once in `chartModels.ts`; the remaining differences are intended.
- **ANA-6b, ANA-15**: left out by the plan (much risk, little gain). **ANA-7** and the Git runner copies of **ANA-8**: part F.
- **ANA-B15**: could not be reproduced; the fallback branch went with ANA-10.
- **ANA-B8** (metrics would change) and **ANA-B11** (a design decision): recorded only.
- **Unused in production but kept**: `DrillFileCache.get`, `LaunchControl.has`, `JobRunner.run`, `DrillHistory.length` (their tests need them), `write_jsonl` in `failure_prediction/samples.py` (paused feature). `FileRequirementProcessor` stays as a thin logging wrapper.
- The unused items in `worktreeMerge.ts` and `worktreeManager.ts` belong to part D.

## Before and after

| Measure | Before | After |
|---|---|---|
| Extension `src/`: files / lines | 621 / 106,510 | 567 / 99,877 |
| Functions over 80 lines | 30 | 26 |
| `any` in the types | 82 | 66 |
| `backend/src`: lines added / removed | | +52 / -286 |
| `extension.js`, production build | 2.28 MiB | 2.17 MiB |

The old and the new code were run on the same input and their results compared:

| Comparison | Result |
|---|---|
| Backend, 156 runs (file, directory, dependency and error cases) | 0 different |
| XR launches: 9 charts, file and directory, 0 and 3 rows; 36 launches, 948 files or errors, by hash | identical |

The scene comparison uses a plain target name. A name with `$&` or `$$` differs on purpose (ANA-B13). It covers the files a launch writes, not how a browser draws them.

## Tests

Full gate on `557f1b35e` (Node 24), all green. Only documentation changed after it.

| Suite | Before | After |
|---|---|---|
| Extension unit tests | 2638 | 2647 |
| IDE unit tests | 1881 (1 skipped) | 1881 (1 skipped) |
| Agent Kit tests | 117 (3 skipped) | 117 (3 skipped) |
| Backend tests / per-language analysis | 162 / 5 | 162 / 5 |

Type checks, ESLint and ruff are clean too. Tests removed: only those of deleted code. The five suites of the scene wrappers were replaced by `sceneAssets.test.cjs` and `sceneLaunchFiles.test.cjs`. Tests that read source text now read the new files.

The IDE test "keeps only the newest of the writes that wait" (`codexrMcp.test.ts`) failed once in an earlier run and passed in the last one. It waits 5 ms at a time, so load is the likely cause; this was not confirmed. It belongs to part E.

## What a person should look at

Not tried in a real VS Code window or in a headset. Worth a minute each:

1. **Analysis Settings** in the sidebar: change a delay, a mapping and the theme, then Reset to Defaults and Load Profile.
2. **An XR scene** of a file and of a folder: it opens, updates when the file is saved, and changes chart.
3. **Export Analysis Folder** with the dependency graph and a few commits.

Texts and behaviour that changed on purpose, all from bug fixes:

- A failing reset says once `Failed to reset to defaults: <message>`.
- A wrong XR configuration is reported once, as `Failed to start analysis: …`.
- A Python failure shows the backend's own message in place of "exit code 1".
- A failing live channel no longer counts as a failed re-analysis of the file.

Existing behaviour, seen and not changed: Reset to Defaults and Load Profile do not refresh watchers that are already running; the toast "Mapped Windows → $(circle-slash) None" shows a raw icon code.

## Notes for the merge

- Outside this part's folders: imports in `core/server/collaboration/visitorName.ts`, `core/server/analysis/analysisFeatureHost.ts` and `drillDownHostWiring.ts`; one call site in `apps/ide/src/main/automations/automationsIpc.ts` and its test.
- Any part that adds or renames a scene runtime edits `sceneAssets.ts`; the `*ComponentAsset.ts` files no longer exist.
- `test/tooling/guardrail-baseline.json` is generated: after a merge run `npm run guardrails:update` instead of resolving it by hand.
- `52b64493f`, `026ed8c8a` and `13e4c1da3` do not compile alone (three imports were left for `de5e98275`). Skip them in a bisect.
