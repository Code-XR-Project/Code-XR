# Part F: common utilities and leftovers (#1245)

Collected while the other parts run; done once they are merged.

- [ ] Move `node-pty` to `devDependencies` of `apps/vscode-extension` (only `test/analysis/terminalChats.test.cjs` loads it after IDE-1). Found by part E.
- [x] `AnalysisService.onSceneUpdated` had no caller: removed with its listeners. Found by part E.
- [x] `run-forecast-harness.cjs`, the scenario of the box over the tour: it expected scene commands that #1159 removed. It now opens the box the way it works today, with an AI chat open; the whole `--tour` section passes.
- [x] `run-agent-flow-harness.cjs --director`: its fake XR session had no `requestReferenceSpace`, so A-Frame reported errors. It failed before the cleanup too; it passes now.
- [x] `core/common`: `containment`, `replaceFile`, `serialTasks`, with table tests.
- [x] Callers in the folders of parts A and D, and in the IDE's analysis folder, use `core/common` (also `jsonRecord`, `lang`, `escapeHtml`).
- [ ] Callers in the folders of parts B and E: `dependencies`, `history`, `export`, `metrics-in-editor`; the rest of the IDE.
- [x] Two tests that depended on a few milliseconds of luck (`#106: Cancel stops the batch reader`, `keeps only the newest of the writes that wait`) now wait for the event itself.
- [x] Finished spikes removed: `apps/ide/spike/tauri-engines` with its workflow, `apps/agent-kit/spike`. Their documents say the commit that has them.
- [x] `CLAUDE.md`, `INDEX.md`, `AI_WORKFLOWS.md`, `DEVELOPMENT.md`, the `cleanup` and `session-close` skills and `packages/README.md` describe 1.3.0 instead of 1.2.1; new `V1.3.0_STATUS.md`.
