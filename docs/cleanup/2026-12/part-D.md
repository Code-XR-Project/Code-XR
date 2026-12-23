# Part D: AI agents and voice (#1243)

Branch `claude/project-thread-g1bab1`, from `6f11d9c19`. Findings: [`audit-ai-agents.md`](audit-ai-agents.md).

## 1. What was done

| Item | Change |
|---|---|
| AI-19 | Eight exports and one method that nothing used are gone. The MCP stdio transport uses the named JSON-RPC error code. |
| AI-21 | Comments that named a file, a branch and a rule that no longer exist. |
| AI-10 | The IDE's chat diff is computed by the core's per-hunk review (`splitHunks`); its own copy of the algorithm is gone. |
| AI-12 | `core/artefacts/readings.ts`: paths, numbers, graph nodes and back-tests are read the same way by the agent queries and the briefing. One `readAnalysisArtefacts` for the four files that the risk, the briefing and "ask this file" each read on their own. |
| AI-15 | `core/common/jsonRecord.ts` (`asRecord`, `parseRecord`) for the transcript parsers, the chat readers, the MCP server and the voice protocol. A sub-agent's transcript is parsed once per line, not twice. |
| AI-17 | `core/common/lang.ts` (`Lang`, `langOf`) decides whether a tag is Spanish. The catalogues of texts stay as they were. |
| AI-6 | `core/agent-flow/sessionStores.ts` is the only module that knows where Claude Code and Codex keep their sessions. |
| AI-7 | `core/voice/localModelService.ts`: the speech model and the voice are one kind of service. Each one gives its files, its check, its engine and how it is warmed. |
| AI-14 | `core/agent-cli/claudeCli.ts` finds and runs the `claude` command, for voice interpretation, futures and both hosts. |
| AI-13 | `core/artefacts/analysisRows.ts` reads `data.json` for Agent Flow, the forecast and the futures. Each one still picks its own metrics. |

## 2. Bugs fixed

Each has a test that failed before the fix.

| Item | What a person saw |
|---|---|
| AI-2 | On Windows, with Claude Code installed as `claude.cmd` in a folder with a space in its path, Code-XR could not start it. |
| AI-3 | A letter such as `ñ` could come out broken when it fell across two reads of a chat, a transcript or an MCP message. |
| AI-4 | The review guidelines missed the changed files whose names have accents. |
| AI-5 | With `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set but empty, no sessions were found. |

The CHANGELOG is not touched here, so that the five parts do not collide: these four lines are for the integration thread to add.

## 3. What was left, and why

- **AI-20**: left out by the plan.
- **AI-19**, `FORECAST_FEATURE_COUNT` and `TEAM_AUTHOR_NAMES`: they belong to a paused feature.
- **AI-21**, the old comment in `agent-kit/src/runtime/sceneStop.ts`: part A's folder.
- **AI-13**, the two raw reads of `data.json` in the Agent Kit: part A's folder. They need the raw rows, so there is little to share.
- **AI-13**, a row with no `relativePath` in Agent Flow: its absolute `filePath` still gives a wrong path, as before. Whether such rows exist today was not established, so it is recorded and not fixed.
- **AI-14**, three other lookups on PATH: the one of `packages/connectors` is asynchronous and checks the executable bit, the language servers' one refuses `.cmd` on purpose, and `findIdeProgram` looks for two names in each folder.
- **AI-15**, `CodexChatReader` ends a turn only on `task_complete` while the trace parser accepts two more events: kept as it is. The `isRecord` helpers of other parts' folders are theirs or part F's.
- **AI-17**, `anonymousName.ts` (part A) and the IDE's `askFileLang` (part E) can call `langOf`: one line each.

One difference nobody should meet: a tag written `es_ES`, with an underscore, is now Spanish everywhere and not only in the briefing. VS Code never sends one.

## 4. For the other parts

- Files changed in other parts' folders. Agent Kit: one import in `kitRuntime.ts`. Extension: `core/server/analysis/lastTurn.ts` (imports, one parser call) and `app/host/vscodeAiInterpreter.ts` (imports). IDE: `shared/lineDiff.ts`, `renderer/agentFirst/chatModel.ts`, `main/agents/mcp/mcpTransports.ts`, `main/agents/tools/analysisQueries.ts`, `main/core/ideAiInterpreter.ts`.
- New folders: `core/agent-cli`, `core/artefacts`, `core/json`, `core/i18n`. Part F made `core/common` meanwhile; `core/json` and `core/i18n` are one small file each and could move there.
- `test/tooling/folderDependencies.json` will conflict on merge with any part that adds a folder: take both sides.

## 5. Before and after

| Measure | Before (`6f11d9c19`) | After |
|---|---|---|
| Tests, extension | 2,638 pass | 2,657 pass |
| Tests, IDE | 1,880 pass, 1 skipped | 1,882 pass, 1 skipped |
| Tests, Agent Kit | 114 pass, 3 skipped | 114 pass, 3 skipped |
| Lint | 0 errors, 151 warnings | 0 errors, 151 warnings |
| Extension `src/`, lines | 106,510 | 106,440 |
| Extension `src/`, functions | 9,254 | 9,229 |
| Source of all workspaces, lines | | 161 fewer (964 added, 1,125 removed) |

The skipped tests are the same ones before and after, and no test was removed.

The extension's core has eight files more and fewer lines: what was written twice is now in a file of its own.

**Same answers on real data.** One script ran both builds on the same inputs and compared everything they returned: 1,343 results, 4.6 MB. The two outputs are identical, byte for byte. The inputs were:

- every agent query, in both languages, on the sample analysis, on an incomplete one and on none;
- the file risk texts and "ask this file" on every file of the sample;
- a real Claude Code session of 4 MB: trace, chat messages, last turn and Agent Flow dataset;
- the forecast and the futures' base files on this repository.

**The real voice models (AI-7).** On Linux, the new service downloaded both models with their progress, spoke a sentence in English and one in Spanish, and wrote both down again. Given the same recording, the old and the new build write the same text. The voice itself never sounds twice exactly the same, in either build.

## 6. Tests run

- The whole gate (type checks, lint, unit tests of the extension, the IDE and the Agent Kit) on every commit that changes code. All green, with one exception that is not of this part: once, `#106: Cancel stops the batch reader` (`gitMaterializeDirectory.test.cjs`, part B) failed. It depends on a 20 ms timer: under load it also fails 3 times in 60 on the "before" commit, whose Git reader this part does not touch. The same commit passed when run again. The test should wait for the reader to start instead of for the clock.
- `npm run compile` for the extension and `scripts/build.mjs` for the IDE bundles: both build.
- New tests: how Claude Code is started and read, letters split across two reads, where the session stores are, the line diff against its first version on random texts, the language tag.

## 7. What a person should look at

None of this was run on Windows or macOS, with a real microphone, or with a real Claude Code answering. AI-2 was checked with a simulated Windows only.

1. On Windows: open an Agent Flow scene and talk to the chat, with the models already downloaded.
2. In the IDE: a chat edit shows its diff as before.
