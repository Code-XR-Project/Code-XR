# Architecture Decision Records

Decisions that shape Code-XR beyond a single feature, one file per decision, numbered in order. This folder is outside the VSIX `files` allowlist on purpose: it documents the project, it does not ship with the extension.

| # | Decision | Status |
|---|---|---|
| [0001](0001-code-xr-ide-platform.md) | Build the Code-XR IDE on Electron + Monaco | Accepted; shell superseded by 0003 |
| [0002](0002-vscode-extensions-in-the-ide.md) | Run VS Code extensions in the IDE with our own extension host and Open VSX | Accepted |
| [0003](0003-tauri-desktop-shell.md) | Replace Electron with Tauri 2 (Rust core) and one bundled Node sidecar | Accepted |
