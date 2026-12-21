---
name: code-xr
description: Open the Code-XR visualization of this repository in Agent Flow, following this chat live (`/code-xr stop` stops it)
argument-hint: "[stop]"
allowed-tools: Bash(git rev-parse:*), mcp__plugin_code-xr_code-xr__open_scene, mcp__plugin_code-xr_code-xr__stop_scene
---
The argument of this command is: "$ARGUMENTS".

If the argument is `stop`: call `stop_scene` of the code-xr MCP server, reply in one line with what it answered, and do nothing else.

Otherwise, first run `git rev-parse --show-toplevel` in this chat's folder. If git says it is not a repository, answer in one line that `/code-xr` needs a chat working in a Git repository, and do nothing else.

Otherwise open the Code-XR visualization of that repository in my browser, in Agent Flow, following this chat's own session live (this session's id is `${CLAUDE_SESSION_ID}`):

1. Call `open_scene` of the code-xr MCP server with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"`. If a scene of this project is already running, that opens it on this chat: go to step 3.
2. If no scene runs, call `analyze_project` with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"` and nothing else: the whole project, deep analysis, opened in my browser. Never pass `open: false`: opening the scene is the point of this command.
   - If its answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once), and stop. Only if I agree, call `analyze_project` again with the same arguments and `setup_python: true`.
3. Reply in at most two lines: the scene's URL and whether it opened in the browser, and the "Agent Flow:" line of the answer as it is (which session it follows, or why not this one). Do not describe or comment on the code: the analysis is for me, in the scene.
