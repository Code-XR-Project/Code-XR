# Code-XR Agent Kit

The Code-XR analysis inside AI agent chats and terminals, **without the VS Code
extension or the Code-XR IDE** (epic #1100, study:
[docs/agents/code-xr-in-agent-chats.md](../../docs/agents/code-xr-in-agent-chats.md)).

It is one Node program, `codexr`, built from the same core as the extension
and the IDE (`apps/vscode-extension/src/core`, which has no `vscode` import),
plus a Claude Code plugin that wraps it.

| Piece | Story | What it does |
|---|---|---|
| Headless host | K0 #1101 | `src/host/`: the core's `CodeXRHost` for a terminal (files under `~/.codexr`, prompts on the TTY, the system browser). Findings: [docs/k0-spike.md](docs/k0-spike.md) |
| `codexr` command | K1 #1102 | `analyze`, `serve`, `setup`, `status`, `open`, `stop`, `export`, `clean-chats`, `mcp` (below) |
| Action tools | K2 #1103 | `analyze_project`, `refresh_analysis`, `open_scene`, `focus_file`, defined in the shared core (`core/agent-context/agentActions.ts`) next to the 15 read tools of #632 |
| Claude Code plugin | K3 #1104 | `plugin/`: the MCP server and one command, `/code-xr` (#1110). Installed from [`code-xr-agents`](https://github.com/Code-XR-Project/code-xr-agents), private for now, or locally |
| In-chat city | K5 #1106 | `show_city` + the `ui://codexr/city` MCP App: an interactive isometric city drawn in the chat by clients that render MCP Apps |
| Agent Flow from the chat | KX1 #1124 | `/code-xr` opens the scene in Agent Flow, following the chat it was typed in, live |
| Codex and Gemini CLI | KX2 #1125 | The same `/code-xr` from the same bundle: `dist/codex/` and `dist/gemini-extension/` |
| Stop | KX3 #1126 | `/code-xr stop`, `stop_scene`, `codexr stop`, and a `SessionEnd` hook: no scene outlives the chat |
| No tokens | #1144 | `/code-xr` and its arguments run without a model turn: `plugin/hooks/launcher.js`, `src/mcp/launcherCommand.ts` (below) |
| More commands | KX5 #1148 | `/code-xr help`, `focus`, `replay`, `turn`, `hotspots`, `metrics`, `refresh`, `export`, `status` (below), and `codexr export` (part of K7 #1108) |
| Settings | KX6 #1154, KX7 #1168 | Rows in Claude Code's `/config` and `/code-xr config` (below): `src/settings/` |
| Share | #1166 | `/code-xr share internet on` (below): guests from other networks, one code each, without the chat |
| Clean chats | #1139 | `/code-xr clean-chats`, `clean_chats`, `codexr clean-chats`: delete this repository's old Claude Code chats, after a confirmation |

## Build and run

From the repository root:

```bash
npm ci
npm run build --workspace=code-xr-agent-kit   # dist/codexr.js, dist/view/, dist/claude-plugin/, dist/codex/, dist/gemini-extension/
node apps/agent-kit/dist/codexr.js help
```

```text
codexr analyze [folder]   Analyse (deep by default), serve the XR scene, open it; serves until Ctrl+C
codexr serve [folder]     The same without opening the browser
codexr setup              Create the Python environment (asks first: ~50 MB from PyPI, once)
codexr status             Is a scene running for this project, and where
codexr open               Open the running scene
codexr export [folder]    Analyse and save the scene as a folder that opens without Code-XR (--out <folder>)
codexr stop               Stop the scene another codexr process serves for this project
codexr mcp                MCP server on stdio (read tools + action tools + show_city); --read-only for the read tools only
```

The analysis needs Python 3.10+ and the Code-XR Python environment. Nothing is
downloaded without a yes: at a terminal `codexr` asks; through MCP,
`analyze_project` answers that the environment is missing and tells the agent
to ask the person, then to call it again with `setup_python: true`.

Servers bind to `127.0.0.1` unless `--lan` is given. Storage: `CODEXR_HOME`
(default `~/.codexr`), one folder per project under `projects/`.
`CODEXR_NO_BROWSER=1` never opens a browser (tests, CI).

## The repository people install from

`scripts/stageInstallRepo.cjs` writes `dist/install-repo/`: the plugin as built, the
marketplace file `code-xr`, and the pages of `install-repo/` (the README and the privacy
text people read). That is the whole content of `Code-XR-Project/code-xr-agents`, which
is written only by that script. Its workflow `release.yml` (source:
`install-repo/.github/workflows/`) takes a branch, tag or commit of this repository, builds
and tests the kit, commits the result there and tags it `code-xr--v<version>`. It is run
by hand and needs no secret.

- **The version** is the kit's own, from 0.1.0, not the extension's. It is in `package.json`,
  `plugin/.claude-plugin/plugin.json` and `KIT_VERSION`; the build stops when they differ, and
  a release stops when it is not higher than the last one, because Claude Code takes any
  different version as an update.
- **The plugin is committed, not attached as a zip**, so that installing uses the person's own
  Git access while the repository is private.
- **Licences.** `THIRD_PARTY_NOTICES.md` is written in each build from the packages webpack
  bundled. A new one without a licence file stops the build (`scripts/thirdPartyNotices.cjs`).

## Claude Code plugin (local install)

`npm run build` stages the plugin in `dist/claude-plugin/` (the bundle, the
scene templates, the Python backend: about 10 MB) and a local marketplace in
`dist/.claude-plugin/marketplace.json`.

```bash
claude --plugin-dir apps/agent-kit/dist/claude-plugin      # one session
# or, to keep it installed:
claude plugin marketplace add ./apps/agent-kit/dist
claude plugin install code-xr@code-xr-local
```

**After a rebuild.** Claude Code 2.1.353 reads a plugin of a local folder
marketplace straight from that folder: `claude plugin list` shows
`Read from: …/apps/agent-kit/dist/claude-plugin`, and `claude plugin update`
answers "nothing to update". So `npm run build` and then a restart of Claude
Code (or `/reload-plugins` in a running chat) is enough; a chat that keeps
running keeps the old command and MCP server. If `claude plugin list` shows
no `Read from:` line (older Claude Code, which ran the copy in
`~/.claude/plugins/cache/`), reinstall:

```bash
claude plugin marketplace update code-xr-local
claude plugin uninstall code-xr@code-xr-local
claude plugin install code-xr@code-xr-local
```

(`--plugin-dir` always reads the folder: a rebuild is enough there.)

**Why `/code-xr` works at all (#1126).** Claude Code names a plugin command
`/<plugin>:<command>`, here `/code-xr:code-xr`, and answers to the bare
`/code-xr` only because the command file declares `name: code-xr` in its
frontmatter. Without it (as before this fix), typing `/code-xr stop` at the
prompt gives `Unknown command: /code-xr` and `Args from unknown skill: stop`;
a bare `/code-xr` only seemed to work when the autocomplete filled in
`/code-xr:code-xr`. Checked on Claude Code 2.1.353, interactive and `-p`.
`/code-xr:code-xr stop` is the full form and always works.

**For now `/code-xr` is only the launcher (Adrián, 2026-12-21, #1120):** the
plugin's MCP server offers just `analyze_project`, `open_scene`, `focus_file` (Claude points at a
building, #1141, [docs](../../docs/agent-flow/pointing.md)), `stop_scene`
and `clean_chats`, whose answers give the scene's URL (or what was pointed at, stopped or
deleted) and nothing about the code. The data tools
(metrics, briefing, file risk, `show_city`) are paused by one switch,
`core/agent-context/agentDataTools.ts`, not deleted; `CODEXR_AGENT_DATA_TOOLS=1`
turns them on for one process. The rest of this README describes them as
they are when the switch is off.

**Since #1215 (2026-12-23) Claude may ask for three kinds of data**, each a row
of `/config` (and of `/code-xr config`), all on by default: what you last
selected in the scene (`claudeSeesSelection`, tool `get_scene_selection`), what
each of its turns changed according to Agent Flow (`claudeSeesTurns`,
`get_agent_turns`) and the hot spots and metrics (`claudeSeesMetrics`,
`get_hotspots`, `get_metrics`). Off, the tool is not offered;
turned on, it reaches Claude in the next chat. See
[docs/agents/code-xr-mcp.md](../../docs/agents/code-xr-mcp.md).

Then, in a chat working in a Git repository, type **`/code-xr`**: it does
what the Code-XR IDE does when a project opens (a deep XR analysis of the
whole project) and opens the scene in the browser, in Agent Flow following
this chat (below), with a link and a QR code for the local network; run again, it
reopens the running scene, from any chat of the project. The rest are
arguments of the one command, not commands of their own:

| Command | What it does |
|---|---|
| `/code-xr help` | Lists these commands |
| `/code-xr focus <file>` | The camera flies to the file's building, which stays marked. Desktop pages of this computer only; a headset keeps its view |
| `/code-xr replay [n]` | Agent Flow plays the chat's last turn (or last `n`) again, with Claude's long waits cut to 2.5 s |
| `/code-xr turn [n]` | What the last prompt changed (or the `n`th last): files, functions, and complexity before and after. Needs no scene |
| `/code-xr hotspots` | The ten files with the most complexity times recent commits |
| `/code-xr metrics <file>` | A file's measurements and its functions, the most complex first |
| `/code-xr refresh` | Measures the project again now, in the open scene. The scene already does it by itself a few seconds after a file is saved; this does not wait |
| `/code-xr share` | Who else can open the scene now, with the link and QR code (below, #1194). `on` and `off`: your local network, on by default. `internet on` and `internet off`: people on other networks, after a yes. `chat` and `kick <name>` are for those guests |
| `/code-xr export [folder]` | Saves the scene (city and dependency graph) as a folder any static web server opens. Default `~/codexr-exports/<project>-<date>` |
| `/code-xr config [setting] [value]` | Your settings (below): alone it lists them, with a setting its values, with a value it changes it. `config reset` puts all back |
| `/code-xr status` | The scene's address, how many pages show it, which chat it follows |
| `/code-xr stop` | Stops the scene |
| `/code-xr clean-chats` | Deletes the repository's old Claude Code chats, after asking (below) |

A `<file>` is its path, with or without Claude Code's `@`, or just its name when no
other file has it.
 Outside a repository it says so and does nothing. The agent
can still use the MCP tools when asked ("which file is riskiest?"). The plugin
has deliberately only this command (Adrián, 2026-12-21); its arguments were
added at his request (#1148). Its MCP server follows `CLAUDE_PROJECT_DIR`.

**Tab completes it (#1158).** While a `/code-xr` command is typed, the rest of it
shows dim after the cursor and a menu lists every match; Tab writes it. It
completes the commands, the files of the open scene (after `focus` and
`metrics`, by path or by name), and the names and values of `config`. The dim
text is not part of the prompt. `plugin/hooks/completion.js` draws it, and asks
the server once per command typed what there is
(`src/mcp/launcherCompletion.ts`, from the lists of `help` and `config`). It
needs Claude Code's hooks modules: checked on 2.1.355; on 2.1.352 and before
the fixed hint stays. A new command or setting completes by itself: a command
runs only if it is in `COMMANDS` (`src/mcp/launcherReports.ts`), the list of
`help` and Tab, and a new kind of argument fails `test/completion.test.cjs`
until it is decided what to offer for it.

**The command costs no tokens (#1144).** `/code-xr` and all its arguments are
answered before they reach Claude:

1. `plugin/hooks/launcher.js`, a Claude Code hooks module, takes the command
   (`command.run`), calls the `run_command` tool of the plugin's MCP server
   and prints its answer. Questions (create the Python environment, delete
   the chats, share the scene on the internet) are Claude Code's own dialog.
2. Where hooks modules are not available (older versions, or switched off)
   or cannot reach that tool (2.1.352 and before),
   the `UserPromptExpansion` hook in `hooks.json` calls the same tool and
   blocks the command with the answer. Claude Code prints it under
   "operation blocked by hook". There is no dialog: the answer names what to
   type to agree (`/code-xr setup`, `/code-xr clean-chats confirm`,
   `/code-xr share internet on confirm`, `/code-xr share chat on confirm`).
3. Only if neither hook runs (`disableAllHooks`, or a version without that
   event) does Claude read `commands/code-xr.md`, as before. It opens and
   stops scenes and cleans chats there; for the other arguments it only says
   that they need the hooks.

`run_command` is served only with `codexr mcp --launcher` and hidden from
Claude (`_meta.ui.visibility: ["app"]`). Measured on Claude Code 2.1.354 with
a local stand-in for the model API, and on 2.1.283 for the fallback: no
request for any of them. Before,
one command made 3 to 5 requests (about 90,000 to 125,000 input tokens, nearly
all cached context, and 150 to 500 output tokens).

**What the commands print is for the person, and Claude never reads it.** Some of
it is analysis data, which agents are not given (#1120). Checked the same way: the
requests that follow carry neither the output of `hotspots`, `metrics`, `turn`,
`status`, `share`, `export` or `focus`, nor that they were typed.

What the chat does carry afterwards: Claude Code's own record of a typed
command (a line with its name), and, the first time a chat opens the scene, a
short note telling Claude it can point at buildings (#1141). Both travel with
the person's next message and start no turn. Under the fallback of point 2 there
is no note; Claude then has only the description of `focus_file` to go by.

`/code-xr` can be the first thing typed in a chat, before Claude Code has
written its transcript: the scene then switches to the chat when the file
appears (`KitRuntime.followWhenStarted`).

**How `turn` knows the "before" (#1148, #1152).** A turn is one prompt of the person.
The `UserPromptSubmit` hook sends each prompt to the plugin's server before Claude reads
it (its answer is empty, so nothing is added to the prompt), and the server keeps how the
project's files are at that moment (`src/runtime/turnSnapshots.ts`). `turn` measures the
difference, whatever made it: Claude's edit tools, a script, `sed`, a formatter.

**Only what is typed opens the scene (#1162).** What the hooks tell the server by themselves
(a prompt, a changed setting) goes to a tool of its own, `plugin_event`, and `run_command`
runs nothing without `args`. The plugin can be updated while a chat is open: Claude Code takes
the new hooks, but the chat's server is the old one until it restarts. An old server ignored
the unknown `event` of `run_command`, ran a bare `/code-xr` and opened the browser at each
prompt or background notification. Now it answers that it has no such tool. After an update,
open a new chat to use the new version.

- It starts with the first `/code-xr` command in a repository; before that nothing is kept.
  For an older turn, the chat's transcript is read (`src/runtime/lastTurn.ts`): it has the
  files Claude's edit tools changed, not those of a shell command, and `turn` says so.
- A snapshot is a Git tree with an index and objects of its own in
  `~/.codexr/projects/<project>/turns/`. The repository's index, objects and history are not
  touched, ignored files stay out, and nothing leaves this computer. The last 20 turns of a
  chat are kept, for a week after its last prompt or until `clean-chats` deletes the chat.
- What anyone changes between two prompts counts: the person's own edits, or another chat
  working in the same folder.

**One scene per project (#1188).** Every chat has its own Code-XR server, but the project has one
scene. The server that opened it answers the project's other chats (`src/runtime/sceneLink.ts`: a
socket of this computer whose address and token are in the scene record), so `/code-xr`,
`share` and the rest act on the open scene from any of them. Typed there, `/code-xr` makes Agent
Flow follow that chat. The scene still belongs to the chat that opened it: it closes with that
one, the scene's microphone talks to that one, and only that Claude can point at buildings in it.
A server that is closing (after `/clear`, `/reload-plugins` or the end of its chat) is waited
for, so the next scene takes the same port. `turn` and `clean-chats` are about the chat they are
typed in.

**The local network (#1148, #1181, #1186).** `/code-xr` serves the scene to this computer over
HTTP and, with no question, to the local network over HTTPS, because WebXR in a headset
needs a secure page. It prints the link and its QR code; `/code-xr share` prints them again.
The pages open on this computer keep their address and their session, and the others join
their room (`core/server/networkListener.ts`, #1151). `/code-xr share off` closes it and
puts out who came in that way; it is the setting `network`, so every later `/code-xr` stays on
this computer until `/code-xr share on`.

- **One port.** The scene listens on 127.0.0.1 and this second listener on the computer's
  network addresses, so `http://127.0.0.1:3000` here is `https://192.168.1.20:3000` there.
  `off` leaves nothing listening for the network, and `on` takes the same port again. Only when
  another program has 3000 on the network is it the next free one.
- **The certificate** is the setting `certificate`, the three choices of the VS Code
  extension. This computer never needs one.
  - `code-xr` (default): one made here. The browser warns about it once.
  - `own`: yours, the PEM files in `certificateFile` and `certificateKey`. When they cannot be
    used it says why and serves with the one made here. When the certificate is for a name and
    not for the address, it prints the link with that name too.
  - `none`: plain HTTP. A headset shows the scene but cannot enter VR, and what is sent is not
    encrypted; it says so each time.
  Changed with the network open, it opens again at once on the same port and prints the link;
  who was in from the network opens it again. This computer's page and guests from the internet stay.
- **Being on the network is not enough.** The link ends in a random key, exchanged for a
  cookie. Without it (somebody who tries the addresses of a café's Wi-Fi) every address
  answers the same refusal, with nothing about the project. The key lasts until `share off`,
  `/code-xr stop` or the end of the chat.
- **Their name** (#1203). Another device is asked for a name before the scene, once per scene; it
  can enter without one and is User1, User2... (Usuario1 in a browser in Spanish, #1210). This computer is not asked: its name is the
  setting `name`.
- **Who has the link** sees the project's files and measurements, its Git history and the
  chat in Agent Flow (the prompts, the commands Claude runs), and can move things in the
  scene and change what everybody sees. They hear what Code-XR's voice reads of Claude, and each
  mutes it for themselves (#1191). They cannot talk to Claude, or open or change a file, never become host by themselves, and do not see the folders above the project.
- The address is that of the first real network adapter; WSL, Hyper-V, Docker and VPN ones
  are listed as alternatives (`core/server/lanAddress.ts`). On no network the scene opens
  the same, and it says so.

**What `export` leaves out (#1148).** Agent Flow and its data, which quote the
chat, and the Git timeline, which the VS Code extension's export asks how far back to
take. Everything else is the package of that export (`core/export/`).

**Where the city shows.** MCP Apps render in Claude Desktop (local servers
too), claude.ai (remote HTTPS servers only), VS Code Copilot Chat, Goose and
others. Claude Code in a terminal does not render them yet
(anthropics/claude-code#116997): there `show_city` answers in text and offers
the full scene in the browser. Showing the scene inside the terminal was
tried and left out (#1146,
[docs/agents/scene-in-terminal.md](../../docs/agents/scene-in-terminal.md)). Codex and the Gemini CLI are text-only
(below: the same `/code-xr` there).

## Agent Flow from the chat (KX1, #1124)

`/code-xr` opens the scene **directly in Agent Flow, following the Claude Code
session it was typed in, live**: the command passes its own session id
(`${CLAUDE_SESSION_ID}`) to `analyze_project` / `open_scene` as
`view: "agent-flow", follow: "<id>"`. The mode and the session are set on the
scene server before the browser opens, as room state, so a tab opened later
lands there too. When the session cannot be found (no transcript yet, another
folder), the scene follows the newest live session of the project and the
answer's `Agent Flow:` line says so; with no session at all it opens in its
default view. Details and the full `follow` table:
[docs/agent-flow/from-agent-chats.md](../../docs/agent-flow/from-agent-chats.md).

From a terminal: `codexr analyze --agent-flow` (the current agent session:
inside Claude Code its own, else the newest live one of the project) or
`codexr analyze --follow <claude-code|codex|newest|session id>`.

## Sharing across networks (#1166)

`/code-xr share internet on` lets people on other networks into the scene. The local network stays as it is, and who came
in from it too. It is the
Cloudflare Quick Tunnel of the extension and the IDE (`core/remote-access/`,
[CLOUDFLARE_REMOTE_ACCESS.md](../vscode-extension/docs/features/CLOUDFLARE_REMOTE_ACCESS.md)).

**It always asks.** The question says what a guest sees and Cancel comes first. If
`cloudflared` is not on this computer the same question offers its download (pinned
version, checked by SHA-256, with its size and origin). Nothing is downloaded or opened
before the yes. macOS has no pinned binary: there it says to run
`brew install cloudflared`.

| Command | What it does |
|---|---|
| `/code-xr share` | Who else can open the scene now. With the internet on: the link, its QR code, who is inside, who waits and their codes. Otherwise the local network's link and QR code, or that only this computer opens it. It changes nothing |
| `/code-xr share on` | Opens the scene to the local network, now and in later scenes |
| `/code-xr share off` | Only this computer: closes the local network, now and in later scenes, and the internet link when there is one |
| `/code-xr share internet on` | Asks, then prints the internet link and its QR code |
| `/code-xr share internet off` | Closes that link, puts out who came through it and leaves the local network as it was, on or off |
| `/code-xr share copy` | Copies the link: the internet's while it is on, the local network's otherwise |
| `/code-xr share copy code` | Copies the code of the last person who asked to enter |
| `/code-xr share chat on` | Asks, then lets guests from the internet read this chat in Agent Flow, and the conversation beside the shared screen (#1202). Without `on` it is the same |
| `/code-xr share chat off` | Guests from the internet read it no more (#1212). The local network still does |
| `/code-xr share kick <name>` | Expels a guest from the internet: they cannot enter again until you let them back in from the People panel of the scene (#1228), where you also see the codes |

**When the link works (#1179).** The command gives it in about five seconds, but Cloudflare
opens a new address later: 130 to 140 s in the tests that got there, more in others, and
nothing here makes it faster. Opened before, the link fails, and that network goes on
answering for a while that it does not exist. So the first answer has the link, the QR
code and a warning not to open them yet (#1180). Code-XR keeps checking; once it opens, a
notice and the status line say that the link is active. Another notice says when it stops working, for
example after the computer slept. How long a slow link took and what cloudflared warned of
are in the project's `codexr.log`, under `~/.codexr` (`core/remote-access/publicLinkCheck.ts`,
the same in the extension and the IDE).

**A split link (#1195).** A terminal narrower than the link prints it on two lines, and a copy of both
brings spaces along. The server ignores them; half a link is told that it is incomplete
(`core/remote-access/invitationLink.ts`).

**Copying it (#1197).** The links to send have a colour of their own, and in Claude Code's
full-screen layout a click copies them (`plugin/hooks/links.js`). In the other layout the
terminal keeps the clicks for itself: `share copy` does it there.

**Who gets in.** The link only opens a page to knock at. Each guest gets a six-digit
code that only the person sees (a row above the prompt and the status line in Claude Code, in
every chat of the project that was opened or ran `/code-xr share` while it is shared, #1211;
and `/code-xr share`), and passes it on. The scene only says who waits, never the code. It is copied like
the link (#1199): a click on it in the row above the prompt or in `/code-xr share`, or
`/code-xr share copy code`. A wrong code is
burnt and replaced, three times at most; then the guest has to knock again.

**What a guest gets.**

| Sees | Does not see | Can | Cannot |
|---|---|---|---|
| The city: names of folders, files and functions, their measurements and dependencies, and the Git history (commit messages and authors) | The code inside the files | Move, share their own screen and talk to the others | Talk to the chat by voice or text |
| Agent Flow: which file is read, edited or searched, and when | The chat's words: prompts, commands, titles, sub-agent and MCP names | Change which analysis everybody sees and start comparisons | Open or change a file, delete chats, choose another chat |
| The project folder's name, and any screen the person shares in the scene | Where the project is on this computer (the folders above it read `-`) | | Become the host by themselves |

After `share chat on` the words of the chat are seen too, with the conversation beside the shared screen (#1202), until `share chat off` or the end of the share. `off` takes the conversation from their page at once; the steps of Agent Flow that a page already has keep their words until it is loaded again.

**What a guest hears** (#1191). When the person talks to Claude from the scene, what Code-XR's
voice reads (Claude's messages while it works and its answers, prose only) sounds for everybody in
the scene. Guests get the sound, never the text, and each mutes it for themselves with **Mute sound**
under the shared screen. The question before sharing says so. `readAloud off`
reads nothing to anybody.

**Talking to each other** (#367). Everybody arrives with the microphone muted; whoever opens it is
heard by the rest of the scene, guests included. Only the person of this computer can give Claude a
prompt by voice, holding **V** or saying "Code XR" with the microphone open (#1227). Design:
`docs/voice/room-voice.md`.

**How it ends.** `share internet off`, `share off`, `/code-xr stop`, or closing the
chat. The tunnel process, the link, the codes and the sessions end with it,
and a new share is a new link. The guests' pages say that the session ended.

**Where it is.** `src/runtime/sceneShare.ts` (guests, codes, news),
`src/mcp/launcherShare.ts` (the command and its texts), `plugin/hooks/share.js` (toasts
and status line). What leaves for a guest is decided in one place of the core,
`core/server/remote/guestView.ts`, for every HTTP answer and every room message; Agent
Flow without the chat is a list of what may go (`core/agent-flow/agentFlowGuestView.ts`),
so a new field stays home until somebody adds it there.

Claude reads none of it: not the link, not the codes, not who came.

## Settings (KX6, #1154; KX7, #1168)

Search `Code-XR` in Claude Code's `/config`, or type `/code-xr config`. Both
change the same values, cost no tokens and hold for all your projects.

| Group | Settings | An open scene takes a change |
|---|---|---|
| Look | `environment`, `palette`, `backgroundColor`, `groundColor` | The next `/code-xr`, which makes the scene again |
| City | `chart`, `height`, `area`, `color` (the classic city, not Agent Flow's) | The next `/code-xr` |
| Analysis | `autoRefresh`, `refreshDelay` | At once |
| Analysis | `excludedFolders` (names, at any depth: `vendor, docs`) | The next `/code-xr` |
| Opening | `openBrowser`, `firstView` (Agent Flow or the city), `port` | The next `/code-xr` |
| Network | `network`, `certificate`, `certificateFile`, `certificateKey` (above, #1186) | The next `/code-xr` or `/code-xr share`; a new certificate at once when the network is open |
| Agent Flow | `realTime`, `speed`, `director`, `seeThrough`, `flowHeat` | At once; what you did not change stays as you left it in the scene |
| Your AI | `voice` (the microphone and the typed box), `voiceLanguage`, `readAloud` (all, answer, off), `aiFace`, `aiRobot`, `pointing` | At once |
| You | `name`, `avatar` | At once |

- **One list**, `src/settings/kitSettings.ts`. `userConfig` in `plugin.json` (the rows) and `env` in `.mcp.json` (what the server starts with) must equal it; `test/settings.test.cjs` compares them. The Agent Flow and AI ones, except `pointing`, come from `packages/user-preferences`, shared with the extension (`codeXR.agentFlow.*`, `codeXR.voice.*`) and the IDE; `excludedFolders` is `codeXR.analysis.excludedFolders` there.
- **Who stores them:** Claude Code, in its `settings.json` (`pluginConfigs`). `applySettings.ts` writes them to the core's own files under `~/.codexr`; `claude-code-settings.json` there keeps the last ones, so `codexr` in a terminal looks the same.
- **A running server** is not told by Claude Code, so `launcher.js` sends the values with each command, and at once when one changes in `/config`. Where Claude Code has no hooks modules, a change made in `/config` counts from the next chat, and `/code-xr config` changes this chat only and prints the `/config` line that keeps it.
- `network` off closes the local network at once; on, the next `/code-xr` opens it. `/code-xr share off` and `share on` change it. The internet is not a setting: `/code-xr share internet on` asks every time.
- Lists of values need Claude Code 2.1.271 or later.

## Stopping (KX3, #1126)

- `/code-xr stop` stops the scene of this chat's MCP
  server, or the one another `codexr` process serves for the project.
- `codexr stop` from a terminal: SIGTERM to the serving process (its pid is in
  the project's `scene.json`), waits up to 10 s, kills it only if it hangs.
- The MCP server stops its scene and exits when the client closes stdin, hangs
  up (SIGHUP), stops it, or its stdout breaks.
- The plugin's `hooks/hooks.json` runs `codexr stop --hook` on `SessionEnd`
  (not on `/clear` or resume): within the hook's 1.5 s budget it stops only
  the scene the ending session started, never another chat's.

## Cleaning old chats (#1139)

Agent Flow lists every Claude Code chat of the repository; old ones pile up.

- `/code-xr clean-chats` says how many chats it would delete and which it
  keeps, and asks in a dialog (Cancel comes first). Only "Delete" deletes.
  If Claude runs it instead (point 3 above), it calls `clean_chats` without
  `confirm`, asks you, and calls it again with `confirm: true` if you agree.
- `codexr clean-chats` from a terminal: the same count, then a y/N question;
  `--yes` agrees in advance. Without a terminal and without `--yes` it deletes
  nothing (exit 2).
- A chat is the repository's when its recorded working directory is the root
  or a folder inside it (`~/.claude/projects/<encoded cwd>/<session>.jsonl`,
  or under `CLAUDE_CONFIG_DIR`). Deleting removes the transcript and its
  `<session>/` folder (sub-agents, tool results). The chat running the command
  (the session id the hook gets, or `CLAUDE_CODE_SESSION_ID` for `codexr`) and live
  chats (written in the last 3 minutes) are always kept. Deleted chats can no
  longer be resumed with `claude --resume`.

The deletion itself is the shared core's `deleteClaudeCodeChats`
(`core/agent-flow/claudeCodeChats.ts`); `src/mcp/cleanChats.ts` is the kit's
thin adapter, the tool and the wording.

## Talking to Claude from the scene (#1159)

The scene's microphone talks to the Claude Code session open on that folder.
The plugin's hooks module `plugin/hooks/voice.js` (imported by `launcher.js`,
since Claude Code takes one hooks module per plugin) keeps a long-poll on the
app-only tool `voice_listen` (`src/mcp/agentVoice.ts`, served with
`--launcher` and hidden from the model) over the shared mailbox
`~/.codexr/agent-voice/` (`core/voice/agentVoiceMailbox.ts`). A sentence is
submitted as the person's own prompt (`$.prompt.submit({ asUser: true })`,
nothing added, no data tool switched on); its turn is recognised at
`turn.start` by its text and that turn's answer goes back with `voice_reply`,
for the scene to show and read aloud (prose only). What Claude writes between
tool calls during that turn goes back too (`turn.step`, `final: false`), so
the scene reads what it is doing before the answer. `voice_leave` runs on
session end. Without mods (an older Claude Code, or the rollout switch off)
the session is not announced and the scene offers no microphone. Design:
`docs/voice/README.md`.

## Codex CLI and Gemini CLI (KX2, #1125)

`npm run build` stages two more self-contained folders from the same bundle
(each about 10 MB: `lib/codexr.js`, the scene templates, the Python backend).
Neither is published. In both, the MCP server takes the project from the
folder the CLI runs in (there is no `CLAUDE_PROJECT_DIR` outside Claude Code).

**Codex CLI** (`dist/codex/`):

```bash
cat apps/agent-kit/dist/codex/config.toml >> ~/.codex/config.toml   # [mcp_servers.code-xr], absolute path to this folder
mkdir -p ~/.codex/skills
cp -r apps/agent-kit/dist/codex/skills/code-xr ~/.codex/skills/
```

Restart Codex in a Git repository and type **`$code-xr`** (or
`$code-xr stop`). The scene opens in Agent Flow following the newest
live Codex session of the project, which is the one you are typing in while
it works. It is a skill that only the person starts (`agents/openai.yaml`):
Codex took the custom prompts of before (`/prompts:code-xr`) out (#1379,
checked with 0.180). Delete `~/.codex/prompts/code-xr.md` if you had it.

**Gemini CLI** (`dist/gemini-extension/`):

```bash
gemini extensions link apps/agent-kit/dist/gemini-extension     # or: gemini extensions install <that folder> (copies it)
```

Restart Gemini in a Git repository and type **`/code-xr`** (or `/code-xr stop`).
The Gemini CLI keeps no transcript Code-XR can read, so the scene opens in its
default view and the answer says Agent Flow does not support Gemini sessions
yet. The extension carries one command, `commands/code-xr.toml`, with `stop`
as its argument (`{{args}}`), like the Claude Code plugin (#1110).

## Other MCP clients

Any client that starts a stdio server can use it:

```json
{ "mcpServers": { "code-xr": { "command": "node", "args": ["/path/to/apps/agent-kit/dist/codexr.js", "mcp", "--root", "/path/to/project"] } } }
```

## Tests

```bash
npm test --workspace=code-xr-agent-kit    # typecheck, lint, build, unit + stdio MCP tests
CODEXR_KIT_E2E=1 CODEXR_HOME=~/.codexr node --test apps/agent-kit/test/mcp.test.cjs   # + a real analysis
```

`test/cityView.test.cjs` renders the city with the official MCP Apps host
bridge (`AppBridge`, vendored in `test/vendor/`) in headless Chromium, clicks a
building and checks every message the view sends to the host. It skips where
no Chromium is installed; the `harnesses` CI job runs it for real.

## Layout

```
src/main.ts            the command
src/cli/args.ts        argv parsing (pure)
src/host/              headless CodeXRHost, paths
src/runtime/           KitRuntime: the AgentActions over the core (analysis queue, scene, focus, Agent Flow);
                       sceneStop.ts stops another process' scene (codexr stop, the SessionEnd hook);
                       lastTurn.ts, sceneExport.ts serve /code-xr turn, vr and export;
                       sceneShare.ts serves /code-xr share internet
src/mcp/               the MCP server: core tools + show_city + the view resource
src/view/              the city view (Canvas2D, no network) and its HTML template
plugin/                Claude Code plugin sources (commands/, hooks/, .mcp.json)
src/settings/          the settings: their list, and what each becomes in the core
codex/                 Codex skill source (skills/code-xr/)
gemini/                Gemini CLI extension sources (gemini-extension.json, commands/code-xr.toml)
scripts/stagePlugin.cjs  stages dist/claude-plugin, dist/codex and dist/gemini-extension
scripts/stageInstallRepo.cjs  stages dist/install-repo, the repository people install from
install-repo/          its README, privacy text and release workflow
licenses/              licence texts of bundled works that ship none
vendor/ext-apps/       @modelcontextprotocol/ext-apps 2.2.0 App SDK (MIT), bundled into the view
```

Third-party code: [THIRD_PARTY.md](THIRD_PARTY.md).
