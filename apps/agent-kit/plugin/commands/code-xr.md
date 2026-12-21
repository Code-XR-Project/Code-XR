---
description: Open the Code-XR visualization of the repository this chat is working in
allowed-tools: Bash(git rev-parse:*)
---
First run `git rev-parse --show-toplevel` in this chat's folder. If git says it is not a repository, answer in one line that `/code-xr` needs a chat working in a Git repository, and do nothing else.

Otherwise open the Code-XR visualization of that repository, the way the Code-XR IDE does when a project opens:

1. Call `open_scene` of the code-xr MCP server. If a scene of this project is already running, that opens it: go to step 3.
2. If no analysis runs, call `analyze_project` with no arguments: the whole project, deep analysis, opened in my browser. Never pass `open: false`: opening the scene is the point of this command.
   - If its answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once), and stop. Only if I agree, call `analyze_project` again with `setup_python: true`.
3. Call `show_city`, so the city also appears in this chat where the client can draw it.
4. Reply in at most three lines: the scene's URL and that it is open, and the number of files analysed. Nothing more unless I ask.
