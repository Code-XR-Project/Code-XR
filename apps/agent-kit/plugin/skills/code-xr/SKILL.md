---
name: code-xr
description: Use Code-XR's analysis of this project (complexity, maintainability, dependencies, Git history, forecast) when reviewing, refactoring or editing code, before touching a file that may be risky, or when the person wants to see the project's structure, a city of the code, or open it in XR or VR.
---

# Code-XR context for coding

The `code-xr` MCP server measures this project and shows it as a city: folders are districts, files are buildings, height is complexity.

## When to use it

- **Before editing a file you have not touched in this session**, call `get_file_risk` with its path and follow its "Before editing" advice. Mention a HIGH risk to the person in one line.
- **At the start of a review or refactor**, call `get_project_briefing` for what deserves attention, and `get_hotspots` / `get_dependencies` for the files involved.
- **When the person wants to see the code** ("show me the project", "where is the complexity", "open it in VR"), call `show_city`; offer `open_scene` for the full XR scene and `focus_file` to fly to a specific file.

## Starting an analysis

The read tools need an analysis. If they answer that none is open, call `analyze_project` (it takes seconds). If its answer says the Python environment does not exist, **ask the person first**: creating it downloads packages from PyPI. Only call again with `setup_python: true` after they agree. After editing several files, `refresh_analysis` updates the numbers.

## Notes

- The scene is served on this computer only (127.0.0.1). For a headset on the same network the person runs `codexr analyze --lan` in a terminal.
- In a terminal client the city cannot be drawn in the chat: say so briefly and offer `open_scene`.
