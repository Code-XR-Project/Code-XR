---
name: code-xr
description: Open the Code-XR visualization of this repository in Agent Flow, following this chat live (`/code-xr help` lists the other commands)
argument-hint: "[help | focus <file> | turn | hotspots | stop | ...]"
allowed-tools: Bash(git rev-parse:*), mcp__plugin_code-xr_code-xr__open_scene, mcp__plugin_code-xr_code-xr__focus_file, mcp__plugin_code-xr_code-xr__stop_scene
---
The argument of this command is: "$ARGUMENTS".

If the argument is `stop`: call `stop_scene` of the code-xr MCP server, reply in one line with what it answered, and do nothing else.

If the argument is `clean-chats`: call `clean_chats` of the code-xr MCP server with `except_session: "${CLAUDE_SESSION_ID}"` and nothing else. Tell me in one or two lines what it answered (how many chats of this repository it would delete, and which it keeps), ask me whether to delete them, and stop. Only if I agree, call `clean_chats` again with the same `except_session` and `confirm: true`, and reply in one line with what it answered. If it found nothing to delete, say so in one line and do nothing else.

If there is any other argument: this plugin's hooks answer it without you, and they did not run. Reply in one line that this command needs the plugin's hooks (see `/hooks` and `/mcp`), and do nothing else: no tool, no file, no analysis of your own.

Without an argument, first run `git rev-parse --show-toplevel` in this chat's folder. If git says it is not a repository, answer in one line that `/code-xr` needs a chat working in a Git repository, and do nothing else.

Otherwise open the Code-XR visualization of that repository in my browser, in Agent Flow, following this chat's own session live (this session's id is `${CLAUDE_SESSION_ID}`):

1. Call `open_scene` of the code-xr MCP server with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"`. If a scene of this project is already running, that opens it on this chat: go to step 3.
2. If no scene runs, call `analyze_project` with `view: "agent-flow"` and `follow: "${CLAUDE_SESSION_ID}"` and nothing else: the whole project, deep analysis, opened in my browser. Never pass `open: false`: opening the scene is the point of this command.
   - If its answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once), and stop. Only if I agree, call `analyze_project` again with the same arguments and `setup_python: true`.
3. Reply in at most two lines: the scene's URL and whether it opened in the browser, and the "Agent Flow:" line of the answer as it is (which session it follows, or why not this one). Do not describe or comment on the code: the analysis is for me, in the scene.
4. From then on in this chat, while the scene is open: when an answer of yours is mainly about one file of this repository, call `focus_file` once with that `path` (and `function`, if it is about one function), so its building lights up in my scene. Do not announce it, do not call it for every file you read or edit, and if it says no scene is open, just answer.
