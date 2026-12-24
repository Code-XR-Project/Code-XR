# Second code audit and cleanup (December 2026)

Asked for by the maintainer on 2026-12-23, after the VS Code extension and `/code-xr` were brought level. Same method as the November cleanup ([`../REPORT.md`](../REPORT.md)): audit, list, do it part by part, compare before and after.

**The rule: no functionality is lost and nothing behaves differently**, except the bugs of section 4, which are fixed one by one in commits of their own.

- **Before** = `c12b9c8a3`: `feature/agent-kit` plus #1216, #1234, #1235 and #1237.
- **Work branch** = `claude/project-thread-7njuie`. The areas work on branches of their own and are merged into it.
- **Result** = [REPORT.md](REPORT.md). **Comparison** = [before-after.md](before-after.md).

## 1. State of the code

The code doubled since November (49,000 to 106,000 lines in the extension's `src/`) and stayed clean:

| Measure | November, before cleanup | November, after | Now |
|---|---|---|---|
| Copied text in the TypeScript core | not measured this way | not measured this way | 0.13 % |
| Functions over CCN 20 | 10 | 0 | 0 |
| `any` | 219 | 84 | 82 |
| `console.*` | 1,646 | 2 | 2 |
| Two-way folder pairs | 9 | 4 | 3 |

So this is not a rescue. What the five audits found is mostly the same job **written twice in different words**, an estimated 2,700 lines nothing uses, and a few files that grew too big.

## 2. The five audits

| Report | Covers |
|---|---|
| [`audit-servers.md`](audit-servers.md) (SRV) | Servers, sharing, people, the Agent Kit |
| [`audit-analysis.md`](audit-analysis.md) (ANA) | Analysis, charts, export, history, sidebar, Python backend |
| [`audit-xr-scene.md`](audit-xr-scene.md) (XR) | Everything that runs in the browser |
| [`audit-ai-agents.md`](audit-ai-agents.md) (AI) | Agent sessions, voice, data for agents, `packages/` |
| [`audit-ide.md`](audit-ide.md) (IDE) | `apps/ide` |

They were written on a trial merge that had lost part of Active Servers. **SRV-1 and ANA-B1 are faults of that trial merge and do not exist in the before version**: `confirmSharing`, `confirmGuestsReadChat`, `setGuestsReadChat` and `openServerWhereLaunched` are alive. Line numbers can be off by a few; look for the name.

## 3. The list, by part

In this order inside each part. Everything not named here stays as it is.

| Part | Does | Leaves out |
|---|---|---|
| **A. Servers and Agent Kit** | SRV-13, 16, 3, 12, 4, 2, 6, 7, 9, 10, 15 (then the split of `kitRuntime.ts`, = AI-22) | the shared helpers of SRV-14 (part F) |
| **B. Analysis, sidebar, backend** | ANA-1, 2, 6a, 10, 16, 3, 9, 12, 14, 8 (not its Git runner), 11, 4, 5, 13 | 6b and 15 (much risk, little gain), helpers of ANA-7 (part F) |
| **C. XR scene** | XR-11, 8, 7, 2, 3, 5, 4, 1, 9, 12, 14 | XR-6 and XR-10 (they change behaviour), XR-13 except in passing |
| **D. AI agents and voice** | AI-19, 21, 10, 12, 15, 17, 6, 7, 14, 13 | AI-20; AI-8, 9, 11, 16, 18, 23 (part F); AI-22 (part A) |
| **E. IDE** | IDE-13, 14 (only "no reference at all"), 16, 1, 2 step 1, 6, 4 (unused members), 12, 8, 5, 9 | splits of `editorGroup.ts` and `main.ts` (no tests to protect them), IDE-15 (the maintainer decides), IDE-7 (part F) |
| **F. Common utilities, last** | One home for: "is this path inside that folder", atomic JSON files, the Git runner, `escapeHtml`, the error text, cookies and keys, serial queues (AI-8, 9, 11, 16, 23; ANA-7; SRV-14; IDE-7), plus the repository's own docs, `CLAUDE.md`, skills and finished spikes | |

Parts A to E own these folders, so that they can run at the same time:

- **A**: `apps/agent-kit`, `core/{server,remote-access,collaboration,host,xr}`, `features/{active-servers,servers,collaboration}`, `app/{host,startup}`; in the IDE `main/analysis/{sceneShare,analysisService}.ts`, `main/codexr/serversService.ts`, `main/core`.
- **B**: `core/{analysis,charts,export,history,dependencies,drilldown,metrics,python-env}`, `core/automations/commitMeasure.ts`, `features/{analysis,visualization-settings,visualize-data,examples,python-env,learn-more,metrics-in-editor}`, `platform`, `shared`, `app/{sidebar,commands}`, `backend`.
- **C**: `apps/vscode-extension/templates`.
- **D**: the other `core/*` and `features/*` folders, `app/mcp`, `packages`.
- **E**: the rest of `apps/ide`.

A change needed in another part's folder is limited to imports and call sites. Moving a file that another app imports updates that app in the same commit.

## 4. Bugs found on the way

Each is reproduced by a failing test first, then fixed in its own `fix:` commit. One that cannot be reproduced is not fixed, only recorded.

- **A**: SRV-8, SRV-11, SRV-5 (guests get the goodbye on every way of stopping), AI-1, AI-24.
- **B**: ANA-B2 to B7, B9, B10, B12 to B15. Recorded only: B8 (metrics would change), B11 (a design decision).
- **C**: XR-B1 to B4.
- **D**: AI-2 to AI-5.
- **E**: IDE-B1, B2 (with IDE-3), B3 (IDE-2 step 2), B4 if it reproduces.

For the maintainer to decide, not touched: `codexr --lan` serves the whole network without a key; the IDE's developer tools never appear (IDE-15).

## 5. Protocol for every commit

1. Read the finding and check it again on the current code. If it is no longer true, or the change turns out not to be an improvement, leave it and say so.
2. Deleting: the four checks of `.claude/skills/cleanup/SKILL.md` section 2, over `apps`, `packages`, `templates`, `acceptance` and `backend`.
3. Reshaping: name the tests that cover it. If they do not cover what could break, write the characterization test first, green on the old code, in a commit of its own.
4. One finding or one step of it per commit, with its id in the message. No "while I was there".
5. Never weaken, skip or delete a test to get green. A test that reads source text is retargeted, not loosened; a test goes only when the code it tests goes.
6. After each commit the narrow tests; after each finding the whole gate of the workspaces it touches.
7. Paused features (Code Forecast, Alternative futures, briefing, file risk, Ask This File) are not dead code. Published command ids, settings, stored keys and message texts do not change.

Then each part writes `part-<letter>.md` here: what was done, what was left and why, before and after numbers, tests run, and what a person should look at.
