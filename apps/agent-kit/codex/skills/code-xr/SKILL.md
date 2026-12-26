---
name: code-xr
description: Open the Code-XR visualization of this repository in Agent Flow, following this Codex session. Write "stop" after it to stop it.
---
The argument of this command is what I wrote after `$code-xr`.

If the argument is `stop`: call `stop_scene` of the code-xr MCP server, reply in one line with what it answered, and do nothing else.

Otherwise, first run `git rev-parse --show-toplevel` in this session's folder. If git says it is not a repository, answer in one line that `$code-xr` needs a session working in a Git repository, and do nothing else.

Otherwise open the Code-XR visualization of that repository in Agent Flow, following the newest live Codex session of the project (this one, while it works):

1. Call `open_scene` of the code-xr MCP server with `view: "agent-flow"` and `follow: "codex"`. If a scene of this project is already running, that opens it: go to step 3.
2. If no analysis runs, call `analyze_project` with `view: "agent-flow"` and `follow: "codex"` and nothing else: the whole project, deep analysis, opened in my browser. Never pass `open: false`: opening the scene is the point of this command.
   - If its answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once), and stop. Only if I agree, call `analyze_project` again with the same arguments and `setup_python: true`.
3. Reply in at most three lines: the scene's URL and that it is open, the "Agent Flow:" line of the answer as it is, and the number of files analysed. Nothing more unless I ask.
