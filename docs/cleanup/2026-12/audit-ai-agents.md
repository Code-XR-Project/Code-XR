# Audit: AI area

Read-only audit of `the audited tree`. No test suite was run; "covered by" means the test files name the module, found by grep.
Paths: `X/` = `apps/vscode-extension/src/`, `K/` = `apps/agent-kit/src/`, `I/` = `apps/ide/src/`. Tests: `X-test/` = `apps/vscode-extension/test/`, `K-test/`, `I-test/`.
Confidence is high unless a finding says otherwise. "Reproduced" means I ran a small script outside the tree.

Overall: the area is in good shape. There is no abandoned module. The value is in (1) six small real bugs, (2) a few services written twice, (3) small helpers with no common home.

## Part 1. Bugs (each its own commit, with a failing test first; never inside a refactor)

### AI-1 Kit `JsonFileStore.update` fails when two updates overlap | bug | risk low | ~20 lines
- `K/host/headlessHost.ts:47-82`. Every update writes the same `<file>.<pid>.tmp` and renames it, with no queue.
- Reproduced with the class body copied out: 20 parallel updates gave 19 rejections (`ENOENT` on rename).
- `I/main/core/jsonStore.ts` is the same class with a write chain and a deep copy of the value, so it does not have this.
- Callers through `globalState.update`: `X/core/charts/settings/settingsStorage.ts:141`, `X/core/analysis/python/xrFieldSchemaService.ts:161`, `X/core/remote-access/cloudflaredBinaryManager.ts:87`. I did not observe two of them overlapping in a real kit session.
- Change: fix here first; AI-9 then leaves one class.
- Covered by `K-test/host.test.cjs` (sequential updates, undefined removes, bad JSON). Missing: a parallel test.

### AI-2 Windows: `claude.cmd` in a folder with a space does not start | bug | risk low | ~25 lines
- `X/core/voice/claudeCodeInterpreter.ts:54-60` returns the bare path with `shell: true`; `runOnce` (~:155) passes it to `spawn`. `X/core/futures/claudeCodeFutureAgent.ts:~229` does the same (paused feature).
- Node joins command and arguments without quoting when `shell` is true. Reproduced on Linux with the same mechanism (`a b/claude` -> exit 127, `.../a: not found`). Not run on Windows, where the usual path is `C:\Users\<name>\AppData\Roaming\npm\claude.cmd`, so a user name with a space hits it.
- `I/main/agents/mcp/mcpTransports.ts:22-34` (`processInvocation`, `quoteForCmd`) already solves it; reuse that.
- No test names `claudeCodeInterpreter`. Write a characterization test with a fake `spawnImpl` first (arguments, stdin, timeout, retry without the rejected flag). `X-test/futures/futures.test.cjs` covers the futures one.

### AI-3 Non-ASCII text broken when a character falls across two reads | bug | risk low | ~30 lines
- Each chunk is decoded alone with `toString('utf8')`:
  - `X/core/agent-context/mcpStdioTransport.ts:21` (arguments of every MCP call, including the person's own words)
  - `X/core/agent-flow/transcriptPeek.ts:44` (64 KB / 2 MB chunks: chat titles)
  - `X/core/agent-flow/jsonlTail.ts:~42` (a half-written append)
  - `X/core/voice/claudeCodeInterpreter.ts:163,168`; `X/core/futures/claudeCodeFutureAgent.ts:253,255`
- Reproduced in isolation: splitting `{"a":"ñ"}` inside the letter gives two replacement characters. It matters more here because the maintainer writes in Spanish.
- Change: `setEncoding('utf8')` on streams (already done in `gitLineStream.ts`, `sceneLink.ts`, `mcpTransports.ts`), `StringDecoder` in the two file readers. The decoder must reset where `offset`/`remainder` reset.
- Covered by `X-test/analysis/followedChat.test.cjs` (JsonlTail). `mcpStdioTransport` and `transcriptPeek` are named by no test: write one each.

### AI-4 Changed files with non-ASCII names are missed by the review guidelines fallback | bug | risk low | ~5 lines
- `X/features/ai-agents/commands/reviewGuidelinesCommand.ts:55-90` runs `git diff --name-only` and `ls-files` with no `core.quotepath=false` or `-z`; `parseNameList` (`services/reviewGuidelineTargets.ts:27`) does not unquote.
- Reproduced: git prints `"\303\261.ts"` for `ñ.ts`. Only the fallback is affected (the folder has no repository in VS Code's Git API).
- Goes away with AI-8. Covered by `X-test/ai_agents/reviewGuidelineTargets.test.cjs` (pure part only).

### AI-5 An empty `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is read two ways | bug | risk low | see AI-6
- `X/core/agent-flow/agentTraceSources.ts:327` and `:404` use `??`, so an empty value makes the store a path relative to the working directory: Agent Flow lists nothing.
- `X/core/chat-sync/chatSync.ts:150,156` and `X/features/ai-agents/commands/claudeSessionCommands.ts:42` use `||` and fall back to the home folder.
- Change: `||` everywhere. Claude Code's own reading of an empty value was not checked.

### AI-24 Two small ones in the kit | bug | risk low | ~10 lines
- `K/runtime/kitRuntime.ts:835` writes `scene.json` in place while other processes read it; `readSceneRecord` returns null for a half-written file, so a second chat could briefly see no scene. By reading only.
- `K/runtime/sceneStop.ts:48` `isProcessAlive` lacks the `pid <= 0` guard of `X/core/agent-flow/claudeCodeSessionRegistry.ts:34`. A corrupt record with pid 0 would count as alive and `SIGTERM` to 0 signals the caller's own process group. Needs a corrupt file. Fix: one function in `X/core/host/processTree.ts`, which sceneStop already re-exports from (its "Kept free of the core" comment is stale).
- Covered by `K-test/sceneStop.test.cjs`, `X-test/analysis/agentFlowClaudeSessions.test.cjs`.

## Part 2. Duplicates worth joining, by value

### AI-6 Where the agents' sessions live is worked out in several places | duplicate + misplaced | risk med | -80 lines
- Claude's folder: `agentTraceSources.ts:327`, `chatSync.ts:150`, `claudeSessionCommands.ts:42`; also data in `packages/connectors/src/cliAgents.js:31`. Codex's: `agentTraceSources.ts:404`, `chatSync.ts:156`, `cliAgents.js:44`.
- Encoded project-folder filter twice: `agentTraceSources.ts` `claudeCodeTranscriptFiles`, `chatSync.ts` `sessionStoreDirs`.
- Codex day-folder walk twice: `sortedNumericDirs`/`newestCodexDays` and `numericChildren`/`newestDayDirs`.
- `sessions/<pid>.json` listed and parsed twice in `claudeCodeSessionRegistry.ts` (`readRegistry`, `interactiveClaudeCodeProcesses`).
- `claudeCodeTranscriptFile` (transcript by id) sits in the server layer, `X/core/server/analysis/lastTurn.ts`, and is imported by the kit and terminalChats.
- Change: `X/core/agent-flow/sessionStores.ts` (or `core/agent-sessions/`) with home, project folders, day folders and transcript by id. The callers keep their logic.
- Could break: Codex stops at about 60 days (a whole month can overshoot) versus exactly N; the registry falls back to the file name for the pid in one reader and requires a numeric pid in the other; `storeSignature` runs every few seconds and must not gain stats.
- Covered by `X-test/ai_agents/chatSync.test.cjs`, `I-test/chatSync.test.ts`, `X-test/analysis/agentFlowClaudeSessions.test.cjs`, `agentFlowCore.test.cjs`.

### AI-7 Local speech and local voice are one service written twice | duplicate | risk med | -110 lines
- `X/core/voice/localSpeech.ts:169-275` and `localVoice.ts:71-198`: same `status()`, `download()` (single flight), throttled progress, `.partial` + `.complete.json` + rename, lazy engine with retry, one-at-a-time queue, `errorText`, per-host map.
- Change: one `localModelService.ts` taking the model, the check and the engine factory.
- Must stay different: speech checks size and SHA-256, removes superseded models, and warms with a silent clip and a `warmed` flag; voice parses its JSON files, stores sizes in the marker, and only loads. The reject texts differ.
- Covered by `X-test/analysis/localSpeech.test.cjs`, `localVoice.test.cjs`, `audioPolicy.test.cjs`.

### AI-8 Git is started by many runners; four in the extension are unhardened | duplicate + misplaced | risk med | -60 lines
- Hardened: `X/core/worktrees/worktreeGit.ts:93-131`. `I/main/git/gitRunner.ts:75-122` reuses its constants but repeats the execFile and error-mapping body.
- Unhardened: `X/features/automations/commitAutomations.ts:43`, `X/features/ai-agents/commands/reviewGuidelinesCommand.ts:55`, `askAgentCommands.ts:206`, `X/features/metrics-in-editor/compareBranchMetricsCommand.ts:25`. They inherit `GIT_*` and leave the repository's `core.fsmonitor` active, which `worktreeGit.ts:42-48` says must not happen. This is a behaviour change for the better, so name it in the CHANGELOG.
- Same area: `gitApi()` and its interfaces copied in `commitAutomations.ts:33-41,184` and `reviewGuidelinesCommand.ts:32-52`.
- Change: `X/core/git/gitRunner.ts` with options (env, signal, input, ok exit codes, timeout, literal pathspecs); worktrees and IDE call it; the four adopt it.
- Could break: `BASE_ARGS` has `--literal-pathspecs`, so check each caller's pathspecs; three callers turn a failure into an empty string; the timeout texts differ (the IDE's says seconds); worktrees drop `GIT_*`, the IDE keeps them.
- Leave alone: `K/runtime/turnSnapshots.ts` (own index), `X/core/history/*` (offline environment, job signal, buffers), `checkpointStore.ts`.
- Covered by `I-test/worktrees.test.ts`, `scm.test.ts`, `gitRemote.test.ts`, `X-test/analysis/branchMetrics.test.cjs`. The commands' own runners have no test.

### AI-9 One JSON file store, one atomic write | duplicate | risk med | -60 lines
- `K/host/headlessHost.ts` `JsonFileStore` = `I/main/core/jsonStore.ts` `JsonKeyValueStore` minus the safety (AI-1).
- Write-temp-then-rename appears about 14 times. In this area: `agentVoiceMailbox.ts:155`, `futuresStore.ts:45`, `worktreeFiles.ts:40` (fixed `.tmp`), `analysisState.ts:130`, `packages/experiment-mode/src/fileStorage.js:53`.
- Change: `X/core/host/jsonFile.ts` with `writeFileAtomic` (random temp name, mode, cleanup) and the store. Move the kit, the IDE store and the core callers.
- Keep apart: `I/main/workspace/atomicWrite.ts` (user files), `keyVault.ts` (0600), and `experiment-mode` (injected fs, no dependency on core).
- Could break: the IDE file ends with a newline, the kit's does not. Nothing should compare those bytes; check.
- Covered by `K-test/host.test.cjs`, many IDE tests through `jsonStore`, `X-test/analysis/agentVoice.test.cjs`, `X-test/futures/futures.test.cjs`.

### AI-10 The same line diff twice | duplicate | risk low | -60 lines
- `I/shared/lineDiff.ts:26-85` `diffLines` and `X/core/agent-review/hunkReview.ts:55-140` `splitHunks` are the same algorithm: common ends, 4,000,000-cell cap, LCS table from the end, same tie-break. Only the hunk shape differs.
- Change: `diffLines` maps `splitHunks`: `originalStart = baseStart`, `originalCount = baseLines.length`, `modifiedStart = diskStart`, `lines = diskLines`. The IDE already imports `hunkReview`. `applyHunks` and `matchLineEndings` stay.
- `splitHunks` also builds the id and removed lines per hunk: check cost, as the editor gutter calls `diffLines`.
- Covered by `I-test/hunkReview.test.ts`, `agentsChat.test.ts`, `X-test/agent_review/hunkReview.test.cjs`. Add a test comparing old and new on random texts.

### AI-11 "Is this path inside that folder" is written about 40 times | duplicate | risk med | -100 lines
- 11 named copies, most identical: `X/core/server/analysis/{sceneSelection:23,sceneNotes:26,editorNavigation:49}`, `drilldown/drillDownPaths.ts:12`, `worktrees/worktreeFiles.ts:~23`, `agent-context/{codexrMcpServer:87,sessionStatePicker:23}`, `K/cli/args.ts:63`, `I/main/workspace/workspacePath.ts:55`, `I/main/extensions/{webviewRegistry:48,viewIcons:13}`. The rest are inline `startsWith('..')` tests.
- Argument order differs: `worktreeFiles.isInside(child, parent)` against `(root, candidate)` elsewhere. Easy to misuse.
- All of them treat a child called `..foo` as outside. Reproduced. It fails closed, so not a security problem.
- Stronger case inside it: "place a path in the analysed folder, following links" is written three times: `sceneNotes.placeSceneNote`, `editorNavigation.resolveEditorTarget`, `sceneSelection.placeInside`; `handsRefactor.ts:104-140` repeats the inside test twice.
- Change: `X/core/host/paths.ts` with `isInside(root, candidate)`, `relativePosix(root, file): string | null`, `samePath`. Replace the named copies first, then `placeInside`, a few files per commit. Fix `..foo` there once, as its own commit.
- Could break: some accept the folder itself, some do not. Only `sceneNotes` retries paths without a drive letter. `editorNavigation` and `sceneSelection` fail when a root cannot be resolved; `sceneNotes` falls back. This code guards file access, so keep every accept/reject case.
- Covered by `X-test/servers/editorNavigation.test.cjs`, `X-test/agent_prompts/{sceneNotes,handsRefactor}.test.cjs`, `X-test/analysis/drillDownCore.test.cjs`, `I-test/workspacePath.test.ts`.

### AI-12 The briefing copies the agent-context report helpers | duplicate | risk low | -50 lines
- `X/core/briefing/briefingShared.ts`: `normalizePath` = `analysisFiles.normalize`; `percent` = `queryArgs.percent`; `numeric` = `metricReports.numeric`; `nodePathOf` = `analysisFiles.nodePath`; `cycleLoopText` = `riskReports.loopText`; `anomalyPaths` = `riskReports.anomalyFiles`; `weakFixModel` = `backtestVerdict(...)` "weaker".
- `riskReports.ts:233` finds "weaker" with `startsWith` on an English sentence. Use the boolean there and let the sentence be only text.
- Also `building-talk/analysisInputs.ts:46-56` `movieManifest` repeats `analysisFiles.latestEvolutionRevision`, and the same four reads in one `Promise.all` occur in `analysisQueries.ts:98,112`, `riskLens.ts:21`, `analysisInputs.ts:71`: one `readAnalysisArtefacts(root)`.
- Keep `fileItems.ts` scoring separate: its thresholds look alike but its rules differ.
- The briefing is paused but alive: join, do not delete.
- Covered by `X-test/ai_agents/projectBriefing.test.cjs`, `riskLens.test.cjs`, `agentContextQueries.test.cjs`, `I-test/briefing.test.ts`.

### AI-13 `data.json` rows are read by separate parsers | duplicate | risk med | -50 lines
- `X/core/agent-context/analysisFiles.ts:54`, `agent-flow/agentFlowService.ts:78-112`, `forecast/forecastService.ts:~90-118`, `futures/futuresSceneService.ts:53-95`, plus raw reads in `K/mcp/kitMcp.ts:89` and `K/runtime/kitRuntime.ts:170`.
- Forecast and futures share the exact path expression, which makes an absolute `filePath` relative. `agentFlowService` only strips the leading slash, so a row without `relativePath` gets a wrong path (whether such rows exist today was not checked).
- Change: share only "read the rows, size-capped" and "row to relative path". Do not unify complexity: Agent Flow and forecast use the average with the maximum as fallback, futures multiplies average by function count.
- Covered by `X-test/analysis/{agentFlowCore,forecastCore}.test.cjs`, `X-test/futures/futuresScene.test.cjs`, `K-test/city.test.cjs`.

### AI-14 Claude's command line: two runners, and the lookup in the wrong folder | duplicate + misplaced | risk med | -40 lines
- Spawn, timeout, settle-once and first stderr line are in both `claudeCodeInterpreter.ts` and `claudeCodeFutureAgent.ts`.
- `findOnPath`, `claudeOnPath`, `ClaudeCodeLaunch`, `SpawnLike` live in `core/voice/` but serve futures, chats and both hosts.
- `findOnPath` has a second implementation in `packages/connectors/src/cliAgents.js:96`. That one handles quoted PATH entries and any case of the variable, and its probe checks the executable bit; the voice one does not. `agentChatsCommands.ts:194` `findIdeProgram` is a third loop.
- Change: `X/core/agent-cli/` with the lookup and one spawn helper; do AI-2 and AI-3 there. The connectors version is async and `claudeOnPath` is called synchronously, so sharing it means changing callers.
- Leave `I/main/lsp/lspServers.ts:70`: it deliberately refuses relative entries and `.cmd`.
- Covered by `X-test/ai_agents/connectorsStatus.test.cjs`, `I-test/{lsp,agentSessions}.test.ts`. None for the voice version.

### AI-15 Small JSON helpers of the transcript parsers | duplicate | risk low | -40 lines
- There is one parser per company, and the chat readers reuse its prompt helpers. A shared base class is not worth it: the two formats have little in common.
- What repeats: `asObject`/`asRecord` in `claudeCodeTranscript.ts:27`, `codexRollout.ts:13`, `chatMessages.ts:22`, `server/analysis/lastTurn.ts:42`, `agentFlowReplay.ts:181`; `isRecord` in `functionMetrics.ts:80`, `gitAnalysisEligibility.ts:51`, `automations.ts:90`, `sharedInteractions.ts:44` and six IDE files; the safe line parse and the title clip.
- `lastTurn.ts` `readSubagent` parses every line twice; `pushEntry` exists for the Claude parser.
- Change: `X/core/host/json.ts` (`asRecord`, `parseRecord`). The versions compared reject arrays.
- Low confidence, look before touching: `CodexChatReader` ends a turn only on `task_complete`, while the trace parser also accepts `turn_complete` and `turn_aborted`.
- Covered by `X-test/analysis/{agentFlowCore,agentFlowMcp,agentChatLog,followedChat}.test.cjs`, `K-test/launcherCommands.test.cjs`.

### AI-16 Finding the repository's top folder, five times | duplicate | risk low | -35 lines
- `X/core/voice/agentVoiceMailbox.ts:108` `gitTopOf`, `export/localPaths.ts:61` `gitTop`, `dependencies/dependencyGraphService.ts:~264` (inline), `K/mcp/launcherCommand.ts:136` `insideGitRepository`, `agent-context/instructionFiles.ts:~219` (async, injected file system: keep).
- Change: move `gitTopOf` to the module of AI-8 and use it in the other three.
- Covered by `X-test/analysis/{agentVoice,exportLocalPaths}.test.cjs`, `K-test/launcherCommands.test.cjs`.

### AI-17 "Spanish or English" is decided in five places | duplicate | risk low | -20 lines
- `briefingLocale.ts:23`, `features/experiment/experimentMode.ts:52`, `dictatePromptCommand.ts:67`, `askFileCommands.ts:68`, `core/collaboration/anonymousName.ts:7` (reads Accept-Language). The type `'en' | 'es'` has at least nine names.
- They differ on `es_ES`: only the briefing takes it as Spanish. VS Code sends `es`, so nobody sees it today.
- Mechanisms: key catalogues (briefing, experiment, IDE), `{en, es}` pairs (mcp-config, `VoiceRefusal`), per-language functions (building-talk).
- Change: one `X/core/common/lang.ts` with `Lang` and `langOf(tag)`. Do NOT force one catalogue format: the pairs suit data, the functions suit sentences that change shape, and nothing is broken.
- Covered by `projectBriefing.test.cjs`, `askFileCommand.test.cjs`, `anonymousNames.test.cjs`.

### AI-18 Small helpers with no home | duplicate | risk low | -50 lines
- Forecast path key: `riskSources.ts:55` = `agentFlowForecast.ts:54`, the same expression. `normalisePrefix`: `forecastBuilder.ts:200` and `forecastTeam.ts:45`, the same result.
- `escapeHtml` four times: `headsetPage.ts:33`, `avatarPickerPage.ts:26`, `pairingPage.ts:274`, `briefingPage.ts:50`. Three are identical; `pairingPage` leaves the single quote alone.
- `escapeRegExp`: three named copies and five inline in core.
- MCP answers `{ content: [{ type: 'text' ... }], isError }` built by hand about 20 times: `textResult`/`errorResult` in `mcpProtocol.ts`.
- `generateNonce` (`X/shared/nonceGenerator.ts`) is bypassed by several webview panels (futures, briefing, experiment, dictation...). Some use base64; both are valid.
- Do it only when touching those files. Leave `plural`, `round`, `clip`, `oneLine` alone: one line each, different rules.

## Part 3. Dead, stale, oversized

### AI-19 Dead exports | dead | risk low | ~30 lines
Named nowhere outside their own file (apps, packages, acceptance, scripts, docs, backend):
- `isSnapshotKind` (`agent-prompts/contextMentions.ts:31`)
- `TRIGGER_KINDS` (`automations/automations.ts:30`)
- `SOURCE_LABELS`, `XR_MODE_LABELS` (`briefing/briefingShared.ts`, last lines)
- `DictationLanguageSetting` (`voice/dictationText.ts:41`)
- `SHERPA_RUNTIME_FILES` (`voice/recognizerEngine.ts:38`; `webpack.config.js:95` has its own list)
- `countSessionsNeedingInput` (`features/ai-agents/commands/agentFlowCommands.ts:58`)
- `describeEndpoint` (`packages/local-models/src/servers.ts:103`)
- `PageElement` (`agent-prompts/pageElements.ts`)
- Do not delete: `JSONRPC_PARSE_ERROR` (`mcpProtocol.ts:19`). Use it in `mcpStdioTransport.ts:34`, which writes `-32700`.
- Paused feature, decide with its owner: `FORECAST_FEATURE_COUNT`, `TEAM_AUTHOR_NAMES`.

### AI-20 Exports only tests use | dead | risk low | optional, ~60 lines
- Candidates: `refactorMarkers`, `refactorPlaceLabel`, `isRefactorRefusal` (`agent-prompts/handsRefactor.ts`), `interruptPending` (`messageQueue.ts`), `placeholdersIn` (`promptTemplate.ts`), `AGENT_FLOW_REPLAY_EXTENSION`.
- Keep as useful test seams: `parseClaudeCodeTranscript`, `parseCodexRollout`, `parseForecastLog`, `createLinkedTransports`, `clearBuildingTalkCache`, `functionsSettled`, `rebuildNow`, `listWorktrees`, `lastReply`; `userConfigManifest` (it keeps the plugin manifest equal to the list).
- `learnedRiskFor`: only a test calls it, but docs and a comment (`forecastService.ts:343`) say the climate reads through it. The comment is wrong; the feature is paused.

### AI-21 Stale comments | stale | risk none | ~15 lines
- `agent-context/analysisQueries.ts:22-23`: names `core/agent-context/mcpServer.ts`, which does not exist (`codexrMcpServer.ts`), and "branch `ide`".
- `agent-context/queryArgs.ts:3`: "branch `ide`".
- `agent-context/agentDataTools.ts` header: "the VS Code extension registers no MCP server"; since #1215 `codexrMcpProvider.ts:92` offers it when any data kind is on.
- `K/runtime/sceneStop.ts`: "Kept free of the core", but it re-exports from the core.
- `building-talk/aiAnswer.ts`: the doc comment of `parseBuildingAiAnswer` sits above `cleanAnswerText`.

### AI-22 `KitRuntime` does too much | oversized | risk med | 870 lines, no net change
- `K/runtime/kitRuntime.ts` starts the core, launches, follows Agent Flow, opens the network, shares, measures turns, answers other chats and keeps the scene record.
- Extract, one commit each: scene record and link to other chats (`:762-840`, `:862`), headset access (`:612-655`, `:843-860`), Agent Flow follow (`:387-448`).
- No test names `kitRuntime`; `K-test/{launcherCommands,share,sceneLink}.test.cjs` go through the launcher. Characterize `publish()` and follow first. Do it last.
- `K/mcp/launcherCommand.ts` (538): could split command handling from tool definitions. Lower value.

### AI-23 Serial queue and per-key lock | duplicate | risk low | -25 lines
- `worktrees/worktreeManager.ts:~347` `withRepoLock` = `I/main/checkpoints/checkpointStore.ts:~153` `withProjectLock`; `I/main/analysis/sceneShare.ts:67` `SerialQueue` is the unkeyed form.
- Change: `X/core/host/serial.ts`. Covered by `I-test/worktrees.test.ts`, `sessionChanges.test.ts`.

## Suggested order
1. AI-1, 2, 3, 4, 5, 24: bugs, test first.
2. AI-19, 21: dead and stale.
3. AI-10, 12, 15, 16, 17, 23: low risk.
4. AI-6, 7, 8, 9, 14, then 11 and 13: medium risk, small steps.
5. AI-22 last. AI-18 and 20 only in passing.

Rule for the new modules: the IDE loads core with Node's type stripping, so no parameter properties, enums or namespaces.

## Looked at and fine
- Agent voice mailbox: one implementation shared by kit, IDE and extension; `agentVoiceChats` and `terminalChats` share it. `engineWorker.ts` is shared.
- MCP protocol, `agentActions`, `kitSettings` (one list feeds the manifest, the environment and the command), `scenePreferences`.
- `packages/{connectors,mcp-config,experiment-mode,local-models}`: one definition each, thin hosts on top. `mcp-catalog`, `connectorsStatus` and `experimentMode` are proper adapters.
- `building-talk/fileHistory.ts` reuses the forecast log parser and `gitLineStream`.
- `automations`: engine, measure and trigger shared by both hosts.
- Redaction: three functions, three jobs. `agentFlowReplay.redactAbsolutePaths` removes any path, `export/localPaths.ts` renames known ones, `server/remote/guestView.ts` is reversible. Secrets have one redactor (`I/shared/output.ts`). Do not merge.
- `agentFlowGuestView.ts` copies fields by name on purpose, so a new field cannot leak.
- `claudeCodeChats` deletion checks, `claudeSessionContinuity`, `worktreeManager` hook and merge safety.

## Not looked at, or only sampled
- Read only by outline or grep: `agent-transcript/{transcriptMarkdown,transcriptSearch,turnNavigator}`, `agent-board/sessionInbox`, `agent-prompts/{promptLibrary,instructionsDraft,nextPrompts,pagePicker}`, `agent-flow/{shellCommandClassifier,acpSessionEvents,agentFlowReport,agentFlowFloors,agentFlowLayout}`.
- Not reviewed: forecast mathematics (`forecastBuilder`, `cityClimate`, `testEvidence`), `futuresPage`, `localPreviewProxy`, `experiment-mode` view and session, `importConfig.js`.
- Browser runtimes under `templates/`, and the IDE beyond its use of these modules.
- Nothing was run on Windows or macOS. AI-13's wrong-path case and AI-24 come from reading only.
