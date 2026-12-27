# Code-XR for AI agents

![The command /code-xr typed in Claude Code opens a 3D city of the repository. Claude reads a file and its building lights up, writes a new file and a building goes up, edits another one, and runs the tests from a control tower.](media/code-xr-demo.webp)

**See your code as a city while your AI agent works on it.** Type `/code-xr` in a Claude Code chat: Code-XR measures the repository, opens it in your browser as a 3D scene, and shows live which files Claude reads, edits and searches.

It is a new way to enjoy [Code-XR](https://github.com/Code-XR-Project/Code-XR), the tool that won the **Distinguished Artifact Award at IEEE VISSOFT 2025**.

- **No headset needed.** Any browser will do. With a headset, you walk through the same city in VR.
- **Your code stays with you.** The analysis runs on your computer, with no account and no telemetry. You decide [who else opens the scene](#who-can-open-the-scene).
- **No tokens spent.** Claude Code answers the `/code-xr` commands without asking the model.

## Install

```bash
claude plugin marketplace add Code-XR-Project/code-xr-agents
claude plugin install code-xr@code-xr
```

Restart Claude Code, open a chat in a Git repository and type `/code-xr`. The first time it asks before it creates its Python environment.

You need Node.js 20 and Python 3.10, or later ([details](#what-you-need)). Something fails? See [If something goes wrong](#if-something-goes-wrong).

This is version 0.1.0, a **beta**: expect rough edges, and [tell us about them](https://github.com/Code-XR-Project/Code-XR/issues/new?title=%5B%2Fcode-xr%5D%20&body=%2A%2AWhat%20happened%2C%20and%20what%20you%20expected%2A%2A%0A%0A%0A%2A%2AThe%20message%20you%20saw%2C%20if%20any%2A%2A%0A%0A%0A%2A%2AYour%20system%2A%2A%0A-%20Windows%2C%20macOS%20or%20Linux%2C%20and%20its%20version%3A%0A-%20Code-XR%20version%20%28%60claude%20plugin%20list%60%29%3A%0A-%20%60claude%20--version%60%3A%0A-%20%60node%20--version%60%3A%0A-%20%60python%20--version%60%3A%0A%0A%2A%2ALog%2A%2A%20%28optional%3A%20%60~%2F.codexr%2Fprojects%2F%3Cyour%20project%3E%2Fcodexr.log%60.%20It%20names%20your%20files%20and%20folders%3A%20remove%20what%20you%20do%20not%20want%20to%20share.%29%0A%0A).

## What you see

**Your project as a city, with Claude at work in it.** Each building is a file, each floor a function, and each ship is Claude or one of its sub-agents. The strip at the front is the whole chat, step by step.

<img src="media/agent-flow.webp" width="100%" alt="A city on a table. A new green building grows under a ship at the right, two more ships hover behind the city and another waits at the control tower. In front, a timeline of coloured steps.">

**The function it is changing.** It edits a file, and the function it touches lights up as a floor of the building.

<img src="media/claude-edits.webp" width="100%" alt="A small ship marked Claude Code over a building, with one floor lit in orange. A label says stageInstallRepo.cjs, Edit, plus 2 minus 15 lines.">

**A test that fails.** Commands run at the control tower, which turns red when one goes wrong.

<img src="media/failed-test.webp" width="100%" alt="The control tower and its ship in red. The label and the timeline show the test command that failed.">

**A call with Claude and its sub-agents.** Each one shows what it is doing. Type or talk to Claude from the scene, and read its answer beside it.

<img src="media/video-call.webp" width="100%" alt="A screen with four robots, one for Claude Code and one for each of three sub-agents, next to a chat with a question and the answer of Claude.">

**What the turn left behind.** Files, functions, lines and tests, when Claude finishes. The planets are its MCP servers.

<img src="media/turn-summary.webp" width="100%" alt="A card over the city: 9 files, 3 created and 6 edited, 22 functions added, tests passed. Below it, a ship calls one of three planets.">

**The same scene on your phone,** or in a headset, with the link or the QR code.

<img src="media/two-screens.webp" width="100%" alt="The same city in the browser of a computer and on the screen of a phone.">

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

## Who can open the scene

- **Your local network, by default.** `/code-xr` also gives a link and a QR code for a headset, a phone or another computer. Whoever has that link sees the files' names and measurements, the Git history and **the chat in Agent Flow**. `/code-xr share off` keeps the scene on this computer, now and later.
- **The internet, only if you say yes.** `/code-xr share internet on` opens a temporary link through Cloudflare. Each guest needs a code that you see, and they do not see the chat unless you allow it.

The link of the local network uses a certificate made on your computer, so the browser warns once. On macOS, and on Windows for ARM, install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) yourself to share on the internet.

What Code-XR reads, stores and downloads is in [PRIVACY.md](PRIVACY.md).

## What you need

| | |
|---|---|
| [Claude Code](https://code.claude.com/docs/en/setup) | 2.1.355 or later for everything; older ones have fewer functions |
| [Node.js](https://nodejs.org/) | 20 or later, as `node` on your PATH. Claude Code can run without it, Code-XR cannot |
| [Python](https://www.python.org/downloads/) | 3.10 or later |
| [Git](https://git-scm.com/) | The chat must work in a Git repository |
| Internet | The scene loads its 3D libraries from public servers |

## If something goes wrong

| What you see | What to do |
|---|---|
| `/code-xr` is not in the list of commands | Restart Claude Code. `claude plugin list` must show `code-xr@code-xr` enabled |
| "The Code-XR server of this plugin is not connected" | Install Node.js 20 or later. Check `node --version` in the terminal where you start Claude Code, then restart it |
| "Python not found" or "The Python of this computer is too old" | Install Python 3.10 or later and type `/code-xr` again |
| The browser does not open | Open the address that `/code-xr` prints, usually `http://127.0.0.1:3000` |
| The address ends in 3001 or another number | Port 3000 was busy, so it took the next free one. Choose another with `/code-xr config` |
| The browser warns about the certificate, on another device | Your computer made it, so no authority signed it. Choose *Advanced*, then *Proceed* |
| A phone or a headset does not load the link | Use the same network, allow Node.js on private networks if the firewall asks, and try the other addresses that `/code-xr share` shows. Guest networks and VPNs often block it |
| "Authentication failed" when you install | While this repository is private, Git needs access to it. Sign in once with `gh auth login` and `gh auth setup-git` |

Still stuck? [Report it](https://github.com/Code-XR-Project/Code-XR/issues/new?title=%5B%2Fcode-xr%5D%20&body=%2A%2AWhat%20happened%2C%20and%20what%20you%20expected%2A%2A%0A%0A%0A%2A%2AThe%20message%20you%20saw%2C%20if%20any%2A%2A%0A%0A%0A%2A%2AYour%20system%2A%2A%0A-%20Windows%2C%20macOS%20or%20Linux%2C%20and%20its%20version%3A%0A-%20Code-XR%20version%20%28%60claude%20plugin%20list%60%29%3A%0A-%20%60claude%20--version%60%3A%0A-%20%60node%20--version%60%3A%0A-%20%60python%20--version%60%3A%0A%0A%2A%2ALog%2A%2A%20%28optional%3A%20%60~%2F.codexr%2Fprojects%2F%3Cyour%20project%3E%2Fcodexr.log%60.%20It%20names%20your%20files%20and%20folders%3A%20remove%20what%20you%20do%20not%20want%20to%20share.%29%0A%0A): the form asks for what we need to help you.

## The research behind it

Code-XR is the artifact behind **"Real-Time XR Visualizations of Code Metrics in the IDE"**, by [Adrián Montes Linares](https://adrianmonteslinares.com/), David Moreno-Lumbreras and Gregorio Robles, a paper presented at IEEE VISSOFT 2025 ([paper](https://doi.org/10.1109/VISSOFT67405.2025.00034), [award](https://conf.researchr.org/info/icsme-2025/icsme-2025-awards)). If Code-XR helps your research, please cite it.

## More of Code-XR

- [The VS Code extension](https://marketplace.visualstudio.com/items?itemName=aMonteSl.code-xr): the same analyses, and more ways to see them, inside your editor. The two do not need each other and have their own versions.
- [The website](https://code-xr.adrianmonteslinares.com/), with videos and a tutorial.
- [The source code](https://github.com/Code-XR-Project/Code-XR), folder `apps/agent-kit`. This repository only holds the plugin ready to install.

## Update and remove

```bash
claude plugin update code-xr@code-xr
claude plugin uninstall code-xr@code-xr
```

Uninstalling leaves `~/.codexr`, with the Python environment, the voice files and the analyses. Delete that folder to remove everything.

## Licence

[GPL-3.0](LICENSE). The third-party code inside the plugin and its licences are in `THIRD_PARTY_NOTICES.md`, in the plugin's folder.
