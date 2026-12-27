# Code-XR for AI agents

![The command /code-xr typed in Claude Code opens a 3D city of the repository. Claude reads a file and its building lights up, writes a new file and a building goes up, edits another one, and runs the tests from a control tower.](media/code-xr-demo.webp)

**See your code as a city while your AI agent works on it.** Type `/code-xr` in a Claude Code chat: Code-XR measures the repository, opens it in your browser as a 3D scene, and shows live which files Claude reads, edits and searches. A VR headset or another device can join.

This is version 0.1.0, a **beta**. Expect rough edges, and tell us about them in the [Code-XR issues](https://github.com/Code-XR-Project/Code-XR/issues).

Do you work in VS Code? The same analyses, and more ways to see them, are in the [Code-XR extension](https://marketplace.visualstudio.com/items?itemName=aMonteSl.code-xr). The two do not need each other and have their own versions.

This repository only holds the plugin ready to install. The source code is in [Code-XR-Project/Code-XR](https://github.com/Code-XR-Project/Code-XR), folder `apps/agent-kit`.

## What you need

| | |
|---|---|
| [Claude Code](https://code.claude.com/docs/en/setup) | 2.1.355 or later for everything; older ones have fewer functions |
| [Node.js](https://nodejs.org/) | 20 or later, as `node` on your PATH. Claude Code can run without it, Code-XR cannot |
| [Python](https://www.python.org/downloads/) | 3.10 or later |
| [Git](https://git-scm.com/) | The chat must work in a Git repository |
| Internet | The scene loads its 3D libraries from public servers |

## Install

```bash
claude plugin marketplace add Code-XR-Project/code-xr-agents
claude plugin install code-xr@code-xr
```

While this repository is private, Git on your computer needs access to it. If the first command says that the authentication failed, sign in once with `gh auth login` and `gh auth setup-git`.

Restart Claude Code, open a chat in a Git repository and type `/code-xr`. The first time it asks before it creates its Python environment.

## Use

| Command | What it does |
|---|---|
| `/code-xr` | Analyses the repository and opens the scene, following this chat |
| `/code-xr help` | Lists every command |
| `/code-xr focus <file>` | Flies to the building of a file |
| `/code-xr replay` | Plays Claude's last turn again |
| `/code-xr turn` | What the last prompt changed, with the complexity before and after |
| `/code-xr hotspots` | The files with the most complexity and recent commits |
| `/code-xr share` | Who else can open the scene, with the link and a QR code |
| `/code-xr config` | Your settings; they are also in `/config` |
| `/code-xr stop` | Stops the scene |
| `/code-xr clean-chats` | Deletes this repository's old Claude Code chats, after asking |

The commands are answered without a model turn, so they cost no tokens.

## Who can open the scene

- **Your local network, by default.** `/code-xr` also gives a link and a QR code for a headset, a phone or another computer. Whoever has that link sees the files' names and measurements, the Git history and **the chat in Agent Flow**. `/code-xr share off` keeps the scene on this computer, now and later.
- **The internet, only if you say yes.** `/code-xr share internet on` opens a temporary link through Cloudflare. Each guest needs a code that you see, and they do not see the chat unless you allow it.

The link of the local network uses a certificate made on your computer, so the browser warns once. On macOS, and on Windows for ARM, install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) yourself to share on the internet.

What Code-XR reads, stores and downloads is in [PRIVACY.md](PRIVACY.md).

## Update and remove

```bash
claude plugin update code-xr@code-xr
claude plugin uninstall code-xr@code-xr
```

Uninstalling leaves `~/.codexr`, with the Python environment, the voice files and the analyses. Delete that folder to remove everything.

## Licence

[GPL-3.0](LICENSE). The third-party code inside the plugin and its licences are in `THIRD_PARTY_NOTICES.md`, in the plugin's folder.
