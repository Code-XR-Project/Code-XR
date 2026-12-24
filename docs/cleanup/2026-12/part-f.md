# Part F: common utilities and leftovers (#1245)

Collected while the other parts run; done once they are merged.

- [ ] Move `node-pty` to `devDependencies` of `apps/vscode-extension` (only `test/analysis/terminalChats.test.cjs` loads it after IDE-1). Found by part E.
- [ ] `AnalysisService.onSceneUpdated` (`apps/ide/src/main/analysis/analysisService.ts`) has no caller: check after part A is merged. Found by part E.
- [ ] `run-forecast-harness.cjs`, `runTourCommandBoxScenario`: it opens the voice command box, whose scene commands were removed by #1159. Fails before the cleanup too.
- [ ] `run-agent-flow-harness.cjs --director`: its fake XR session has no `requestReferenceSpace`, so A-Frame reports errors. Fails before the cleanup too.
- [x] `core/common`: `containment`, `replaceFile`, `serialTasks`, with table tests.
- [x] Callers in the folders of parts A and D, and in the IDE's analysis folder, use `core/common` (also `jsonRecord`, `lang`, `escapeHtml`).
- [ ] Callers in the folders of parts B and E: `dependencies`, `history`, `export`, `metrics-in-editor`; the rest of the IDE.
