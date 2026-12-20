---
description: Open the Code-XR scene of this project in the browser
argument-hint: "[file to fly to] (optional)"
---
Open the running Code-XR scene of this project.

- If "$ARGUMENTS" names a file, call `focus_file` with that path: the scene opens and flies to its building.
- Otherwise call `open_scene`.
- If no analysis is running, call `analyze_project` first (asking me before creating the Python environment, as its answer explains), then open it.

Reply with the scene URL in one line.
