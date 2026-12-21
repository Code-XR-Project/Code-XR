# One Claude Code session everywhere (#431)

Code-XR chats with Claude Code are Claude Code's own sessions. This page records how a session moves between Code-XR (the IDE and the VS Code extension), claude.ai/code (web), the Claude mobile app, Claude Desktop and the terminal, and what each move needs. Spike result of story #431 (epic #189), 2 December 2026.

## Where a session lives

| Surface | Where its sessions live | Sees local sessions? |
|---|---|---|
| Claude Code CLI, Code-XR IDE (through `claude-agent-acp`), Agent SDK | `~/.claude/projects/<encoded folder>/<session id>.jsonl` on the machine | Yes (`claude --resume`, IDE import #298) |
| claude.ai/code and the Claude mobile app | Anthropic's cloud (cloud sessions) | Only local sessions connected with **Remote Control** |
| Claude Desktop, Code tab | Its own list | Can resume CLI sessions itself; not synced with the web |

## Spike: Remote Control on an ACP session

Question: can a session that Code-XR hosts through the Claude Code ACP adapter be shared with claude.ai, or only one started by the interactive CLI?

Result: **yes, directly.** Read in the adapter source (`@agentclientprotocol/claude-agent-acp`, `dist/remote-control.js`, present since 0.110.0, checked on 0.114.0 of 1 December 2026):

- The CLI's own `/remote-control` is terminal-bound, so the adapter serves `/remote-control [name]` and `/remote-control off` itself, through the Agent SDK's `enableRemoteControl`, and lists it in `available_commands_update`.
- It answers without a model turn: `Remote Control is active. Continue this session from claude.ai/code or the Claude mobile app: <session URL>`, or `Remote Control is off.`, or `Could not start Remote Control: <reason>`.
- With `remoteControlAtStartup` in the Claude Code settings, it connects when the session starts and sends a `Remote Control connected` notice with the URL.
- A message typed on claude.ai or the mobile app reaches the ACP client as a `user_message_chunk`, followed by the agent's turn as usual.

So no fallback is needed in the IDE. The fallback that remains for hosts that do not run the adapter (the VS Code extension, which reads transcripts but does not host chats) is the CLI: `claude --resume <id> --remote-control` in a terminal.

## The moves

| From | To | How | Code-XR action |
|---|---|---|---|
| claude.ai/code | the folder (IDE, plugin, CLI, Desktop) | `claude --teleport <session_...>`: copies the conversation (compacted parts as their summary) and fetches the branch | IDE: Import from claude.ai; plugin: Import a chat from claude.ai |
| IDE chat | claude.ai and mobile | `/remote-control` on the chat's ACP session | IDE: Share on claude.ai (and Stop sharing) |
| Any local session of the folder | claude.ai and mobile | `claude --resume <id> --remote-control` | Plugin: Continue on claude.ai |
| Any local session of the folder | terminal | `claude --resume <id>` | IDE: Continue in terminal; plugin: Continue in the terminal |
| Terminal or Desktop session | IDE | ACP `session/list` + `session/load` | IDE: Import chats (#298) |

The shared rules (prompts, reply parsing, id validation, CLI arguments, consent text) are in `apps/vscode-extension/src/core/claude-sessions/claudeSessionContinuity.ts`; each host only adds its UI.

## Automatic continuity (#456)

Sharing chat by chat is still there, but the default way is that every Claude Code chat is on claude.ai without pressing anything. Claude Code already has the switch: `remoteControlAtStartup` in its user `settings.json` starts Remote Control with every session, and the ACP adapter honours it for a single session too when the client passes `_meta.claudeCode.options.settings.remoteControlAtStartup: true` on `session/new` or `session/load`. The adapter then sends a `Remote Control connected` notice with the claude.ai link, which `parseRemoteControlReply` already reads.

- **VS Code extension**: AI Agents > **Continue sessions on claude.ai automatically** (On/Off). Turning it on asks once, then writes `remoteControlAtStartup: true` into Claude Code's own `settings.json` (`$CLAUDE_CONFIG_DIR` or `~/.claude`), keeping every other key; turning it off removes the key. The extension keeps no setting of its own: Claude Code's file is the single source of truth, so the switch covers the terminal, Claude Desktop and the IDE as well.
- **Code-XR IDE**: setting `agents.claude.remoteControl` (`ask`, `always`, `never`; default `ask`). Until #986, on the first Claude Code chat with `ask`, a native dialog asked once and stored `always` or `never`; since #986 nothing is asked when a chat starts, and the first Open in > claude.ai asks This chat / Every chat (which stores `always`) / Cancel (see `chat-sync.md`, "Simple by default"). With `always`, every Claude Code chat (new or reopened) starts with Remote Control through the session `_meta`, and shows the **On claude.ai** badge with the link as soon as it connects. **Stop sharing** still ends it for one chat.

The shared helpers (`remoteControlSessionMeta`, `withRemoteControlAtStartup`, `remoteControlAtStartupIn`, the consent text) live in the same core module.

## Requirements and limits

- A claude.ai sign-in (Pro, Max, Team or Enterprise). API keys, Bedrock, Vertex, Foundry and a custom `ANTHROPIC_BASE_URL` do not support Remote Control or teleport. Team and Enterprise need an owner to allow Remote Control; ZDR and HIPAA organizations cannot use it. `disableRemoteControl` turns it off.
- Remote Control is the only network-facing step of a chat. It is off by default and every host asks before it turns it on. The code keeps running on this machine; messages and tool results go through Anthropic's servers.
- The process that hosts the session must stay running: closing the IDE chat (or the terminal) ends the remote connection.
- One writer per session: two processes that resume the same id interleave one transcript. Close the chat in one place before continuing it in another.
- Teleport needs the same repository (not a fork), a clean git tree and the cloud branch pushed.

Sources: code.claude.com/docs/en/remote-control, code.claude.com/docs/en/claude-code-on-the-web, code.claude.com/docs/en/sessions, and the adapter source named above.

## Manual test

Needs Claude Code signed in with a claude.ai account (Pro or Max) and the Claude Code adapter 0.110 or later (Update it in the agent setup of the IDE).

IDE:

1. Open a chat with Claude Code and send a first message. The header shows **Share on claude.ai** and **Continue in terminal**.
2. Press **Share on claude.ai**: a native dialog explains what is shared. Press Share. The chat gets the **On claude.ai** badge; clicking it copies the link.
3. Open the link on claude.ai/code or in the Claude mobile app and send a message there. It appears in the IDE chat marked **From claude.ai**, followed by Claude's answer, and Agent Flow follows it in XR.
4. Press **Stop sharing**: the badge goes away and the session is no longer reachable from claude.ai.
5. Press **Continue in terminal**: a terminal runs `claude --resume <id>` with the same conversation. Quit it, send a message in the IDE: the chat picks up what was done in the terminal.
6. In the agent setup of Claude Code, press **Import from claude.ai**, paste the link of a Claude Code on the web session of this repository and confirm. The terminal runs `claude --teleport`. Quit it, press **Import chats**: the session is in the list.

VS Code extension:

1. AI Agents > **Import a chat from claude.ai**: paste the link, confirm; the terminal runs `claude --teleport ...`.
2. Right-click a Claude Code session row > **Continue on claude.ai (Remote Control)**: confirm; the terminal runs `claude --resume <id> --remote-control` and prints the claude.ai link.
3. Right-click > **Continue in the Terminal** resumes it.

Automatic continuity (#456):

1. VS Code extension: AI Agents > **Continue sessions on claude.ai automatically**: confirm. The row shows On and `~/.claude/settings.json` has `"remoteControlAtStartup": true`. Run `claude` in a terminal: it prints the claude.ai link without any flag. Press the row again: Off, and the key is gone.
2. IDE: with the setting on `ask`, open a new Claude Code chat: the dialog asks once. Answer Yes: the chat shows **On claude.ai** with the link after the first connection, without pressing Share. Open another chat: no question, also shared. Set the setting to `never`: new chats are not shared.
