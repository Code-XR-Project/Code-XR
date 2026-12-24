# Chat sync with the agents' own tools (#953)

Adrián's direction (12 December 2026): you either run your AI inside Code-XR while you watch the visualizations, or keep working in Claude Code, Codex, Antigravity or any other tool, and the chats are the same in both places, in both directions, only if you allow it.

The rule that decides everything: **each tool's own session store is the source of truth.** Code-XR never keeps a second copy of a synced conversation to reconcile and never writes into another tool's files. It may watch a tool's session folder for timestamps; the contents are always read by the agent itself, over ACP (`session/list` to list, `session/load` to read a conversation). This extends manual import (#298) and Claude Code continuity (#431, #456, see `claude-session-continuity.md`).

## Simple by default (#984-#987, night of 12 December 2026)

Adrián tested the flow on 12 December and found connecting a Code-XR chat with Claude Code or another tool confusing and unreliable. Walking it as a first-time user showed, for one Claude Code chat: a native question about claude.ai before the first chat even started, a second native question when pressing Share, sync off by default behind a third native question, an Import chats button that duplicated sync, two header buttons for the same thing (Share on claude.ai and Open in), and an Open in menu where a third of the entries were apps that can never open a chat. Now:

| Before | Now |
|---|---|
| Sync with Claude Code and Codex off by default; turning it on asked in a native dialog | **On by default**, no dialog (#985). It only reads the tool's own local session list; nothing leaves the computer. A missing or signed-out Codex makes the pass do nothing. The switch stays in Settings > Agents and the agent card |
| Import chats always shown | Hidden while sync is on (sync lists the folder's chats by itself) |
| Native question "Continue your Claude Code chats on claude.ai automatically?" on the first Claude Code chat | **Nothing asked when a chat starts** (#986). The first **Open in > claude.ai** asks once: This chat / Every chat / Cancel. "Every chat" stores `always`, so later chats start shared without a click (the automatic behaviour of #456) |
| Share on claude.ai header button + Open in menu | **One entry point**: Open in. Once shared, the **On claude.ai** badge opens a menu: Open on claude.ai, Copy link, Stop sharing |
| Open in listed Claude Desktop, Codex for VS Code and Antigravity as "Not possible" | They are gone (#984). Each host lists only what works on this computer: terminals whose CLI is there, Claude Code for VS Code only when its extension folder exists, the Codex app only where it is installed (`Codex.app`, the `codex:` link handler), claude.ai only when the agent offers Remote Control and the setting is not Never. A Remote Control failure that names an API key or a missing sign-in turns claude.ai into one disabled line telling to sign in with a claude.ai account |
| Open in > claude.ai on a reopened chat with `always` failed with "Invalid request: Remote Control is already being changed" and left the chat in error, with `/remote-control` shown as a message | Fixed (#987, below) |

In the VS Code extension the same rules apply through the same core: AI AGENTS > Agent chats syncs by default (no modal), Open in lists only `usableOpenTargets` (the CLI on PATH, Claude Code for VS Code when that extension is installed, the Codex app where found, claude.ai only when the `claude` CLI is there), and the first Open in > claude.ai asks This chat / Every chat, where Every chat writes Claude Code's own `remoteControlAtStartup` (as the AI Agents switch does). The app detection is shared too (`core/chat-sync/openInEnvironment.ts`).

### The "already being changed" bug (#987)

Not a random race. Claude Code's ACP adapter (0.117.1, `connectAtStartup` in `dist/v1/remote-control.js`) connects Remote Control by itself right after `session/load` when asked to (`remoteControlAtStartup`, or a rollout: `remote_control_auto_enable` in its initialize result) and holds the session's prompts until its notice is sent; a `/remote-control` arriving meanwhile is refused with `inFlightMessage` (`dist/adapter-command.js`). The IDE's Share / Open in > claude.ai on a chat whose agent was stopped started the agent with Remote Control and immediately sent `/remote-control` as an ordinary prompt, so it was refused every time, and the refusal became a failed turn.

Now the IDE sends `/remote-control` outside the transcript (`RemoteControl` in `agentSessions/remoteControl.ts`: the adapter's answer is read from its agent text, which never reaches the chat), waits for the adapter's own `Remote Control connected` notice when it started the agent with Remote Control, and treats an in-flight refusal (`isRemoteControlInFlight` in the shared core) as "wait for that change, then retry once". A second click joins the first change. Tests reproduce the adapter's hold (`agentSessions.test.ts`, `#987`). The VS Code extension never had the bug: it runs `claude --resume <id> --remote-control` in a terminal.

### Polish and cost (same night, second round)

- **Opening the link with no browser.** On a machine where no browser takes the link (the launcher fails, as in the cloud container), the status line used to print the launcher's raw error (`Error invoking remote method 'codexr:workspace:open-external-link': Error: Launcher "gio" ... failed with ...`). The chat view now gets the promise back (`openLink` returns it) and says *No browser opened the link. Click the On claude.ai badge and choose Copy link to paste it yourself.*; "Opened in claude.ai" is only said once the link really opened. The acceptance scenario checks the wording.
- **What sync on by default costs.** The watcher computes `storeSignature` every 3 s per open folder and tool (names and timestamps only). Measured in the container (Node 24, Linux, a Claude projects folder with 300 other projects): 200 sessions of this folder 1.7 ms per pass, 1,000 sessions 3.2 ms, 3,000 sessions 8.7 ms, all synchronous. The listing now carries the entry types (`withFileTypes`), so the other projects' folders cost no `stat` each: 1.2 / 3.0 / 7.3 ms. The rest is one `stat` per session file, which an append to a session needs to be seen; a file watcher could replace the polling, but it would change the behaviour on three OSes and was left out. Windows `stat` is slower; not measured.
- **Open in detection.** `findOnPath` costs about 2 ms (17 PATH folders) and the app detection about 4 ms, cached 30 s: nothing to do.

### Third round: no claude.ai account, and Stop sharing

- **Signed in with an API key.** When Remote Control answers "Could not start Remote Control: ..." with a reason that names an API key or a missing claude.ai sign-in (`needsClaudeAiSignIn`), the status line now says what to do (sign in with a claude.ai account from the agent setup) instead of repeating the raw reason, and Open in shows claude.ai as one disabled line saying the same. Acceptance scenario `ide-claude-ai-sign-in` drives it with the scripted adapter (a `scripted-rc-fail` file next to its projects folder: the IDE passes the agent only some environment variables).
- **Stop sharing** from the badge menu is checked in `ide-simple-chat-connection`: the badge goes, nothing appears in the transcript, the chat is not in error, and claude.ai is offered again.
- **VS Code extension:** an app link the system does not open (`openExternal` answers false) is said in a warning instead of doing nothing; Open in > claude.ai's one question, its "Every chat" (written to Claude Code's own settings, other keys kept) and Cancel are executed in `agentChatsCommands.test.cjs`.

### What stays unverified

- Codex and Gemini CLI have never been run with a real account here: Codex two-way sync, the Codex app link and `gemini --resume` come from their documentation and capabilities, not from a signed-in run.
- The text of Claude Code's Remote Control failure with an API key was not observed; `needsClaudeAiSignIn` matches the usual wording (API key, sign in / log in, subscription, unauthorized).
- Codex app detection on Windows relies on the app registering the `codex:` link handler, which it must do for the link to work at all.


## What was measured

Run in the container on 12 December 2026 with a throwaway `HOME` per agent, an ACP client written for the purpose (`initialize`, `session/list`, `session/new`, `session/list`, and for Claude Code `session/load`), no account signed in. "Measured" means it was run; "docs" means read in the vendor's documentation and not run here.

| Tool | ACP entry point (version) | Where it keeps sessions | Lists over ACP (`session/list`) | Reopens (`session/load`) | Chats started over ACP appear in the tool | Tool's chats appear over ACP |
|---|---|---|---|---|---|---|
| Claude Code | `@agentclientprotocol/claude-agent-acp` 0.117.1 | `~/.claude/projects/<folder with every non-alphanumeric as ->/<id>.jsonl` (or `$CLAUDE_CONFIG_DIR`) | Yes, without sign-in. Returns `sessionId`, `cwd`, `title` (first prompt), `updatedAt` (the file's modification time). Measured | Yes, replays user and agent messages. Measured | Yes: the adapter writes the same transcript the CLI writes (`claude --resume`, Claude Desktop). Measured for the file; the CLI picker reads that folder (docs) | Yes: a transcript written outside (as the terminal would) was listed and replayed. Measured |
| Codex | `@agentclientprotocol/codex-acp` 2.14.0 | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, indexed in `~/.codex/state_5.sqlite` (or `$CODEX_HOME`) | Yes once signed in (`Authentication required` before; with an API key it answers). Measured | Advertised (`loadSession: true`). Measured (capability) | Yes for sessions with at least one turn (a session with no message is not written). Rollouts are the CLI's own (`codex resume`). Docs + measured | Only sessions in Codex's own index: a hand-written rollout was not listed. Real Codex sessions need a ChatGPT or OpenAI account; not run here |
| Gemini CLI | `@google/gemini-cli` 0.73.0 `--acp` | `~/.gemini/tmp/<project>/chats/session-*.jsonl` | **No** (`Method not found: session/list`). Measured | Advertised (`loadSession: true`). Measured (capability) | Yes, saved where Gemini CLI's `/resume` and `--resume` look. Measured (file written on `session/new`) | No: ACP cannot list them |
| Antigravity | `agy acp` (proprietary binary, not on npm) | `~/.gemini/antigravity-acp/conversations` for ACP sessions; the app keeps its own | Reported as listing ACP-created sessions only (forum, Oct-Nov 2026) | Advertised, but Google's own reply (5 Nov 2026) says `session/resume` restores without history, and users report `session/load` replays nothing | Not documented | No: app chats do not reach ACP clients, and Google gives no date. Docs |
| OpenCode | `opencode-ai` 1.19.6 `acp` | SQLite at `~/.local/share/opencode/opencode.db` | Yes, without sign-in; a session made over ACP was listed at once. Measured | Advertised. Measured (capability) | Yes, same database (`opencode -s <id>` continues it). Measured (listing) + docs | Yes, same database. Measured (listing) |
| GitHub Copilot CLI | `@github/copilot` 1.0.125 `--acp` | `~/.copilot` | Yes, answers without sign-in (empty). Measured | Advertised. Measured (capability) | Needs a GitHub sign-in to create one; `copilot --resume` exists. Docs | Likely through `session/list`; not run with an account |
| Qwen Code | `@qwen-code/qwen-code` 0.29.10 `--acp` | `~/.qwen` (chat recording) | Yes, without sign-in. Measured | Advertised (`loadSession`, `resume`). Measured (capability) | Needs a model to create one; `qwen --resume` exists. Docs | Likely through `session/list`; not run with a model |
| Cursor / Grok Build | `cursor-agent acp` / `grok agent stdio` (binaries) | Their own stores | Not run (binaries need an account) | Not run | Not run | Not run |
| Devin / Windsurf | `devin acp` | Its own store | Not run | Not run | Not run | Not run |
| Kiro, VS Code Copilot Chat | No ACP agent for their IDE chats | Inside their IDE | No | No | No | No |

Two details that shaped the code:

- **Claude Code's `updatedAt` is the transcript's modification time, and the adapter itself writes to the transcript when it reopens a session and when it exits** (metadata lines, then the session's costs). So "the time moved" does not mean "someone else wrote". Code-XR keeps, per chat, the last time it accounted for and a window of its own writes (a turn, a reload, its agent exiting, plus 15 seconds); only a change newer than both is the tool's.
- **Codex has writer locks** (`~/.codex/thread-writer-locks`), Claude Code has none: two processes that resume the same Claude Code session interleave one transcript.

## Verdict per tool

| Tool | Verdict | Why |
|---|---|---|
| Claude Code | **Two-way** | Its adapter lists and reopens every local session of the folder, and the sessions it creates are the CLI's own. Built and tested. |
| Codex | **Two-way** (once signed in) | Same ACP surface, Codex's own index. Built; verified against Codex's capabilities and a scripted agent, not with a real account. |
| OpenCode | **Two-way, possible** | Lists and reopens over ACP, one database for the TUI and ACP. Code-XR has no OpenCode preset yet: it works as a custom agent once the IDE offers sync for custom agents (next step, not built). |
| Copilot CLI, Qwen Code | **Two-way, likely** | They advertise `session/list` and `loadSession`; not verified with an account. Same next step as OpenCode. |
| Gemini CLI | **One-way** (Code-XR to Gemini CLI) | Chats started in Code-XR are saved where Gemini CLI's `/resume` finds them, but its ACP mode cannot list its own chats, so chats started in Gemini CLI cannot appear in Code-XR without reading its files. |
| Antigravity | **Not possible today** | `agy acp` keeps ACP sessions apart from the app's, reopens them without history, and Google has no date for syncing app chats to ACP clients. |
| Cursor / Grok Build, Devin / Windsurf | **Unknown** | They have ACP agents, but could not be run here. If they advertise `session/list` and `loadSession` they fit the same design. |
| Kiro, VS Code Copilot Chat | **Not possible** | Their chats live inside their IDE with no protocol to list or reopen them. |

## What Code-XR does

### IDE

- **Settings > Agents > Sync chats with Claude Code / Sync chats with Codex** (`agents.chatSync.claude`, `agents.chatSync.codex`), off by default until #985 (on by default since, with no dialog). The same switch is in the agent's setup card (Chats view > Agents). Turning it on asks in a native dialog naming the folder (`~/.claude/projects`, `~/.codex/sessions`) and saying the tool stays the source of truth and removing a chat never deletes it there. Gemini CLI's card says why it cannot sync.
- With sync on, the IDE looks every 3 seconds at the **timestamps** of the tool's folder for each open, trusted folder (`storeSignature`: names and modification times, never contents). When they move, at most every 8 seconds, it starts the agent once, asks `session/list`, and:
  - adds the folder's sessions it does not have as chats, marked with the sync mark (the tool's chats), which read their history from the agent (`session/load`) when opened;
  - marks a chat the tool changed since the IDE last read it as **Updated in Claude Code**: its transcript is dropped and read again from the agent, at once if the chat is open in a window (the agent then lets go), otherwise when it is opened;
  - adopts the time of its own writes without marking anything.
- **New chats are the tool's own sessions from the start** (they already were: the IDE's chat is the adapter's session), so they appear in `claude --resume`, Claude Desktop or `codex resume`.
- **Continue in Claude Code / Continue in Codex** in the chat header opens the tool's own CLI in a terminal of the IDE (`claude --resume <id>`, `codex resume <id>`); the chat's More menu copies the command. The IDE lets go of the session first.
- **One writer at a time**: if the tool writes to a session while the IDE holds it open (its agent is running), the chat says so, the IDE stops its own agent instead of writing over the tool's turn, and reads the conversation again. During a turn running in the IDE nothing can be told apart, so nothing is decided.
- **Removing a chat from the list never deletes it in the tool** (the confirmation says so), and sync remembers it so it does not come back (`chat-sync.json` in the IDE's data folder: session ids only).
- Turning sync off keeps the chats, without the marks.

### VS Code extension

AI AGENTS > **Agent chats**: one switch per tool (`codeXR.agents.chatSync.claude`, `codeXR.agents.chatSync.codex`, the IDE's setting names; Gemini CLI shows why not), the workspace's chats of the synced tools (read with the Agent Flow readers: first prompt, cwd, timestamps), and per chat **Open in** (the official apps of its agent, see below; its first entry is the integrated terminal), **Open in Code-XR IDE** (starts the IDE on the folder; `codeXR.ide.path` or `code-xr-ide` on PATH) and **Show in Agent Flow** (the click). The extension hosts no agent, so it never writes anything.

### Shared core

`apps/vscode-extension/src/core/chat-sync/chatSync.ts` (tests in `test/ai_agents/chatSync.test.cjs`): the tools and their verdicts, the setting names, the continue commands with argument-safe session ids, the store folders and their timestamp signature, `planChatSync` (which listed sessions are new, which changes are the host's own, which are the tool's, and which are conflicts), and the extension's list over the Agent Flow readers.

## Open in an official app (12 December 2026)

Adrián asked for an option on each chat to open it in one of the official apps of its agent. **Open in** (chat header in the IDE; right-click a chat under AI AGENTS > Agent chats in VS Code) lists every official app of the chat's agent, including the ones that cannot open it, which say why instead of being left out (until #984: since then only the apps that work on this computer are listed, see above). The list, the links and the reasons are `openTargets` in the shared core, so both hosts show the same.

| Agent | App | How | Status |
|---|---|---|---|
| Claude Code | Claude Code (terminal) | `claude --resume <id>` in a terminal | Works (#431, #953) |
| Claude Code | Claude Code for VS Code | `vscode://anthropic.claude-code/open?session=<id>` | Documented link; VS Code must have the folder open, otherwise the extension starts a new chat |
| Claude Code | claude.ai and the Claude app | Remote Control (#431, #456), then the session's claude.ai link | Works with Claude Code's ACP adapter 0.110+ and a claude.ai sign-in |
| Claude Code | Claude Desktop | None | **Not possible**: its links (`claude://code/new`, `claude://claude.ai/chat/<id>`) start a new Code session or open a claude.ai chat, never an existing Claude Code session |
| Codex | Codex CLI (terminal) | `codex resume <id>` | Works (#953) |
| Codex | Codex app | `codex://threads/<id>` | Documented link (Codex app "Deep links"); not tried with a real account |
| Codex | Codex for VS Code | None | **Not possible**: the extension documents no link to a chat |
| Gemini CLI | Gemini CLI (terminal) | `gemini --resume <id>` | The ACP session id is the session UUID `--resume` takes (read in gemini-cli's source, not run with an account) |
| Gemini CLI | Antigravity | None | **Not possible**: it keeps its chats apart and cannot open one from outside |

The IDE builds every link in main from the chat's own session id (the page only names the app), lets go of its agent first as Continue in terminal does, and the Rust core opens only these two link shapes besides web links (`is_agent_app_link`, `host.rs`). In VS Code, the Claude Code link uses the running editor's own scheme (`vscode.env.uriScheme`), so it also works in Insiders or Cursor.

Sources (read 12 December 2026): code.claude.com/docs/en/vs-code (URI handler), code.claude.com/docs/en/deep-links, support.claude.com article 14729294 (Claude Desktop links), learn.chatgpt.com/docs/reference/commands (Codex deep links), geminicli.com/docs/cli/session-management.

## Limits

- The tool must be installed where the IDE finds it (the IDE's own package or PATH) and signed in where listing needs it (Codex). A failing pass is logged once and retried when the folder changes.
- Each pass starts the agent once (about a second for Claude Code's adapter). The 8-second floor keeps a running IDE turn from starting one per write.
- Sync is per folder and per tool, for the IDE's presets. Custom agents (OpenCode, Copilot CLI, Qwen Code...) are the next step: the same rules apply to any agent that advertises `session/list` and `loadSession`.

## Sources

Measured with the agents named above (npm, 12 December 2026). Antigravity: antigravity.google/docs/cli/conversations; discuss.ai.google.dev threads "agy acp server 1.2.1: persisted sessions can be listed but session/load replays zero history" and "ACP sync with other Agents (Zed, Air plugins in JetBrains IDEs)". Claude Code: code.claude.com/docs/en/sessions. ACP: agentclientprotocol.com/protocol/v1/session-list.
