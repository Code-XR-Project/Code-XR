# Holiday audit, December 2026

Audits in cycles, bug fixes and changes that help the code grow, done while nobody can test by hand. It starts from everything that is waiting for the maintainer: the cleanup (#1247), the people panel (#1234), the VS Code parity (#1235), the voice between people (#1237) and the test branch.

Working branch: `audit/holidays-2026-12`. On December 26 the maintainer asked to stop and to merge everything into `v1.3.0` (#1534). The result is in [REPORT.md](REPORT.md).

Epic: #1249. Stories: sharing #1250, Agent Flow #1251, analyses #1252, `/code-xr` #1253, IDE and integration #1254.

## Areas

| Area | Owns | Report |
|---|---|---|
| Sharing, people and voice | local servers, tunnel, rooms, invite codes, people panel, voice between people | `sharing.md` |
| Agent Flow and the XR scene | `core/agent-flow` (but for the chat readers), `templates/components/codexr/agent-flow`, `templates/components/common`, video call and chat panel | `agent-flow.md` |
| Analyses and VS Code | Python backend, metrics, cache, auto-analysis, exports, LivePanel, DOM, the extension's own UI | `analysis.md` |
| `/code-xr` and the AI agents | `apps/agent-kit`, `core/agents`, `core/agent-context`, hooks, MCP, agent chats and their readers (`agentTraceSources`, `transcriptPeek`, `jsonlTail`, `claudeCodeChats`), `voice/agentVoiceMailbox` | `agents.md` |
| IDE and integration | `apps/ide`, `core/common`, CI, joined runs, the final report | `ide.md`, `REPORT.md` |

Code that belongs to another area is changed by its owner. If that is not practical, tell the owner before the change.

## One round

1. Audit one part of the area with fresh eyes and write down what was found.
2. Reproduce each bug. Something that cannot be reproduced goes in the report as a suspicion, not as a fix.
3. Write the test that fails, then the fix, in one `fix:` commit per bug.
4. Look at the whole diff again as a reviewer who did not write it, then run the gate (`npm test`) and the harnesses of the area.
5. Open one pull request per round against `audit/holidays-2026-12` and tell the integrator when its checks are green.

An area ends after two rounds in a row with no new bug of importance.

## Rules

- No functionality is lost and no new feature is added. A choice about how the product behaves is left to the maintainer, in the report.
- Paused features (Forecast, Futures, briefing, file risk, talking to buildings) are not dead code.
- A fix in shared code reaches VS Code, the IDE and `/code-xr`: check the three. Shared modules have no enums, namespaces or parameter properties, because the IDE loads them as they are.
- Look in `core/common` before writing a helper.
- A change made for scalability needs a number: what was measured, with how much data, before and after, and how to repeat it. Without a clear gain it is not merged.
- One issue per bug, as a sub-issue of the area's story. Bugs too small for a story of their own can share one.
- Tests are not skipped or loosened to get a green run. Browser harnesses of Agent Flow run section by section; the full one fails in the cloud, before and after.
- `CHANGELOG`: one line per bug that a user could notice.
- `apps/vscode-extension/test/tooling/guardrail-baseline.json` is regenerated with `npm run guardrails:update` when it conflicts, never merged by hand.
- Commits, pull requests and issues carry no attribution to an AI tool.

## Area report

Keep it short: bugs fixed (issue, what the user saw, test), numbers before and after, suspicions that could not be reproduced, what could not be verified in the cloud, decisions for the maintainer, and the manual tests that are really needed.
