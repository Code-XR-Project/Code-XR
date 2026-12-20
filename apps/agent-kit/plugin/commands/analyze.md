---
description: Analyse this project with Code-XR and open its XR city
argument-hint: "[folder] (default: the whole project)"
---
Analyse this project with Code-XR: call the `analyze_project` tool of the code-xr MCP server, with `path` set to "$ARGUMENTS" when it is not empty.

- If the answer says the Code-XR Python environment does not exist yet, ask me whether to create it (it downloads the analysis packages from PyPI, once). Only if I agree, call `analyze_project` again with `setup_python: true`.
- When it is ready, call `show_city` so I can see the city here if this client can show it, then give me the scene URL and the three most complex files (from the `show_city` text or `get_hotspots`), in a few lines.
