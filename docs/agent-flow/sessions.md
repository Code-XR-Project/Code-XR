# Agent sessions: running or ended, titles, deleting a chat

The session picker of the Agent flow controller (and the extension's AI
Agents list, the IDE's chat list) lists the agent sessions of the analysed
folder. This page says how a Claude Code session is told running from ended
(#1138), how it is titled (#1138), and how a chat is deleted from the picker
(#1139). The code is in the shared core, so the extension and the IDE behave
the same: `core/agent-flow/claudeCodeSessionRegistry.ts`,
`core/agent-flow/agentTraceSources.ts`, `core/agent-flow/claudeCodeChats.ts`.

## Running or ended (the LIVE badge)

While a `claude` process runs, Claude Code 2.1.x keeps a record of it in its
config folder: `~/.claude/sessions/<pid>.json` (or under `CLAUDE_CONFIG_DIR`),
with `pid` and `sessionId` among other fields. It removes the record when the
session ends: `/exit`, Ctrl+C, the end of a `claude -p` run. A resumed session
(`claude --resume <id>`) writes a record with the same session id. This was
checked by running Claude Code 2.1.353 in a terminal and watching the folder.

A Claude Code transcript (`~/.claude/projects/<folder>/<session id>.jsonl`)
is LIVE when a record names its session id **and** the record's process is
still alive (`process.kill(pid, 0)`, which works on Windows, macOS and Linux;
a crashed terminal leaves a record behind a dead pid, which does not count).
So:

- a chat ended with `/exit` stops being LIVE at once, even though its
  transcript was written seconds ago;
- a chat that is open but idle stays LIVE however long it waits;
- with no registry folder at all (a Claude Code older than the registry) the
  old rule applies: a transcript written in the last 3 minutes is LIVE.

The registry is read at most once a second. Codex sessions keep the
3-minute rule; IDE chats say themselves whether they run.

## Titles

A session is titled with the first prompt the person typed. A chat opened
with a slash command (`/code-xr`) starts with Claude Code's records of the
command, not a prompt: `<command-name>/code-xr:code-xr</command-name>`, the
command's text as a meta message, then the agent's tool calls. Those are
skipped; system reminders and the editor's `<ide_...>` context around a
prompt are removed from it. The listing reads on past the first 64 KB of a
transcript (at most 2 MB per listing, continuing from where the previous
listing stopped) until it finds the first typed prompt. When the chat has
none yet, its title is the command as typed (`/code-xr`, `/code-xr stop`).

The command also names its turn on the timeline, so the first turn of such a
chat reads `/code-xr` instead of having no label. Local commands such as
`/exit` or `/model`, which the agent never answers, open no turn.

## Deleting a Claude Code chat

Each ended Claude Code chat in the picker has a red **Delete** button where
the LIVE badge would be. Clicking it turns the row into "Delete this chat
from disk?" with **Yes** and **No**; only Yes deletes. The button is not
shown on LIVE rows, on Codex sessions or IDE chats, or on a page opened from
another machine (a room guest: the room also refuses the message).

Yes sends the room message `agent-flow-delete { sourceId }` (local viewers
only, like `agent-flow-open`). The host's Agent Flow service closes the
session first if it is the one open, deletes the chat with
`deleteClaudeCodeChats`, answers `agent-flow-deleted { sourceId }` and the
fresh list, and bumps the entity's `sourcesRevision` so other viewers of
this machine refresh too.

`deleteClaudeCodeChats` is also what the Agent Kit's `/code-xr clean-chats`
uses:

```ts
deleteClaudeCodeChats(options: {
  root: string;                            // the analysed folder
  sessionIds?: readonly string[] | 'all';  // default 'all'; 'claude-code:<id>' accepted
  exceptSessionId?: string | null;         // never deleted (the chat asking)
  claudeDir?: string;                      // default CLAUDE_CONFIG_DIR, else ~/.claude
  home?: string;                           // for the default config folder (tests)
}): {
  deleted: Array<{ sessionId: string; file: string; folder: string | null }>;
  skipped: Array<{ sessionId: string; reason: 'live' | 'excepted' | 'not-found' | 'unsafe' | 'failed'; detail?: string }>;
}
```

It deletes a chat's transcript and its side folder `<session id>/` (the
sub-agents' transcripts and saved tool results), and only when all of this
holds:

- the transcript is one the listing finds for the folder and its recorded
  working directory is the folder or inside it (the encoded folder name
  alone is lossy: `/a/proj` and `/a/proj-old` share a prefix);
- the session is not running (the registry, read fresh) and is not
  `exceptSessionId`;
- the transcript, its project folder and its side folder are real files and
  folders (not symbolic links) whose real paths are inside
  `<config dir>/projects`. Links inside the side folder are removed as
  links, never followed.

Nothing else Claude Code keeps (its file history, settings, other folders)
is touched.

## Manual test

1. In the analysed folder, start `claude`, type a prompt, then `/exit`. Start
   `claude` again (no `--resume`) and type a prompt. In the scene, Agent flow
   panel, press **Refresh**. Expected: the new chat has the red LIVE badge,
   the old one does not (no 3-minute wait).
2. Leave the new chat open without typing for 5 minutes and press
   **Refresh**. Expected: still LIVE.
3. Start a chat with `/code-xr` and, after the scene opens, type a prompt.
   Expected: the row is titled with that prompt, not "Claude Code session";
   a chat with only `/code-xr` is titled `/code-xr`. Open it: the first turn
   on the timeline reads `/code-xr`.
4. On an ended Claude Code chat, click **Delete**. Expected: the row asks
   "Delete this chat from disk?" with Yes / No. Press **No**: nothing
   changes. Press Delete, then **Yes**: the row disappears, the status says
   "Chat deleted.", and the transcript is gone from
   `~/.claude/projects/<folder>/`. If that chat was open, the table empties.
5. Expected: LIVE rows, Codex rows and IDE chats show no Delete; a guest's
   page in a shared room shows none either.
