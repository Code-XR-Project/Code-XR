# ADR 0003: Replace Electron with Tauri 2 (Rust core) and one bundled Node sidecar

- **Status:** Accepted
- **Date:** 2026-12-04
- **Deciders:** Adrián Montes Linares (@aMonteSl)
- **Supersedes:** ADR 0001, section "Also discarded: a native shell (e.g. Tauri / Rust)". The rest of ADR 0001 (own workbench around Monaco, shared core) stands.
- **Amends:** ADR 0002: the extension host runs on the bundled Node runtime instead of `ELECTRON_RUN_AS_NODE`.
- **Plan:** [`docs/ide/tauri-migration.md`](../docs/ide/tauri-migration.md), epic #477 (stories R0-R14, #478-#492)

## Context

The IDE is built on Electron 45. Each installer carries a full Chromium and Node (~265 MB of the 307-414 MB installed), and a session start costs 460 MB (Linux PSS) to 575 MB (macOS RSS) across 5-8 processes. Adrián wants the IDE off Electron, as other desktop apps are doing, with exact feature parity on Linux, Windows and macOS and no trace of Electron left.

What has to keep working constrains the choice:

- The UI is ~45k lines of web code: Monaco, xterm, pdf.js, the A-Frame / BabiaXR scenes, VS Code extension webviews. They need a web engine whatever the shell is.
- Several parts are Node programs: the VS Code extension host (real extensions are Node modules), the Claude Code / Codex ACP agents, typescript-language-server, the Code-XR MCP server, and `@codexr/core`, which the VS Code plugin shares and must keep sharing.

## Options

1. **Tauri 2 + Node sidecar.** Rust core and the OS webview (WebView2, WKWebView, WebKitGTK); the web UI is kept; a single Node process, on a bundled Node runtime, keeps what only Node can run.
2. **Native Rust UI (GPUI, as Discord announced in Nov 2026).** The web UI would be rewritten; Monaco, the terminal, pdf.js, the XR scenes and extension webviews have no native equivalent, so parity is lost.
3. **Tauri with a bundled Chromium (CEF).** Same as 1 with one engine everywhere; CEF alone is ~150 MB, so most of the size gain is lost.
4. **Stay on Electron** and optimise it.

## Decision

Option 1. Option 3 is the fallback for Linux only, if story R1 shows WebKitGTK cannot run the scenes.

ADR 0001 discarded a native shell because WebXR is not reliable in system webviews. That is still true and is accepted here: in-IDE immersive WebXR was only ever possible on Windows and never verified, while the XR paths people use, *Open in browser* and *On a headset*, do not depend on the shell.

## Consequences

**Positive**

- No bundled Chromium: smaller installers and, on macOS and Linux, a lighter process tree (measured in R14 against the R0 baseline).
- Host-side services (files, search, watcher, terminal, Git, settings) move to Rust, with typed commands and Rust tests.
- The UI and the IPC contract (`src/shared/api.ts`) stay as they are; the plugin is untouched.

**Negative, and how they are handled**

- Three engines instead of one: the UI is tested on WebView2 and WebKit too (R1 spike first, R9 fixes, R11 smoke on all three).
- Node is still shipped (~35 MB compressed) for the sidecar.
- Features with no Tauri API need native code per OS: dialogs with many buttons, the screen picker, XR permission (R9, R5).
- Per-extension webview origins need a loopback server on Windows (R6).
- A one-time migration of the Electron profile, including `safeStorage` secrets (R10).
- `tauri-driver` has no macOS support: the smoke run moves into the renderer (R11).
