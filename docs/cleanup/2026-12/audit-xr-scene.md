# XR audit: templates + apps/agent-kit/src/view

Paths are under `apps/vscode-extension/` unless noted; `R/` = `templates/components/codexr/`, `C/` = `templates/components/common/`, `LP/` = `templates/analysis_livePanel/`.
Read-only audit. No test suite was run. "Verified" = read in the source and grepped over apps, packages, templates, tests, backend, acceptance.

Load order that limits every "move it to common" below: `xr/file/xr-visualization.html` loads common before all mode runtimes. `xr/html/dom-visualization-template.html` does NOT load common, so its runtimes (textFont, avatar, collaboration, virtualScreen, multiScreen, pointerPolicy, immersiveRig, domSceneCollaboration) keep their own helpers on purpose.

## Findings, ranked by value

### XR-1 The "analysis mode shell" is written three times, and in part five (duplicate, verified)
- agent-flow `modeLifecycle.js:7-247, 575-590`; forecast `modeLifecycle.js:320-528` + destroy/boot to 758; futures `modeLifecycle.js:271-435` + destroy/boot to 537. Partial copies: drill-down `modeLifecycle.js:85-169`, dependency-graph `viewLifecycle.js`.
- Copied: parkOriginal, restoreOriginal, ensureRoot, removeRoot, the activate guard, selectMode, registerModeOption, configureAvailability, registerLifecycle, registerCollaboration, `mount(attempt)` (30 x 100 ms, same give-up warning), autoInit, destroy, DOMContentLoaded boot. jscpd reports 12 of its 30 largest template clones between these files.
- `loadDataset` (no-store fetch with revision, AbortSignal, load generation, rethrow): futures 183-206, forecast 235-258, agent-flow `datasetAndProtocol.js:270-304`.
- `buildPanel` with the `isPanelReady / whenPanelReady / panelMountQueued` dance: agent-flow `controllerPanel.js:249`, futures 92, forecast 106, dependency-graph `scalesAndControls.js:490`, project-evolution `overlayAndPanel.js:130`. Historical `selectionPanel.js:6` + `mountPanelView` does the same job another way.
- Precedent to follow: `C/codexrGitRefPickerRuntime.js:595` `registerGitGatedMode` and `:615` `resolveCapabilities`, already shared by historical and evolution.
- Change: `createAnalysisModeShell(options)` in common, plus two smaller helpers usable alone: `mountControllerPanel(refs, definition)` and `fetchDataset(...)`. Do the panel helper first (5 users, smallest), then the shell for one mode per commit.
- Must be kept as options: forecast `activateTimeoutMs: 120000` and its bounce/tour state on deactivate; `loadedKey` (forecast/futures) against `loadedUrl`+revision (agent-flow), and agent-flow dropping a result when no longer active; agent-flow calling mountRoot on every ensureRoot; labels, messages and capability keys per mode; drill-down's 40 attempts and lack of a mode option.
- Forecast and futures are paused, not dead: migrate them last, or only through the shared tests.
- Risk: med. Tests: `agentFlowRuntime`, `forecastRuntime`, `futuresRuntime`, `drillDownRuntime`, `dependencyGraph`, `analysisModeLifecycleContract`, `surfaceMountRoot`, `analysisModeMegatest`. Write first: one characterization test, run over all modes, for mount retry, abort during load, entity-removed and destroy.
- Size: about 500 lines out, 150 in.

### XR-2 LivePanel css pair: 802 identical lines (duplicate, verified)
- `LP/directory/directoryAnalysisstyle.css` = `LP/file/fileAnalysisstyle.css` except a 28-line file appendix (`.complexity*`, `.chart-subsection`, `.maintainability-*`).
- Change: move the common block to `templates/components/livepanel/`; keep the appendix with the file panel.
- What could break: the cascade. `LivePanelParser` puts shared css (sorted by name) BEFORE the template css, so an ordinary shared file would now lose to charts/dataTable/panelShell where it wins today. Load it explicitly last among the shared files.
- 12 classes in that css are used by neither panel (html + js + shared js, by script): btn-primary, chart-zone, distribution-content, file-item, file-list, filter-input, loading-message, sort-select, summary-blocks, table-container, table-controls, theme-icon. Remove in a separate commit, after checking for class names built at run time.
- Pins that read the file by path: `directoryLivePanelUi.test.cjs:833`, `livePanelDomIntegration.test.cjs:238-254`, `test/baseline/featureBaseline.snapshot.json:579,582`, packaging listings.
- Risk: low-med. Proof: assembled `style.css` has the same rules in the same order. Size: -800 lines.

### XR-3 `codexrCommonRuntime.js`: 3437 lines, at least ten unrelated subjects (oversized, verified)
- Natural parts: DOM/entity helpers 1-72; canvas panel 74-257; text box 263-323; host page 326-351; resources 354-365; tooltip 367-704; legend/face camera/pick 706-812; panel placement 815-1062; **label solver 1065-2257 (about 1190 lines)**; flight maths/bounds 2259-2370; scene frames 2373-2433; preferences/selection/motion 2435-2567; camera rig/mover/takeover 2570-3079; panel ducker 3081-3177; health strip 3201-3350; api 3353-3437. `rerootBoatsTree` (2795) and `isEditableTarget` (2822) sit inside the camera part.
- Change: manifest + parts like the other runtimes, same IIFE and same emitted file name.
- Needs: `src/core/analysis/scene-assets/runtimeAssembly.ts` is hard-wired to `components/codexr/` and must accept `components/common/`; `singleFileRuntimeAssets.ts`, `exportManifest.ts`, `test/helpers/runtimeAssembly.cjs`, `test/manual/buildAssembledRuntimes.cjs`, and about ten tests that read it by path must go through the assembler.
- Risk: low for behaviour (proof: assembled output equal apart from part banners), med for tooling/packaging. Tests: `codexrCommonRuntime`, `commonSceneHelpers`, `labelPlacement`, `labelPlacementSlicing`, `cameraFlight`, `singleFileRuntimeAssets`, `packagedLayout`, `vsixListing`.
- Do it BEFORE XR-1/XR-4, otherwise common grows further.

### XR-4 Scene aliases and UI atoms per mode (duplicate, verified)
- `configAndState.js` in agent-flow 126-170, forecast 100-206, futures 76-122, drill-down 100-125; dependency-graph `configAndStatus.js:134-170`; evolution `stateAndUiAtoms.js:128-219`: doc/three/client/sceneEl/entity/text/setText/setStatus/setNodeVisible/compact.
- `panelButton`: futures `controllerPanel.js:27`, forecast `:29` write class + click by hand where agent-flow `:36` and the git picker use `common.pressable`.
- `buildCard`/`fillCard`: futures `sceneOverlays.js:126-173`, forecast `:125-176`. `pollHover` (90 ms): futures 190, forecast 276, agent-flow 1104. `buildHint`/`showHint`: futures 213, forecast 296, agent-flow `tableTimeline.js:339`.
- Not equal, keep as options: default widths/wrap/align/z; forecast and drill-down text does not fold through `sceneText` while the others do (accents); agent-flow caches setText and its raycaster list.
- Change: `createSceneText(defaults)`, `createPanelButton`, `createInfoCard`, `createHoverPoll` in common.
- Risk: low-med. Tests: as XR-1 + `xrPanelLayering`. Size: about -250 lines.

### XR-5 "Which entities are the normal chart" is answered three times (duplicate, verified)
- `getNormalVisualizationRoots` + config reading + `collectConfiguredIds` + `uniqueElements`: analysis-mode `transitionsAndViews.js:81-136`, historical `stateAndInteractionGuards.js:174-227`, dependency-graph `configAndStatus.js:242-257` + `datasetProjection.js:2-24`.
- `runtimeSharedHelperSync.test.cjs` exists only to pin the copies in step, and itself says they can now move to common.
- Keep: analysis-mode also includes `normalRootId`; its `getNormalMappingTargetIds` looks at `[codexr-chart-containment]` first, historical's does not.
- Change: one function in common, retarget that suite; `historicalComparison.test.cjs:879` and `analysisModeMegatest.test.cjs:128` match on source text.
- Risk: low-med. Size: about -100 lines.

### XR-6 Park/restore fallbacks for a surface that is always there (dead in the product; inferred from load order)
- `if (surface?.setNormalVisible) {...return}` followed by a hand-made hide + raycast suspension: dependency-graph `datasetProjection.js:30-53, 62-68, 76-86`; historical `chartParkingAndUiHelpers.js:9-18, 30-41`; agent-flow `modeLifecycle.js:13-17, 27-28` (`state.originalRoots`).
- Evidence: analysis-mode's boot calls `ensureAnalysisSurfaceRuntime()` when its script is evaluated, and the XR template loads it before these three. Forecast and futures have no fallback and work.
- NOT dead: historical `suspendRaycastInteraction/restoreRaycastInteraction` also run with the surface present; and dependency-graph `restoreOriginal` can fall through when the mode is not `single` (a no-op then, since originalRoots is empty).
- Pins: `historicalComparison.test.cjs:881-894`, `runtimeSharedHelperSync.test.cjs:444`, `virtualScreenRuntime.test.cjs:358` match the text; harnesses that load a runtime without analysis-mode do reach the fallback.
- Risk: med. Do it after XR-5. A boot step is wrapped in try/catch, so a failed surface creation would lose this safety net: decide on purpose. Size: about -60 lines.

### XR-7 Directory/file LivePanel js (duplicate + dead + indirection, verified)
- Dead: `window` message handler for `updateData`/`refresh`, `LP/directory/directoryAnalysismain.js` ~808-850: no sender and no test anywhere.
- Dead fields: `label` and `color` of `getFileComplexityClassification` (672): readers use only `category` and `cssClass` (529, 591, 729; test 294).
- Same bucketing twice: `updateComplexityDistribution` (~515) and `updateComplexityOverview` (~720), each with its own four-way switch.
- `formatBytes` (file) = `formatFileSize` (directory); the 5/10/20 CCN ladder is written four times.
- `slideIn` keyframes needed by shared `panelShell.js` are injected only by the directory panel (~330); they belong in `panelShell.css` (the file panel's notification lacks the animation today: moving it is a small visible change).
- `directoryAnalysis.html:329-366` fetches data.json inline and passes it by event, while the file panel fetches for itself: a second loader beside `reloadAnalysisData`.
- The dependency-summary and historical sections are the same markup in both html files.
- Risk: low. Tests: `directoryLivePanelUi`, `livePanelDomIntegration`. Size: about -150 lines.

### XR-8 Live reload clients (dead + duplicate, verified)
- Dead: `isXRMode`/`checkXRMode` are written, never read: `templates/xr/live/liveReloadXR.js:28, 82-89`, `liveReloadDOM.js:17-23, 57`.
- `handleAnalysisUpdated` and `handleDataRefresh` (liveReloadXR.js) are one pipeline twice. Keep the differences: 260 against 240 ms, and only the first restores UI state and emits data-loaded.
- `readQueryJsonUrl` is copied: liveReloadXR.js:196 and `R/analysis-mode/.../snapshotsAndLifecycles.js:77`; a past corruption fix ("url: url:") has to live in both.
- `applyBabiaHtml` exists three times (dom template 149-172, liveReloadDOM.js:44-55, domSceneCollaboration 94-110) and one copy has drifted: see XR-B2.
- Risk: low. Tests: `liveReloadClient`, `sceneFrame`, `xrDataSource`. Size: about -80 lines.

### XR-9 Weather strokes and colour maths in agent-flow and forecast (duplicate, verified)
- `ribbon` + lightning bolt: agent-flow `forecastWeather.js:197-220` = forecast `weather.js:58-81`; only the widths differ (0.026/0.011 against 0.024/0.013).
- `hexToRgb`/`mixHex`: agent-flow `colorEncoding.js:10-38` (0-255, cached, clamps t) and forecast `configAndState.js:145-162` (0-1 array, does not clamp t). `hexToRgb` returns different shapes, so share only `mixHex`; forecast callers must be checked for t outside [0,1].
- futures `cityScene.js:112` mixes through THREE.Color: colour management may differ, leave it.
- Risk: low. Tests: `agentFlowForecastRuntime`, `forecastRuntime`. Size: about -40 lines.

### XR-10 `isImmersive` re-implemented (duplicate, verified)
- voice `registration.js:150`, drill-down `sceneNotes.js:61`, agent-chat 693, agent-call 736, debug 158/289, dependency-graph `viewLifecycle.js:66`, agent-flow `directorCamera.js:67`. common has `isImmersiveScene`.
- Not a pure swap: common also counts `renderer.xr.isPresenting`. That is probably more right, but it is a behaviour change, one runtime per commit. Voice must still load alone in a bare sandbox.
- Risk: low-med. Size: about -40 lines.

### XR-11 Members nobody uses (dead, verified: the only occurrence in the repo is the definition, or the definition plus its own export)
- agent-flow: `SURFACE` (configAndState 27), `getBuildingEntity` (cityScene 780, and the header comment 14-20), `setSeeThroughStyle` (821), `clearHazards` (565 + 875), `crowdRank` (constructionSite 451), `setMenu` (replayShare 1252).
- analysis-mode: `pausedModes` (snapshotsAndLifecycles 331), surface `removeMode` (surfaceAndRefresh 117 + 320).
- others: `maxRatioX/Z` (containmentLimits 205-206), `CRUMB_SEPARATOR` (breadcrumbBar 7), `getHealth` (evolution transportAndRegistration 355), `isHudEnabled` (debug 439), `tickBehavior` (multiScreen 850), `getSharedScreenState` (virtual-screen wiringAndApi 264; the function it exposes is used), `startPresentation`/`stopPresentation` (collaboration publicApi 92-95), voice `hasAgent`, `consentKind` (hud 460, 541), `handleTranscript`, `selectAgent`, `screenControls` (registration 860, 868, 934).
- cityApi members are bound by a loop over names (cityScene 928); no caller builds a name dynamically. Ask the owner before removing the public-looking ones (collaboration presentation, voice).
- Risk: low. Size: about -60 lines.

### XR-12 Large agent-flow files with separable subjects (oversized; sizes verified, split lines only sampled)
- `replayShare.js` 1256: WebM container maths, recorder, replay import/export and the DOM menu. Best candidate: the EBML part is pure and documented as such.
- `constructionSite.js` 1491: `buildOutfit` 139 lines, `tickWorkers` 109, `animateWorkers` 93. `sceneOverlays.js` 1130. `playbackMachine.js` `createPlayback` 209 lines.
- `briefingTour.js` 1219 and `teamLayer.js` 1112 are paused: leave.
- Change: new parts in the manifest, code moved verbatim. Risk: low. Tests: `agentFlowReplay`, `agentFlowRuntime`, `agentFlowTimeline`. No line gain, only clarity: last.

### XR-13 Small shared helpers (duplicate, verified, low value)
- `createEntity` in historical `stateAndInteractionGuards.js:107`, mapping-ui `configAndLabels.js:223`, analysis-mode `selectorAndPanel.js:149`. These three behave differently with no document (throw, throw, undefined; common returns null).
- Guarded localStorage/sessionStorage in about 8 places: voice registration 72-81, agentSpeech 86-430, tableTimeline 104/112, buildingTalk 75, people-panel 284, agent-call 769, briefingTour 969.
- mount/poll/destroy/boot skeleton in agent-call, agent-chat, people-panel (250 ms poll).
- Risk: low. Do only while touching those files.

### XR-14 Wrong or stale docs (stale, verified)
- `COMPONENTS.md` places `runtimeAssembly.ts` under `customComponents/`; it is in `src/core/analysis/scene-assets/`. It describes common far more narrowly than it is, and analysis-mode as switching only three modes.
- `.claude/skills/runtime-component/SKILL.md` says live reload arrives over SSE; it is the `/codexr-live` WebSocket.
- `sceneText` comment in common ("Used by Agent Flow and the forecast"): more users now.
- forecast `modeLifecycle.js` ensureRoot comment says mountRoot shows the whole tree; `setElementTreeVisible` (constantsAndDomUtils 217-242) now re-shows only what the surface hid.

## Real bugs found on the way (keep apart: fixing them changes behaviour)

- **XR-B1 Directory LivePanel: file rows look clickable and do nothing outside the IDE.** `directoryAnalysismain.js:567-583` posts `{command:'openFileAnalysis'}`; no receiver exists. Only the IDE bridge path works. No test. Confidence: high.
- **XR-B2 DOM live reload leaves a copy of the page on every save.** `liveReloadDOM.js:44-55` does not remove earlier `#babiaHtmlDiv` nodes as the template's `applyBabiaHtml` does, and the vendored babia-html 1.5.0 appends one on each init. Fix: call the shared helper. Leak confirmed by reading; any visual effect is inferred. Near `liveReloadClient.test.cjs:247`.
- **XR-B3 Preview webview: "Open in Browser" cannot work.** `src/features/active-servers/services/previewRenderer.ts:263` calls `acquireVsCodeApi()` again after line 297 already did; VS Code allows one call per page and throws on the second. The button is shown exactly when loading failed. Fix: acquire once. The `showError`/`serverError` cases (96-101) have no sender in this page. Confidence: high (API contract; not run).
- **XR-B4** agent-call `destroy()` neither releases its `agent-greeting` subscription nor clears `state.client`. Teardown only. Confidence: medium.

## Suggested order
XR-B1..B4 (own commits) > XR-11, XR-8 dead parts, XR-7 dead parts > XR-2 > XR-3 > XR-5 > XR-4 > XR-1 > XR-6 > the rest.

## Looked at and fine
- Two `offlineGitData.js` files: diverged siblings, a merge was already refuted (AUDIT DUP-07).
- Helpers copied in DOM-scene runtimes and in gitRefPicker: deliberate (no common there / standalone).
- `formatElapsed` x2, `drawBubble` x2, `baseName` x2 and the five path normalisers: same names, different jobs or different edge rules (absolute, drive letter, `..` rejection). Do not merge.
- Treemap x3 (forecast `cityLayout.js`, `src/core/futures/futuresLayout.ts`, `apps/agent-kit/src/view/cityLayout.mjs`): same algorithm, three run times (classic script, TS core, MCP App bundle), different weights and result shapes. Not worth coupling now.
- `apps/agent-kit/src/view`: small, geometry apart from the view, tested (`apps/agent-kit/test/city.test.cjs`).
- `applyBridgeFrameToChart` complexity (CPX-05); drill-down/dependency shared selection built on `createSharedInteraction`; liveChannel, panelShell, dependencySummaryPanel, dictationPage.
- Inline html/js in TypeScript: `avatarPickerPage.ts`, `localPreviewCommands.ts`, `experimentMode.ts` are short, nonce-protected and page-specific. `previewRenderer.ts` is the one worth moving to a template (with XR-B3).

## Not looked at
- Line by line: constructionSite, handsRefactor, mcpSky, airfield, planets, climateLayer, teamLayer, briefingTour, virtual-screen, multi-screen, xr-chart-debug, most of the voice runtime, `measurementAndScaling.js` (it has internal clones at 242/400).
- `guide/guide.html` and `utils/color-picker.html` beyond confirming the picker is used; `pairingPage.ts`, `briefingPage.ts`, `futuresPage.ts` contents.
- "Exported but only tested" and "exported-unused" entries of `tpl_dead.txt` other than those in XR-11.
- No scene was opened in a browser or headset; no test was run.
