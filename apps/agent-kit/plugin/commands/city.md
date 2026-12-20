---
description: Show the project as an interactive Code-XR city in the chat
argument-hint: "[folder] (optional)"
---
Call `show_city` of the code-xr MCP server (with `folder` set to "$ARGUMENTS" when it is not empty). If no analysis is open, call `analyze_project` first (asking me before creating the Python environment, as its answer explains).

In clients that render MCP Apps (Claude Desktop, claude.ai, VS Code) the city appears in the chat. In a terminal it cannot: then say so in one line, give the tallest buildings from the answer, and offer to open the full scene in the browser (`open_scene`).
