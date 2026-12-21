# Morning 12-dic: ideas from modern agent IDEs

Epic #941 (`stream: morning-12dic`). All work lives on `experimental/night-11dic-ide` (IDE) and `experimental/night-11dic` (extension and shared core); nothing is merged into `ide` or `v1.3.0` yet. The reasoning behind each item is in `docs/ide/ai-ide-market-study.md` §9. Each feature keeps its shared logic in `apps/vscode-extension/src/core` and has a thin adapter in both hosts.

| Item | Issue | PRs (IDE / extension) | What it adds |
|---|---|---|---|
| D7 | #591 | #955 / #956 | Scene notes: a note on a building or district becomes a chip in the chat prompt and an amber marker in the scene. VS Code: *Copy Scene Notes as Prompt*. |
| M1 | #942 | #960 / #961 | Agent inbox: snooze (1 h, tomorrow 08:00, until it changes), "Snoozed" group, filter and sort, `Ctrl/Cmd+Shift+J` next chat that needs you, `Ctrl+[` / `Ctrl+]` between chats. VS Code: *Go to Next Agent Session Needing Input*. |
| M2 + D8 | #943 / #592 | #954 / #958 | Steering a running turn (`_session/steering`, fallback cancel then send), queued-message cards (Send now / Edit / Remove), side question in a read-only fork (`Ctrl/Cmd+K Ctrl/Cmd+B`). |
| M3 + M4 | #944 / #945 | #962 / #965 | Context meter with instruction files, attachments and MCP servers; *Draft / Improve AGENTS.md with an agent*. |
| M6 | #946 | #957 / (via #970) | Changes tab "Compare with": chat changes, last commit or a branch's merge base, with CCN/LOC/function deltas. VS Code: *Compare Branch Metrics Against…*. |
| M8 + M12 | #948 / #952 | #968 / #970 | Permission card with a diff and the metric impact (before → after, hotspot flag); finished turns collapse into "Worked for … · N steps · N files" (`chat.collapseFinishedTurns`). VS Code: *Show Metric Impact of Unsaved Changes*. |
| M9 | #949 | #975 / #976 | Local preview tab (loopback only, isolated webview) with an element picker that attaches selector, text, box and (Linux) a screenshot to the chat. |
| M10 | #950 | #966 / #969 | Automations: schedules, on commit, or a metric threshold after a commit, start an agent chat with a templated prompt. Trust gate, never auto-approves. VS Code: `codeXR.automations.metricThresholds`. |
| M11 | #951 | #959 / #964 | Local voice dictation in the composer (`Ctrl/Cmd+Shift+Space`), model downloaded only after consent, `chat.dictationLanguage`. VS Code: *Dictate Prompt*. |
| M13 | #953 | #971 / #967 | Two-way chat sync with the agent's own tool, opt-in per tool (see below). |

## M13: chat sync per tool

The tool stays the source of truth: Code-XR only watches folder timestamps and asks the agent itself (`session/list`, `session/load`). It shows "Updated in <tool>", lets go of a chat when the tool writes to it, and offers "Continue in <tool>". Details in `docs/agents/chat-sync.md`.

| Tool | Verdict |
|---|---|
| Claude Code | Two-way, built and verified. |
| Codex | Two-way when signed in; built, not verified with a real account. |
| OpenCode | Two-way possible, not built yet. |
| Copilot CLI, Qwen | Probably two-way; creating chats needs a login. |
| Gemini CLI | One-way only (no `session/list`). |
| Antigravity | Not possible today (app chats do not reach ACP). |
| Kiro, VS Code Copilot Chat | Not possible (no ACP agent). |

## CI fixes found on the way

- #972 (PR #974): the Tauri smoke read `.monaco-editor` while the Keyboard Shortcuts tab was active, where Monaco has no model. A smoke step that reads the editor must first activate a text tab.
- #973 (PRs #977 / #978): the pie/donut "settled" watch used the table's bar band (1.3 m) instead of the chart's own limit (2 m), so it refitted forever, also in real scenes.
- `ide-tauri.yml` does not run on pull requests into `experimental/*`; dispatch it by hand when Rust changes.
- `crop_of` in `src-tauri/src/preview.rs` is only used by the Linux screenshot, so it is `allow(dead_code)` on the other targets.

## Known partials

- Dictation not tried with the real model and a real microphone.
- Side question not tried on a real account; the fork's transcript stays in `~/.claude`.
- Preview screenshot is Linux only.
- Automations: wall-clock schedules are unit-tested only.
- Scene notes from an XR controller have no text; markers are lost on scene reload.
- The extension has no agent chat yet (#216), so M2, M8 and M12 only ship their shared rules or an export there.
- Several extension commands were unit-tested but not opened in a real VS Code window.
