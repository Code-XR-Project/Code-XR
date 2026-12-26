# Privacy

Code-XR runs on your computer. It has no account, no server of ours and no telemetry: we receive nothing about you, your code or your chats.

## What it reads

- The files and the Git history of the repository where you type `/code-xr`, to measure them.
- The transcripts that Claude Code (and Codex, if you use it) keeps on your computer for that repository. Agent Flow draws from them what the agent does.
- Your microphone, only while you hold the talk button or have opened the microphone in the scene. What you say to Claude becomes text on your computer; the text goes to your chat as your prompt. If you open the microphone to talk to other people in the scene, they hear you.

## What Claude receives

Claude receives data from Code-XR only when it asks for it: what you selected in the scene, what its own turns changed, and the measurements of your files. Each one has a switch in `/config` (`claudeSeesSelection`, `claudeSeesTurns`, `claudeSeesMetrics`). What Claude receives is handled by Anthropic under the terms of your Claude account.

## Who else can see the scene

- **Local network, on by default.** Whoever has the link sees the names and measurements of the files, the Git history and the chat shown in Agent Flow, and hears Claude's answers read aloud. The link ends in a random key; without it nothing is shown. `/code-xr share off` closes it.
- **Internet, only after you say yes.** The connection goes through a temporary tunnel of Cloudflare ([its privacy policy](https://www.cloudflare.com/privacypolicy/)). Each guest needs a code. Guests do not see the chat unless you allow it, but they do hear the answers read aloud.

## What it downloads

These servers see your IP address, as with any download.

| What | From | When |
|---|---|---|
| Python packages and language parsers | pypi.org, github.com | Once, after you agree |
| Voice recognition (about 670 MB) and Code-XR's voice (about 260 MB) | huggingface.co | Once each, after you agree |
| `cloudflared` | github.com | The first time you share on the internet, after you agree |
| The 3D libraries of the scene | aframe.io, unpkg.com, cdn.jsdelivr.net | When a scene opens in a browser |

Screen sharing and voice between people use Cloudflare's public STUN server to find a direct connection.

## What it stores

Everything is in `~/.codexr`: the Python environment, the voice files, the analyses, your settings' effects and the messages between the scene and your chat. Delete the folder to remove it. The settings themselves are Claude Code's.

`/code-xr clean-chats` deletes Claude Code's own chats of the repository. It asks first, and a deleted chat cannot be recovered.

## Questions

Open an issue in [Code-XR-Project/Code-XR](https://github.com/Code-XR-Project/Code-XR/issues).
