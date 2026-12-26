# IDE audit (apps/ide)

Read-only audit of `the audited tree` (cb0b7c537). Paths are relative to `apps/ide/` unless said otherwise. No gate, build or Tauri run was executed; the evidence is grep, reading and, for IDE-B1 and IDE-B2, small scripts run against the real functions. Confidence is high unless marked. Line numbers are of that commit.

Two facts that shape everything here:
- The migration shows. The word "electron" is banned by `scripts/legacyShellGate.mjs`, so what survives is Electron's *shape* under other names (IDE-1, IDE-2, IDE-4).
- Sharing with core is already good (about 60 `@codexr/core/*` imports, plus five `packages/`). Duplication is mostly inside the IDE.

## Bugs (kept apart; they change behaviour, so each needs its own commit and changelog line)

**IDE-B1. tasks.json and launch.json: `,]` and `,}` inside a string are eaten.** med value, high confidence (executed)
- `src/shared/tasks.ts:213-233` strips trailing commas with a regex over the whole text, strings included. Used by tasks.ts:183 and debug.ts:97.
- `{"regexp":"^([^,]+):(.*)$"}` becomes `"^([^]+):(.*)$"`. `[^,]` is a common character class in a problem matcher, so the matcher silently changes meaning.
- Fix with IDE-3.

**IDE-B2. settings.json and keybindings.json: a trailing comma followed by a comment is rejected.** med, high confidence (executed)
- `src/shared/settings.ts:314-347` tests the raw text after the comma, so `{"a": 1, // note\n}` throws, although the doc says comments and trailing commas are accepted. Used at settings.ts:307, keybindings.ts:177, main/settings/settingsService.ts:57.
- No data loss: updateUser and the folder scope refuse to write over a file that does not parse. The person sees "could not be read" and their settings do not apply.
- Fix with IDE-3.

**IDE-B3. IPC plumbing shown to the person.** med, high confidence for the two regexes (one executed), med for the full list
- `renderer/**/keybindingsEditor.ts:101` and `keybindingsJsonTab.ts:117` run `String(error).replace(/^Error invoking.../)`. String(Error) starts with "Error: ", so it never matches. This is bug #579 again, fixed only in settingsModel.ts:266.
- About 65 more places show `error.message` or `String(error)` raw, with "Error invoking remote method 'x': Error: " in front: many in main.ts (166-1540), editorGroup.ts:1031,1109,1601,1981,2130, terminalPanel.ts:300,403-443, searchView.ts:155,340, trustView.ts:74,92, outputView.ts, pythonView.ts:49, analysisRunView.ts:152-194, providersSection.ts:145-209, and `agentFirst/chatView.ts` "watch in XR" catch (uses the raw message while its neighbours use errorText). Each was found by pattern, not reproduced on screen.
- Fix with IDE-2.

**IDE-B4. Same-URL reload does not raise `did-navigate`.** low, medium confidence
- `src/sidecar/tauriHost.ts:323` needs the URL to differ, but lspHost.ts:121 stops the page's language servers on that event ("a reloaded page has lost its editors"). `appReloadWindow` (ipc.ts:145) keeps the URL. Terminals are safe: the Rust core handles them. Reproduce before fixing (count servers after Reload Window).

## Findings, ranked by value

### IDE-1. Dead Node implementation of the channels the Rust core answers
kind: dead | risk: low-med | size: about 900-1,000 src lines, plus about 830 test lines and one native dependency
- Evidence: `src/main/ipc.ts:73-85` skips a handler when `nativeChannels.has(channel)`. The only caller of `startServices` is `src/sidecar/session.ts:88`, which always passes `NATIVE_IPC_CHANNELS` (:79), the native terminal host and the core's recent folders. The handler bodies for those 26 channels (workspace files, search, recents, terminal*) can never run.
- Unreachable as a result:
  - `main/terminal/terminalHost.ts`: createTerminalHost, spawnPty, readRegistry
  - `TerminalService` in `terminalService.ts`; all of `profileRegistry.ts` (96) and `shellProfiles.ts` (215)
  - `workspace/searchService.ts` (125), `workspace/watcher.ts` (116)
  - the RecentFolders class and its parse helpers in `main/recentFolders.ts`
  - Workspace methods: setWatched, readImage, readDocument, trash, copyEntry, moveEntry, revealablePath, terminalFolder, rename, replaceInFiles, and their constants
  - `node-pty` (package.json:52, lockfile, `NATIVE_EXTERNALS` in scripts/viteConfigs.mjs:42)
- **Keep**: interfaces `TerminalHost` and `RecentFolderStore`; terminalEnvironment, PtyProcess/SpawnPty/SpawnOptions/CommandHooks, MAX_INPUT_LENGTH; Workspace.open, info, listDirectory, listFiles, search (agent tool), readFile, writeFile, createEntry, displayPath, runnableFile, saveAs; `textSearch`, `ignoreRules`, `fileIndex` (agent tools).
- What could break: `test/rustParity.test.ts` uses TS code as the **oracle** for the Rust fixtures. Anything it imports stays, or its fixtures are frozen first.
- Change, one commit each: (a) list the behaviours pinned by the dying tests and add any the Rust tests lack (profiles.rs, terminal.rs, watcher.rs, recent.rs, workspace.rs); (b) terminal; (c) search, watcher, recents; (d) Workspace methods; (e) node-pty; (f) make the `native*` BootOptions required.
- Tests: tauriNative.test.ts:14-19 (channel parity), rustParity, cargo test, IDE acceptance. Die with it: terminal, shellProfiles, workspaceCopyMove, watcher, recentFolders tests, and parts of search, viewers, workspace, ideBasics, tasks (:186). `tauriBundle.test.ts:69-71` pins text about node-pty.

### IDE-2. The old shell's IPC error prefix is added on purpose, then stripped in about 31 places
kind: duplicate | risk: low for step 1, med for step 2 | size: about 31 sites
- Evidence: `src/bridge/ipcCalls.ts:46` adds the prefix. `errorText` is defined 13+ times (explorer:811, extensionsView:488, usageSection:17, agentsView:72, mcpUi:109, futuresView:66, changesView:640, chatView:1644, boardView:426, worktreeBar:190, agentWorkbench:1080, agentSetup:430, sessionsView:1032), plus inline copies and named variants (sceneHeaderModel `ipcErrorMessage`, settingsModel `settingErrorReason`, lspEdits `refusalReason`). They differ on the leading "Error: "; permissionsSection.ts:37 does not strip at all.
- Change: step 1, neutral: one `shared/ipcError.ts` built on settingErrorReason, replacing only the copies that give the same result. Step 2, visible, fixes B3: throw the clean message in the bridge and delete the helper. Step 2 is the better end state.
- What could break: matches on content survive (MODIFIED_ON_DISK via includes, LSP_EDIT_REFUSED via indexOf); check for others.
- Tests: ipcCalls.test.ts:85,95 (pins the prefix, changes in step 2), settings.test.ts:187, lspEdits.test.ts:161, sceneHeaderModel.test.ts:38.

### IDE-3. Three lenient-JSON strippers; use the correct one
kind: duplicate + bug | risk: low | size: about 70 lines out
- Evidence: settings.ts:314, tasks.ts:213, `packages/mcp-config/src/jsonc.js` `stripJsonc`. I ran five inputs: only stripJsonc got all of them right (B1, B2). The IDE already depends on mcp-config. extensionStore.ts uses `jsonc-parser`.
- Change: write tests for B1 and B2, then import stripJsonc in the four callers.
- What could break: error messages may report other character offsets. Do not use mcp-config's `parseJsonc` here: it also accepts brace-less fragments.
- Tests: settings.test.ts:48, tasks.test.ts:42, debug.test.ts, and the mcp-config suite.

### IDE-4. `sidecar/tauriHost.ts` (1,344 lines): unused shim members, nine jobs in one file
kind: dead + oversized | risk: low (members), med (split)
- No callers: app.getName, requestSingleInstanceLock, enableSandbox, setAboutPanelOptions (so `aboutPanel()` in menuModel.ts:80-100 mostly reads empties), app.commandLine, app.dock, contents.getTitle, setWindowOpenHandler, getLastWebPreferences, isLoading, ipcMain.removeHandler, dialog.showErrorBox, notYetOnTauri, TauriBrowserWindow.open/restore/isMinimized, getFocusedWebContents, Menu.getApplicationMenu, the `before-quit` emit.
- Called but do nothing: setDocumentEdited (unsavedGuard.ts:22), nativeImage and the `icon` in menu.ts:46.
- Listeners for an event never emitted: `render-process-gone` in terminalHost.ts:114, lspHost.ts:122, agentSessionsRuntime.ts:205. **Open question**: if the web process dies, does the Rust side tell the sidecar? If not, this is a lost cleanup, not just dead code. Decide before deleting.
- Split: core connection; app and paths; windows and contents; ipc; dialogs/clipboard/shell; secrets; permission sessions; scene view; menu. `main/host/desktop.ts` stays the import point.
- Tests: tauriNativeUi, tauriSceneView, tauriSidecar, tauriWebviews. profileMigration.test.ts:90 reads this file's text (`APP_NAME`).

### IDE-5. `agentSessionService.ts` (3,756 lines): one class, seven subjects
kind: oversized | risk: med | the best-tested of the large files
- Seams, cleanest first:
  1. Agent accounts (584-916: list, probe, custom, login, key, install). Touches no live session. install/uninstall (825-880) are near twins, and "definition, spawnAllowed, resolve" is repeated in three methods.
  2. Attachments (3455-3603): depends only on options and root.
  3. Worktrees (2661-2829), with its own `storageReal`.
  4. Review and compare (2436-2585).
  5. Remote control (1342-1460, 1605-1690), then chat sync and import (918-1330).
  6. Permissions and remembered decisions (3307-3391).
- First move the `Live` interface (392-440) to its own module. Keep the class as a facade so callers and tests do not change.
- Fix on the way: the comments above agentFlow, claudeRemoteControl and `storageReal` describe other fields; the doc of openScratchConnection says it records in the catalogue, but it only connects.
- Tests: 11 files build the service (agentSessions, agentFork, agentSteer, agentWorktrees, chatSync, futures, agentKeyLogin, agentLoginImport, localModels, agentSubagents, promptSuggestions). No text pins.

### IDE-6. `ipc.ts`: one 524-line function with 13+ positional parameters
kind: oversized | risk: low-med | do after IDE-1, which removes a good part of it
- "Remember the sender in a Map until destroyed" is written three times (about 427, 444, 480), "route to the window owning this path" twice, and `broadcast` exists twice (experimentHost.ts:25, coreRuntime.ts:99) and is open-coded here.
- Change: an options object, plus registrars per domain (analysis/scene, workspace, settings/keybindings) as agentsIpc, gitIpc and codexrIpc already do.
- Tests: channel parity and acceptance. Write a characterization test of the set of registered channels first.

### IDE-7. "Is this path inside that folder" written about 15 times here and 12 in core
kind: duplicate | risk: **med, security-relevant** | size: about 25 sites
- Evidence: workspacePath.ts:55 `isInside`, trustModel.ts:30 `isSameOrInside`, riskLensService.ts:48, viewIcons.ts:13, webviewRegistry.ts:48, ipc.ts:633,662, analysisService.ts:820, workspaceWindows.ts:104, workspace.ts:275, checkpointStore.ts:543, acpMapping.ts:80, agentFlowFeed.ts:58, mcpStateFiles.ts:95, briefingService.ts:63, problemMatchers.ts:75. Core has `drillDownPaths.ts:12` and others; `worktreeFiles.ts:23` takes its arguments in the **reverse order**.
- They differ on purpose or by accident: equal path is true in some and false in others; most reject a real folder called `..foo`; only some handle win32.
- Change: one core module with `isInside(root, p, {allowEqual, platformPath})` and `relativePosix`. Tabulate each site's answers (equal, sibling prefix, `..foo`, other drive, case) before replacing it, and replace in small commits.
- Tests: workspace, trust, webview and checkpoint tests, but few edge cases. Table test first.

### IDE-8. Icon and text button factories rewritten in about 17 views
kind: duplicate | risk: low | size: about 150 lines
- Identical: searchView:54, extensionsView:55, explorer:108. With stopPropagation: debugView:71, scmView:101, agentsView:64, sessionsView:382. Identical `button(label, path, testId)`: terminalFind:68, terminalPanel:105, outputView:37, panelHost:55. Identical `ui-button`: futuresView:58, automationsView:45. Others in worktreeBar, permissionsSection, tourView, connectorsView, pythonView, changesDiff. mcpUi.ts:30 is the most complete and already exported. `badge` and `field` are duplicated too.
- Change: `renderer/ui/buttons.ts` with `iconButton` and `textButton`; stopping propagation must be an explicit option.
- What could break: test ids, aria-labels, and clicks that start selecting the parent row.
- Tests: acceptance finds elements by test id. Text pins: chatFootprint.test:179 (explorer.ts), chatSearch.test:134 (sessionsView.ts). Snapshot the DOM of each factory first.

### IDE-9. `chatView.ts`: one 1,432-line function
kind: oversized | risk: med
- Seams: chat header with its menus (from about 205 to 385: remote badge, open in, more); transcript item renderers (703-1050); composer with slash menu, queue and escape handling (1109-1500). The renderers only need the item and a few callbacks, so start there. subagentStrip, turnRail and sidePanel already follow this pattern.
- Tests: models are pure and tested; the view is covered only by the agentChat* acceptance scenarios. Run them before and after.

### IDE-10. `editorGroup.ts`: one closure of about 1,960 lines
kind: oversized | risk: **high** (shared mutable closure state, no unit test of the module)
- Seams, safest first: the three custom editor registrations (Markdown preview, compare, compare texts, about 385-455, self-contained); editorconfig, autosave and save pipeline (856-1110); Markdown preview pane (1488-1590); disk following (1115-1165); splits and drag (1170-1470), last or never.
- Change: write characterization scenarios first (dirty close, autosave, disk change on a dirty file, split and restore). quickOpen, startupLoading, startupLazyChunks and commands tests mention the file: check for text pins.

### IDE-11. `main.ts` (1,963 lines): composition root that also holds features
kind: oversized | risk: med (initialisation order)
- Seams: settings application with theme and language pickers (812-1180), context menus (491-655), agent workbench wiring (1484-1675), scene wiring (1676-1870), commands (1236-1456). Leave bootstrapping in place.
- Tests: startupLoading and startupLazyChunks guard what loads early. keybindingsEditor.test.ts:102-104 reads main.ts as text.

### IDE-12. Small pure helpers with several copies
kind: duplicate | risk: low | size: about 150 lines, one commit per helper
- `isRecord` x6 (shared/tasks:384, shared/debug:413, lspEdits:42, extensionHost/configuration:11, lspResults:46, lspProtocol:251); `record()` x4 (languageModel:48, manifest:45, contributions:16, openVsx:64).
- `error instanceof Error ? error.message : String(error)` in about 70 files, although `errorMessage` exists (acpMapping:512).
- `formatBytes` x2 and its setup clone (viewerModel:82, agentInstaller:657, agentSetupModel:39): compare output before merging. `withTimeout` x3 (compatProbe:74, languageServer:95, agentSessionService:503).
- `requireTrusted` and "create config from template" in debugHost:119-146 and taskHost:68-79. `baseName` x3. Version compare x3 (extensionsModel:48, updateRelease:19, extensionStore:248).
- `findOnPath`: lspServers.ts:70 is its own, while agentCatalog.ts:118 uses packages/connectors'. Compare PATHEXT handling on Windows first.
- jscpd blocks: changesView 234/563 and 281/584, agentSetup 230/281, scenePanel 164/176 with sceneSection 244-253.
- Leave apart (different meaning): globToRegExp x3, toMonacoRange, completionKindName, markerSeverity, extensionOf.

### IDE-13. Dead CSS
kind: dead | risk: low | size: about 45 lines
- No user in TS, JS, HTML, packages or core: `.settings-select` (styles.css 767, 777, 780, 885, 1737, 1760: drop it from the selector lists), `.env-section` (791, 793), `.settings-head`, `.settings-filter`, `.settings-scopes`, `.settings-scope*` (1704-1718), `.settings-group`, `.settings-row*` (1725-1729; `settings-row` and `settings-filter` live only as test ids), `.settings-title`, `-category`, `-description`, `-note`, `-key` (1730-1734), `.settings-control` (1736, 1746), `.ui-divider` (controls.css:204 and its header comment), `.kb-none` (keybindingsEditor.css:146).
- **Alive, do not remove**: `.settings-input`, `.settings-errors`, `.settings-error`, `.settings-reset`, `.link-button`, `.env-actions`.
- workbenchPreferences.scenario.mjs:94 lists `.settings-category` as one option in a selector: tidy it.
- Separate, order-sensitive, optional: the same selector in two blocks (styles.css 214/227, 333/345, 474/494, 517/527, 955/1968, 994/1004/1971, 1428/1951, 1863/1904, 1873/1903; agentFirst.css 69/726, 70/727, 327/603). Needs computed-style comparison.
- Tests: designTokens.test.ts reads styles.css.

### IDE-14. Unused exports
kind: dead | risk: low | size: about 100 lines
- No reference at all: providerTestResult (providersSection:40), hasCodicon (codicons:30), AUTO_SAVE_DELAY (saveTransforms:92), analysisKindInfo (analysisKinds:90), IpcChannel (api:953), DEBUG_TYPES (shared/debug:12), itemContext (extensionViewsProtocol:86), resetWorkspaceTrust (workspaceTrust:94), referencedCheckpoints (reviewBase:64), AnalysisService.onSceneUpdated (:288), sceneUrlOf (sceneView:155), hasFired (host:306).
- Only their own test: loginCommandLine, isAllowedEnvName, formatMetricDelta, followRefreshes, serializeReviewBase, filterProjects, splitIcons, isRiskLensInfo, AgentSessionService.lastAnswer, clearDisabled, isNewer, isLoopbackUrl. Ask for each whether the feature was meant to be wired before deleting it; `clearDisabled` and `resetWorkspaceTrust` look like missing UI.

### IDE-15. Options that are constant
kind: dead | risk: low, needs a product decision
- `isDevelopment` is always false (session.ts:74), so Reload/DevTools (menuTemplate:94-96), extension-host source maps (extensionHostManager:149) and the "development" label (workbench:417) never appear, even in development. Either wire it to a dev build or remove it. I lean to wiring it: losing DevTools looks like a migration casualty (inferred).
- security.ts: `devServerOrigin` and `isAllowedNavigation` are used only by tests; Rust host.rs enforces navigation. README.md:189 still cites the TS function. `isPackaged` in codexrMcpSpec.ts is accepted and ignored.

### IDE-16. Stale docs
kind: stale | risk: none
- README.md:189 (above) and :329, :350, :436 (node-pty "fallback"). viteConfigs.mjs:38-40. "Out of the asar archive" in boot.ts. "Chromium's network stack" at agentSessionsRuntime.ts:86 (it is Node's fetch).
- Root CLAUDE.md:22 says `packages/` is empty; it holds five packages.
- `spike/tauri-engines` (188 KB, 4,260-line Cargo.lock) finished its job on 4 Dec 2026. Only `ide-tauri-spike.yml` and docs/ide/tauri-migration.md refer to it. Remove both with a commit pointer in the doc, if the owner agrees; it is the only harness for comparing webviews again.

## Suggested order
B1+B2 with IDE-3; IDE-13, 14, 16; IDE-1; IDE-2; IDE-6; IDE-4; IDE-12, IDE-8; IDE-7; IDE-5; IDE-9; IDE-11; IDE-10 last. Delete before splitting.

## Looked at and fine
- extensionHost/types.ts and memento/env members nobody calls: public vscode API.
- profileMigration.ts, migration.rs, test/fixtures/electron-profile, benchCompare.mjs: deliberate support for old profiles.
- Rust `allow(dead_code)`: all eight are conditional on the platform.
- Test hooks: openPreviews, engineOf, pollHead, AcpConnection.inProcess, MESSAGE_CATALOGUES, MENU_OWNED_COMMANDS.
- Menus: 16+ callers share contextMenu.ts. The terminal's profile menu is its own because it holds a text input.
- Dynamic CSS classes (is-*, tone-*, sash-*, kb-col-*), xterm, Monaco and pdf.js classes; no unused CSS variables of its own.
- gitRunner.ts and checkpointStore's git runner: separate on purpose as far as I read (different environments); not compared line by line with core's worktreeGit.

## Not looked at
- src-tauri beyond dead-code attributes and the native channel list: no review of the Rust for duplication or size.
- Bodies of the other giant functions, only measured: createVscodeApi (1,026 lines), installAgentWorkbench (917), createSessionsView (882), playLaunchAnimation (694), createConnectorsPage (641), createAgentsView (593), createChangesView (583), createSettingsEditor (561).
- Timer-based debounces (29 renderer files call clearTimeout): counted, not compared.
- i18n catalogues for unused keys; scripts/ beyond viteConfigs, tauriBundle and legacyShellGate; agent-kit.
- Anything at runtime: no gate, smoke or acceptance was run, so there is no "before" baseline yet.
