# ANA audit: analysis, charts, export, history, features, platform, app, backend/src

Paths are relative to `apps/vscode-extension/src/` unless they start with `backend/`, `test/` or `.claude/`.
Tree: the audited tree (preview merge), not edited. Confidence labels: **confirmed** (grep over apps, packages, templates, tests, backend, acceptance; or run), **read** (by reading the code only), **reproduced** (ran it on a compiled copy).
The unit suites were NOT run. Tests named as cover were found by grep, not mutated to prove they catch a regression.

## Bugs (apart: each changes behaviour, so each is its own commit with its own test, not part of the refactor)

| Id | Bug | Where | Evidence |
|---|---|---|---|
| ANA-B1 | The preview merge does not type-check. `ServerActionHandlers.openWhereLaunched` is called but missing, so the "Open" active-server command fails at run time. Commit ebe6f7502 had the method; the merge dropped it. **Fix the merge before any refactor.** | features/active-servers/commands/activeServersCommands.ts:17,35,153; views/handleServerActions.ts | reproduced (tsc TS7053) |
| ANA-B2 | Choosing an auto-analysis delay re-enables auto-analysis that the person had turned off: the setting writes the `enabled` value it cached at construction. | features/analysis/sections/settings/auto-analysis-delay/autoAnalysisDelay.ts (setDelay, setCustomDelay) | reproduced |
| ANA-B3 | After Reset or Load profile, the first toggle of a setting does nothing: it toggles a cached value, not the stored one. Same root cause as B2. | AnalysisFileSetting reproduced; ViewThemeSetting and AutoAnalysisEnabledSetting have the same code (read) | reproduced for file mode |
| ANA-B4 | "Reset to defaults" is not the defaults: the second copy of the defaults lost the secondary sort. | ProfileConfigurationSetting.getDefaultConfiguration vs DEFAULT_ANALYSIS_CONFIGURATION | reproduced |
| ANA-B5 | The backend's own error message never reaches the person. main.py prints `{error:true, message}` and exits 1; `toScriptResult` ignores stdout on a non-zero exit and answers "Python script failed with exit code 1". dependencyGraphService even has code to read `result.message`, which can never arrive. | core/analysis/python/executePython.ts (toScriptResult); core/dependencies/dependencyGraphService.ts (two `result?.message` checks); backend/src/main.py | Python half run (`--mode dependencies --type file` on a missing file: message + exit 1); TS half read. test/analysis/executePythonResults.test.cjs:132,217,284,304 pin today's text |
| ANA-B6 | `codeXR.babiaExamples.refresh` always answers "Babia examples view is not ready yet.": extension.ts passes `undefined` as the tree provider. Example details also join with a literal `\\n`. | features/examples/commands/babiaExamplesCommands.ts; views/handleExampleClicks.ts | confirmed |
| ANA-B7 | Relaunching a stored visualization says "Launched" even when the server failed: the `{success:false}` result is dropped (the first-launch path does check it). | features/visualize-data/services/visualizationRestorer.ts (launchVisualization) | read |
| ANA-B8 | `classCount` is 0 for .mjs .cjs .pyi .pyw .rbw .hxx .zig .ttcn .ttcn3, and comments are 0 for .pyw .pyi .phtml .php3-5. Known and pinned as "KNOWN GAP, NOT ENDORSED". | backend/src/tools/class_counter_analyzer.py, python_comment_analyzer.py; backend/tests/analyzers/test_analyzer_extension_coverage.py | reproduced for .mjs and .pyi |
| ANA-B9 | Two directory XR launches at once share one fixed folder `temp_xr_generation` and delete it recursively. | core/analysis/parsers/directoryXRParser.ts:127 | read |
| ANA-B10 | Custom delay 0 ms is allowed by the UI and shown, but `customMs \|\| 3000` runs 3 s. | core/analysis/watchers/configurationConverter.ts | read |
| ANA-B11 | A folder watcher is not created when auto-analysis is off at launch, so turning it on later has no effect for that session (a file session does react). | core/analysis/watchers/directoryWatcherOrchestrator.ts | read |
| ANA-B12 | An XR configuration error is notified twice, against the pipeline's own "ONE error message" comment. | core/analysis/launchers/launcherXRAnalysis.ts; launch pipeline handleLaunchFailure | read |
| ANA-B13 | Template placeholders use `String.replace` with a raw replacement string: `$&` or `$$` in a name or JSON is interpreted. | core/charts/processing/placeholders/createStructure.ts, templateProcessor.ts | read |
| ANA-B14 | `pip list` is parsed from stdout + stderr joined, so a pip warning would be recorded and counted as a package. | core/python-env/venvManager.ts (getInstalledDependencies uses `.output`) | read |
| ANA-B15 | When reading the visualization settings throws, the fallback look (blues / forest / #001122 / #553311) is not the product default (ubuntu / default / #FFFFFF / #000000). | core/charts/getVisualizationConfiguration.ts vs settings/settingsModel.ts:57 | confirmed values; trigger is rare |

## Findings, ranked by value

### ANA-1. Dead click handlers and section headers in the sidebar features
- Kind: dead. Risk: low. Size: about 750 lines removed. Confidence: confirmed.
- Files: features/visualization-settings/views/handleVisualizationSettingsClicks.ts (163), features/visualize-data/views/handleVisualizeDataClicks.ts (191), features/examples/views/handleBabiaExampleClicks.ts (158), features/learn-more/views/handleLearnMoreClicks.ts (26), features/analysis/views/handleAnalysisClicks.ts (61, TODO stubs), features/examples/views/babiaExamplesTreeView.ts (149); plus `getSectionItem()` and `getSectionName()` in all 10 section providers and platform/tree/baseInterfaces.ts:7-26,98-125.
- Evidence: the handlers are reached only from provider methods (`handleClick`, `handleContextMenu`, `getCurrentSettings`, `updateSetting`, `handleItemClick`, `onItemSelected`) that nothing calls. `BabiaExamplesTreeDataProvider` is never instantiated (type imports only). `getSectionItem` / `getSectionName`: definitions only. The real headers are in app/sidebar/sectionDefinitions.ts and have already drifted (Learn More: collapsed vs expanded).
- Change: delete them. In exampleItems.ts keep only `ExampleIcons` (babiaExampleItems.ts uses it); drop its `BabiaExampleTreeItem` and `ExampleItemFactory`.
- Could break: nothing at run time. Do NOT delete handleExampleClicks.ts (live) or servers/handleConfigurationClicks.ts (SRV area, not checked here).
- Cover: test/views/modularTreeSnapshot.test.cjs (tree output). test/tooling/guardrail-baseline.json names two of the files, and .claude/docs/ARCHITECTURE.md mentions three: update both. analysisTreeBridge.test.cjs reads baseInterfaces.ts as text but only the `analysisItemType` / `originalAnalysisItem` fields.
- Note: B6 needs a decision first (wire the refresh command to the live section, or remove it).

### ANA-2. About 100 unused methods
- Kind: dead. Risk: low. Size: about 700-900 lines (estimate). Confidence: confirmed by a type-aware reference scan plus grep, except where stated.
- Safe to delete (no caller, no IDE or agent-kit use, no test):
  - Session, hash, theme: UnifiedSessionRegistry.{addRequiredFile, setSessionMonitoring, getSessionsByAnalysisMode, getSessionsByTargetType, cleanupOldSessions, getStatistics}; SHA256Generator.{generateStringHash, verifyFileHash, generateShortFileHash}; ThemeUtils.{getUserThemeSync, getUserThemeClass, isLightTheme, getThemeColors} and then isDarkTheme
  - Python env: PythonEnvUtils.{getPythonCommand, getActivationCommand, isValidPath, getPathSeparator}; PythonEnvStorage.{getPythonEnvPath, updateValidation}; PythonEnvCommands.getVenvManager; deactivatePythonEnvCommands
  - Configuration and orchestration: AnalysisConfigurationStorage.{resetConfiguration, forceReloadConfiguration, setAnalysisMode}; DEFAULT_CONFIGURATION_FILE; getLanguageStats; getAnalysisType; AnalysisOrchestrator.getAnalysisTypeId; ConfigurationConverter.getDisplayName; VisualizeDOMParser.canProcessFile and getSupportedExtensions
  - Charts: CreateChart.getChartMetadata; CreateStructure.{createEnvironmentPlaceholders, createDataSourcePlaceholders, createMetadataPlaceholders, combinePlaceholders, getAvailableAnalysisTypes, isValidAnalysisType}; TemplateProcessor.{getAvailableCharts, createDefaultXRMappings, createStructuralPlaceholders}; BabiaChartRegistry.{registerChart, getChartsByCategory, getChartIds, getChartNames}; VisualizationSettingsStorage.{hasStoredSettings, getFormattedSettings, validateSettings}
  - Watchers: SaveFiles.verifyFiles; DebounceManager.{getDelay, getStatus}; FileWatcherOrchestrator.{getStatus, dispose}; FileHashTracker.{hasTrackedFile, updateTrackedHash}; DirectoryWatcherOrchestrator.{getWatcherId, isActive}; SessionWatcherManager.{getActiveWatchersInfo, dispose}
  - Panels and visualize-data: PanelManager.{removeAllPanels, getPanel, hasPanel, getPanelCount, getServerIdsWithPanels, getDebugInfo}; VisualizeDataStateManager.{updateDimensionMapping, updateDimensionMappings, hasSelectedChart, hasSelectedJson, getSelectedChartName, getSelectedJsonName}; VisualizeDataModel.{resetVisualizeDataState, getStateSummary}; VisualizationLauncher.getStateManager; VisualizationRestorer.getVisualizeDataPath
  - Settings classes: the getters and setters listed in ANA-3; DimensionMappingValidator.{canExecuteXRAnalysis, getDimensionStatus}
  - Others: ActiveAnalysesDataService.{getAnalysisById, getAnalysisCountByStatus, getActiveAnalyses}; ColorPickerUtils.getPredefinedColors; VisualizationSettingsInteractionHandler.getStorage; VisualizationSettingsItemFactory.createUpdatedSettingItem; WorkspaceFileScanner.scanWorkspaceFiles; DrillHistory.{peekBack, peekForward}; drillDownPaths.parentOf; platform/extensionContext.ts whole file (`getExtensionContext` has no caller; remove the initialize call too)
  - Backend: `_blank` (tools/code_metrics/lexer.py:490), `normalize_space` (tools/code_metrics/model.py:109), `write_jsonl` (failure_prediction/samples.py:29); the unreachable branch `len(file_paths) == 2 and ... not os.path.isfile(...)` in summaryFiles/file_reanalysis_coordinator.py (every path is checked to be a file just above, so the documented `<file> <relative_path>` form cannot work)
- Pinned by tests only: getSessionsByTargetPath, launchKey, pausedFeatureIds, HistoricalComparisonService.compare, scene-asset `resolve*`/`assert*`, `copyCodeXrDomSceneCollaborationRuntimeToOutput`, configurationExists / getConfigurationFilePath / debugGetConfigurationFileContent. **Keep** the deliberate test seams: LaunchControl.createForTesting, observeLogEntries, withFeatureUnpaused. getAllSelectedSettings should be USED, not deleted (ANA-10).
- Alive though they look dead: startWatching, reconcileNow, updateDebounceConfiguration (ManagedWatcher interface); GitRepositoryService.{isAncestor, mergeBase, resolveHeadCommit, listTimelineSources} (interfaces in projectEvolutionTimeline and gitRevisionExportCore); settingsAccessors `getSelected*` (inline `require`); VenvManager.{installPackage, findSystemPython, areRequiredPackagesInstalled} and closeActiveAnalysis (IDE or kit); functionDeltaSummary, deltaForFunction, functionRegressions, remeasure (IDE); getSectionProvider (`as any`); onDidChangeTreeData.
- Not decided one by one: DrillFileCache.{get, size}, DrillDownService.home, LaunchControl.has, JobRunner.run. No src caller found; check their tests before touching.
- Cover: type-check plus the full gate. Delete in 5 or 6 commits by group, repeating the grep in each.

### ANA-3. Analysis settings: one class per toggle, built twice, each with a stale cache
- Kind: duplicate, oversized. Risk: med. Size: 2,969 lines in the folder; perhaps 900-1,200 saved (estimate). Confidence: confirmed.
- Files: features/analysis/sections/settings/** and features/analysis/commands/analysisCommands.ts, analysisCommandRegistrations.ts.
- Evidence: file mode, directory mode, theme, auto-enabled and delay each repeat the same shape (class, cached value, load, save, commands class). `AnalysisSettingsSubsectionProvider` has 10 `getXSetting()` getters "for command integration" that nobody calls; the commands instead build a second set of 11 `temp*Setting` instances and pass 13 positional arguments. The two sets hold separate caches: the cause of B2 and B3. There are also two command models: `CommandRegistration {commandId, callback}` (declared in analysisFileModeCommands.ts) and platform `ExtensionCommandRegistration {id, handler}`, mapped by hand; handlers repeat the try/catch that CommandBuilder already does.
- Dead getters to drop first: AnalysisFileSetting.{getCurrentMode, setMode}; AnalysisDirectorySetting.getCurrentMode; ViewThemeSetting.{getCurrentTheme, setTheme}; AutoAnalysisDelaySetting.{cycleDelay, getCurrentDelayConfig, getCurrentDelayMs}; AutoAnalysisEnabledSetting.{getCurrentState, isEnabled}; ChartTypeFileSetting.getCurrentChartType (one test mention to check); DimensionMappingFileSetting.{set, clear, get}DimensionMapping and getCurrentMappings; DimensionMappingDirectorySetting.{validateMappings, getCurrentMappings}.
- Change: one descriptor table (id, command, read from storage, write to storage, options, item renderer) with no cached state, one instance shared by tree and commands, and the platform command model only.
- Could break: tree labels, icons, `contextValue`s (package.json `when` clauses), notification texts. Removing the cache fixes B2 and B3, so do those fixes first, with their tests, then refactor.
- Cover: test/views/modularTreeSnapshot.test.cjs, test/analysis/dimensionMappingShared.test.cjs. **Write first:** a characterization test of every settings command (stored JSON before and after, message shown).

### ANA-4. Scene runtime assets: 31 wrapper files instead of one table
- Kind: duplicate. Risk: med. Size: 924 lines to about 250 (estimate). Confidence: confirmed.
- Files: core/analysis/scene-assets/*; core/analysis/parsers/directoryXRParser.ts:18-86; fileXRParser.ts:12-125.
- Evidence: most files are 18-27 line copy/read wrappers over `runtimeAssembly.ts` or `singleFileRuntimeAssets.ts`. One new runtime means a new file, imports in two parsers, rows in `DIRECTORY_XR_RUNTIME_ASSETS`, `FILE_XR_COPY_STEPS` and `FILE_XR_REQUIRED_OUTPUTS`, a test helper list and a template tag. The comment at singleFileRuntimeAssets.ts:11 names a barrel that no longer exists.
- Change: one table `{outputName, kind: single | parts | page | room, folder, label, verified, dom}` with one generic read and one generic copy; both parsers iterate it.
- Could break: load order, and the deliberate difference that the git ref picker is copied but not verified. An earlier review refused a single manifest for exactly that reason; an explicit `verified` flag answers it.
- Cover: test/analysis/xrRuntimeManifestAsymmetry, singleFileRuntimeAssets, embeddedRuntimeAssets, runtimeAssemblyParity, roomAndGuideAssets, virtualScreenRuntime:271; test/packaging/packagedLayout:253. Several read the parser source as text and must change with it, so first capture the list and hash of every file an XR launch writes.

### ANA-5. XR file and XR directory do the same job in two ways
- Kind: duplicate, needless indirection. Risk: med. Size: about 300 lines. Confidence: confirmed.
- Files: core/analysis/parsers/{fileXRParser,directoryXRParser}.ts, analysis bootstrap, launchers.
- Evidence:
  - The file path copies 31 files to the output folder, reads them all back into memory, then writes them again to the same folder; the directory path only builds the map.
  - `buildTrackedFiles` exists twice, and the parser-side copy and the `bootstrap?.payload ?? new ExecutePython...` fallbacks are unreachable (the only caller always passes them).
  - `bootstrapLivePanelFile` and `bootstrapLivePanelDirectory` have identical bodies.
  - `ProcessedRequirements` equals `BootstrapProcessedRequirements`; `estimatedComplexity` and `processingTime` are never read.
  - `session.requiredFiles`, `templatePaths` and `directoriesToAnalyze` are write-only, and `requiredFiles` keeps the text of about 30 runtimes plus data.json in memory for the whole session.
- Change, in this order: delete the unreachable fallbacks; merge the twin bootstraps; stop storing `requiredFiles`; then one asset assembly for both (after ANA-4).
- Could break: a missing live-reload main.js is ignored for a file and fails for a directory. Keep that difference explicit.
- Cover: test/analysis/sessionRegistryCreate.test.cjs:72-102 and launchTransaction.test.cjs:245 pin the three write-only fields and their key order; livePanelDomIntegration.test.cjs:62-99 and launcherClosures.test.cjs pin the launchers.

### ANA-6. Two-way folders core/analysis <-> core/history and core/analysis <-> core/server
- Kind: misplaced. Confidence: confirmed with the repo's own folderDependencies measure (3 two-way pairs; the third, remote-access <-> server, is SRV's).
- **6a, history (risk low, about 6 lines):** analysis imports history only for `history/analysisUpdateEvents.ts` (reAnalysisManager.ts:13, directoryReAnalyzer.ts:28), a file with no imports. Move it to core/analysis/refresh, update core/server/analysis/{analysisFeatureHost.ts:12, drillDownHostWiring.ts:16} and test/tooling/folderDependencies.json. The cycle is gone.
- **6b, server (risk med, moves only):** analysis -> server comes from launchPipeline.ts:27-28, session-servers/serverLaunchOrchestrator.ts:8-10, session/activeAnalyses.ts:1-3, analysisOrchestrator.ts:13 and `liveChannelHub` in reAnalysisManager.ts:10 and directoryReAnalyzer.ts:29. Move core/server/live to core/live, and the launchers, session-servers, analysisOrchestrator and activeAnalyses to a composition folder above both (core/launch).
- Could break: IDE and kit import `@codexr/core/analysis/analysisOrchestrator`, `.../session/activeAnalyses` and `@codexr/core/server/analysis/openScene`; tests and docs name paths. Do 6b last, one folder per commit.
- Cover: test/tooling/folderDependencies.*, type-check of the three apps, and the text-reading tests.

### ANA-7. The same small helpers written many times
- Kind: duplicate. Risk: low. Size: about 250 lines plus many one-line sites. Confidence: confirmed.
- `isInside(root, path)`: 7 copies: agent-context/{codexrMcpServer.ts:87, sessionStatePicker.ts:23}, worktrees/worktreeFiles.ts:23, drilldown/drillDownPaths.ts:12, server/analysis/{editorNavigation.ts:49, sceneNotes.ts:26, sceneSelection.ts:23}, plus inline versions in dependencyGraphService. **Argument order differs** (worktreeFiles is child, parent) and only some resolve the paths first. This is a path-containment check: pin each caller before merging.
- `escapeHtml`: briefing/briefingPage.ts:50, headsetPage.ts:33 and avatarPickerPage.ts:26 are identical; server/remote/pairingPage.ts:274 does not escape `'`, so that page's output would change.
- Participant name rule: `sanitizeCollaborationName` (collaboration/collaborationProfile.ts:41) and `sanitizeDisplayName` (server/collaboration/participantIdentity.ts:38) are the same function.
- `error instanceof Error ? error.message : String(error)`: 129 times, although `formatErrorMessage` exists. That one lives in platform/ui/errorHandler.ts, which imports vscode, so core cannot use it. Move it to shared/ and re-export.
- "At most N at once": branchMetricsCompare.ts:144 `mapLimited`, functionMetricsTracker.ts:131, gitSnapshotWriter.ts:133, gitTimelineBlobIndex.ts:117, server/analysis/handsRefactor.ts:264, and projectEvolutionService.ts:262 and gitExportPythonWorkerPool.ts:313 (these two also handle abort: leave them).
- Write to a temporary file, then rename: worktreeFiles, futuresStore, analysisState, agentVoiceMailbox, directoryReAnalyzer. The temporary names differ, and worktreeFiles.ts:40 uses a fixed `.tmp` that two writers would share.
- `round` / `round3` / `clamp01` / `plural`: about 14 copies, many in paused features. Low value; do it only when those files are touched.
- Change: `shared/{errorText,paths,html,concurrency,atomicFile}.ts`, vscode-free, one helper per commit.
- Cover: each feature's own tests. **Write first:** a table test for `isInside` (equal path, sibling prefix, `..`, other drive).

### ANA-8. Two implementations of "measure both versions of a changed file"
- Kind: duplicate. Risk: med. Size: about 60 lines. Confidence: confirmed by reading both.
- Files: core/automations/commitMeasure.ts:27-70 vs core/metrics/{branchMetricsCompare.ts:56,118, fileVersionMeasure.ts:29-66}.
- Evidence: same 1 MB limit constant, same `git show <rev>:./<file>` reader returning null, same temporary folder with a before and an after side. commitMeasure runs Python once per file and side (up to 80 processes for 40 files); fileVersionMeasure runs it once for all, and also checks for unsafe paths, which commitMeasure does not.
- Change: let commitMeasure use `measureFileVersions`.
- Could break: an unsupported language gives `functions: null` in one and "unmeasured" in the other; one failing file must not fail the rest. Pin both first.
- Related, same commit series: 4 copies of a plain `execFile('git', ...)` runner in features (ai-agents/commands/{askAgentCommands.ts:206, reviewGuidelinesCommand.ts:55}, metrics-in-editor/compareBranchMetricsCommand.ts:27, automations/commitAutomations.ts:44). Limits, timeouts and error handling differ, so a shared runner needs options. Leave gitRepositoryService (offline environment, cancel signal) and worktreeGit (hardened environment) alone.

### ANA-9. Backend entry points: five thin coordinators for two functions
- Kind: duplicate. Risk: low-med. Size: about 160 Python lines, about 60 TypeScript lines. Confidence: confirmed.
- Files: backend/src/{livePanels/*.py, XR/*.py, main.py}; core/analysis/python/executePython.ts (executeFileAnalysis, executeDirectoryAnalysis, executeXRAnalysis).
- Evidence: the LivePanel and XR coordinators return the same payload and differ only in a stderr debug label. Their `main()` command lines are not used by the extension (it runs main.py, file_reanalysis_coordinator.py, html_dom_parser.py, git_export_analysis_worker.py and download_parsers.py). The three TypeScript methods differ only in arguments and messages.
- Stale: main.py says executePython.ts never passes `--files`; `executeFunctionMetricsForFiles` does.
- Change: main.py calls the two engines directly with a label; delete the five files or keep one; one `runAnalysis(args, label)` in TypeScript.
- Could break: the stderr labels drive progress (pythonStderrStream), and Python code imports these coordinators by name: tests/manual_metrics_suite.py, tests/new_languages, tests/xr_schema and scripts/report-manual-metrics.py. Change those imports in the same commit.
- Cover: `npm run test:python`, `test:analysis`, test/analysis/{executePythonResults,pythonStderrProgress}.test.cjs.

### ANA-10. Visualization settings read by two readers, four times per launch
- Kind: duplicate. Risk: low. Size: about 60 lines. Confidence: confirmed.
- Files: core/charts/getVisualizationConfiguration.ts, core/charts/settings/{settingsAccessors,settingsStorage}.ts.
- Evidence: getVisualizationConfiguration opens and parses the same file four times through the single getters, by inline `require`, under a comment saying "no dynamic import needed". `getAllSelectedSettings()` does it in one read and only a test uses it. `settingsStorage.getSettings` is a second parser whose fallbacks differ: it has none for environment and palette.
- Change: call `getAllSelectedSettings()`; make the storage use the same resolver. Fix B15 separately.
- Cover: test/visualization_settings/settingsStorage.test.cjs (:338 compares both routes).

### ANA-11. Dimension mapping validated by two rule sets
- Kind: duplicate. Risk: med. Size: about 120 lines. Confidence: confirmed by reading.
- Files: core/charts/processing/dimensionValidator.ts (launch) and features/analysis/sections/settings/dimension-mapping-file/dimensionMappingValidator.ts (sidebar).
- Evidence: both check required dimensions and field types with separate code. They disagree: one field used twice makes the sidebar mapping invalid but launches; a missing field on an optional count/ratio dimension is invalid in the sidebar but only a warning at launch.
- Change: share the "required" and "field type" rules in core; keep the sidebar's conflict rule on top. Whether the sidebar should follow the launch on optional fields is a product decision: keep today's difference until answered.
- Cover: test/analysis/{dimensionValidator,dimensionMappingShared,boatsWindowsGlow,xrFieldSchemaIntegration}.test.cjs.

### ANA-12. Watchers: repeated helpers and static/instance twins
- Kind: duplicate. Risk: med. Size: about 150 lines. Confidence: confirmed.
- Files: core/analysis/watchers/*, refresh code.
- Evidence: `loadDebounceConfiguration` is in the file and the directory orchestrator, with a third unused copy, `DebounceManager.getDebounceDelay`. The delay-to-ms table is in ConfigurationConverter and in AutoAnalysisDelaySetting. `fileExists` and the "tell the live channel, then emit the update event" block are in reAnalysisManager.ts and directoryReAnalyzer.ts. SessionWatcherManager has `stopWatchingSession` and static `stopSession` for the same job. ThemeUtils re-reads the configuration file by itself with its own default ('light', while the storage says 'Dark'). `'visualizeDOMAnalysis'`, `'fileAnalysis'` and `'directoryAnalysis'` are typed as literals although ANALYSIS_STORAGE_FOLDERS exists.
- Change: one debounce loader, one publish helper, the folder constants, and ThemeUtils reading through the storage class.
- Cover: test/analysis/{reanalysisArchitecture,watcherExtensionContract,analysisRefreshCoordinator}.test.cjs; test/host/hostPaths.test.cjs:29 lists themeUtils.ts by path.

### ANA-13. activeAnalysesCommands.ts holds the whole export wizard
- Kind: oversized, misplaced. Risk: low (moves). Size: 850 lines, about 420 to move. Confidence: confirmed.
- Change: move `promptGitExportRequest`, `promptGitRevisionScope`, `confirmGitExport`, `chooseExportDestination`, `writeExportPackage`, `completeXrExport`, `exportGitTimeline`, `pregenerateDependencyDataset` and `reportExportPublished` to features/analysis/sections/active-analyses/exportAnalysisWizard.ts. The staging and publishing half needs no UI and could go to core/export, where the IDE could use it.
- Cover: test/analysis/activeAnalysesCommands.test.cjs:338-460 drives the wizard's steps (order, dismissals, refusals) up to the destination picker. activeAnalysesActions.test.cjs (:43, :94, :140) and reanalysisArchitecture.test.cjs:76 read this file as text and must follow the move. The successful write (stage, publish, final message) has no command-level test that I found: write one first.

### ANA-14. backend: the Vue script block is found three times
- Kind: duplicate. Risk: low. Size: about 30 lines. Confidence: confirmed.
- Files: backend/src/tools/{class_counter_analyzer.py (extract_script_from_vue), code_metrics_analyzer.py (_vue_script), python_comment_analyzer.py (analyze_vue_comments)}.
- Evidence: three regular expressions; the class counter reports lines relative to the script block, the metrics keep the file's lines. python_comment_analyzer.py is also misnamed: it handles every language, and 7 extensions already use the metrics lexer instead of its hand-written scanners.
- Change: one shared extractor. Moving the other languages to the lexer would change comment counts, so that is a feature, not cleanup.
- Cover: backend/tests/analyzers/test_analyzer_extension_coverage.py and the per-language corpus.

### ANA-15. Sidebar bridge copies every row twice (only if wanted)
- Kind: needless indirection. Risk: med. Size: about 200 of 440 lines. Confidence: read.
- Files: app/sidebar/ModularTreeDataProvider.ts.
- Evidence: each child is copied to a ModularTreeItem and then rebuilt as its original class through 9 lazy `require()` adapters. The stated reason for the lazy load looks stale: sectionDefinitions.ts already imports every provider statically, and those import the same item classes.
- Change: keep the original child in a WeakMap and hand it back.
- Could break: context-menu commands read fields off the copied item (string keys), and the cleanup skill says never to convert those lazy requires. Leave it until ANA-1 and ANA-3 are done.
- Cover: test/views/modularTreeSnapshot.test.cjs, test/analysis/analysisTreeBridge.test.cjs.

### ANA-16. Small stale items
- Kind: stale. Risk: low. Confidence: confirmed.
- Spanish comments or logs in core/analysis/session/analysisSession.ts, utils/saveFiles.ts, watchers/configurationConverter.ts, python/executePython.ts; mixed indentation at executePython.ts `executeDependencyAnalysis`; "Method 3" comment with no 1 or 2 in features/examples/services/exampleLauncher.ts; legacy analysis-mode names (FileLivePanel, DeepDirectoryXRAnalysis and others) in activeAnalysesDataService.ts colour and label tables, which the current AnalysisMode type does not include; `worktreeMerge.ts:17` and `worktreeManager.ts:339` wrap runWorktreeGit without adding anything.
- `PythonEnvStorage.getStorageStats` walks the whole venv synchronously every time the sidebar header is drawn, although only the status command shows the size. Measured 7-20 ms on a bare venv of 1,109 entries; the real one is larger.

## Suggested order
B1, then ANA-1, 2, 6a, 7, 10, 16 (low risk), then B2-B4 with tests, then ANA-3, 9, 12, 14, 8, 11, then ANA-4, 5, 13, and 6b last. ANA-15 optional.

## Looked at and fine
- **package.json contributes.** All 30 settings have a reader and all 122 commands are registered. `codeXR.agentFlow.{realTime, speed, director, seeThrough, heat, aiFace, aiRobot}` and `voice.*` ARE read, dynamically, through SCENE_PREFERENCES in packages/user-preferences and features/visualization-settings/scenePreferencesSync.ts (test/visualization_settings/scenePreferencesSync.test.cjs). The 11 `codeXR.analysis.runLast.*` ids are built from a template string (analysisCommandRegistrations.ts:48). Do not remove any. `codeXR.pythonEnv.debugFailInstallation` is a debug command visible to users: a product decision already recorded in docs/cleanup/REPORT.md.
- JobRunner is shared by history, evolution and dependencies: good reuse. The two `getSession` checks and the two revision-pruning functions differ on purpose.
- `decorateRevisionPayload` (export) vs the live decorations: documented as deliberately different.
- core/export transaction and manifest split; dimensionValidator's rule list; platform/commands; platform/logging (sink kept free of vscode); templatePaths and liveReloadScripts.
- venvManager.ts (886 lines) is long but cohesive; its split was already deferred.
- dependency_analysis_engine.py and brace_parser.py are over 1,000 lines each; only their function lists were read, and I found no dead top-level function.

## Not looked at
- Bodies of: brace_parser, end_parser, fortran_parser, shell_parser, indent_parser, erlang_parser, cognitive, halstead, dependency_analysis_engine, failure_prediction/*, git_heat, xr_field_schema.
- Bodies of: core/history git readers and writers, evolutionAnomalies, gitTimelineSampler; core/export/{exportManifest, gitExportPythonWorkerPool, gitTimelineBlobAnalyzer}; core/analysis/refresh/analysisRefreshCoordinator and launch/{jobRunner, launchControl}; core/charts/{templateCharts, chartPresentation, mappingUiSchema}; core/metrics/{branchMetricsDelta, functionMetricsDelta}; core/dependencies/architectureSmells; most of core/drilldown.
- features/visualization-settings/dynamicColorIconGenerator, features/metrics-in-editor (one git runner only), features/python-env views, workspace scanner and files-by-language views.
- No run in VS Code, no headset, no unit suite; line savings are estimates.
