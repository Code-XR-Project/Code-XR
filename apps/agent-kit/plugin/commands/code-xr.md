---
description: Open the Code-XR visualization of this repository in Agent Flow, following this chat live (`/code-xr stop` stops it)
argument-hint: "[stop]"
allowed-tools: Bash(git rev-parse:*)
---
The argument of this command is: "$ARGUMENTS".

If the argument is `stop`: call `stop_scene` of the code-xr MCP server, reply in one line with what it answered, and do nothing else.

Otherwise, first run `git rev-parse --show-toplevel` in this chat's folder. If git says it is not a repository, answer in one line that `/code-xr` needs a chat working in a Git repository, and do nothing else.

Otherwise open the Code-XR visualization of that repository in Agent Flow, following this chat's own session live (this session's id is `${CLAUDE_SESSION_ID}`):

1. Call `open_scene` of the code-xr MCP server with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"`. If a scene of this project is already running, that opens it on this chat: go to step 3.
2. If no analysis runs, call `analyze_project` with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"` and nothing else: the whole project, deep analysis, opened in my browser. Never pass `open: false`: opening the scene is the point of this command.
   - If its answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once), and stop. Only if I agree, call `analyze_project` again with the same arguments and `setup_python: true`.
3. Call `show_city`, so the city also appears in this chat where the client can draw it.
4. Reply in at most three lines: the scene's URL and that it is open, the "Agent Flow:" line of the answer as it is (which session it follows, or why not this one), and the number of files analysed. Nothing more unless I ask.
