# Migrating the Code-XR IDE from Electron to Tauri 2 (Rust)

Status: **approved** (Adrián, 4 Dec 2026: Tauri 2 + a minimal Node sidecar). Epic #477, stories R0-R14 = #478-#492. Branch `claude/project-thread-urap9o`, PRs to `ide`.
Supersedes, once accepted, ADR 0001's "Also discarded: a native shell (e.g. Tauri / Rust)" (ADR 0003 records it: [`adr/0003-tauri-desktop-shell.md`](../../adr/0003-tauri-desktop-shell.md)) and amends ADR 0002 (the extension host no longer runs on `ELECTRON_RUN_AS_NODE`).

## 1. Goal

Replace Electron as the IDE's desktop shell with a Rust core, keep **exactly** the features the IDE has today on Linux, Windows and macOS, leave **no trace of Electron** in `apps/ide` (dependencies, code, build, CI, docs), and report the measured gain in start-up time, memory, CPU and size against the Electron baseline below.

## 2. Options considered

| Option | What it means | Parity | Verdict |
|---|---|---|---|
| **A. Tauri 2 + Node sidecar** (recommended) | Rust core (window, IPC, file system, terminal, Git, settings...) and the OS webview (WebView2 / WKWebView / WebKitGTK) for the existing UI. A small Node process keeps what can only run on Node. | Full, except in-IDE immersive WebXR on Windows (unverified today). | The only option that keeps Monaco, the XR scenes, PDF viewer, extension webviews and the shared core. |
| B. Full native Rust UI, as Discord does (GPUI) | Rewrite the 32k-line UI natively. | No: Monaco, xterm, pdf.js, the A-Frame/BabiaXR scenes and VS Code extension webviews are web code; a native UI still needs a web engine for them. Months of rewriting with a loss of features. | Rejected. Discord is a chat client; Code-XR's core is a web XR scene. |
| C. Tauri with a bundled Chromium (CEF) | Same as A, with Chromium instead of the OS webview. | Full, same rendering everywhere. | Fallback for Linux only if the spike (R1) shows WebKitGTK cannot run the scenes. CEF alone is ~150 MB, so most of the size gain is lost. |

Facts behind B: Discord's CTO announced (Nov 2026) that Electron and React Native "go away" in favour of Rust with **GPUI**, "not Tauri"; the 290 MB figure is one screenshot of a Windows client; no date given (sources: The Verge via braindetox.kr summary).

## 3. What Electron does today (inventory)

Full inventory: `docs/ide/tauri-migration-inventory.md`.

- 79.7k source lines: ~45k web UI that **stays** (renderer, shared), 28.2k main process, the rest extension host / MCP / local agent.
- 43 files import `electron`. Most uses have a direct Tauri 2 equivalent (dialog, opener, clipboard-manager, single-instance, os, `trash`, `keyring`, `reqwest`).
- IPC: 207 invoke channels + 33 events (one 64 MB binary transfer: PDF bytes). No MessagePort.
- **Node does not disappear with Electron.** Electron's binary is also the IDE's Node runtime for 7 kinds of child process: the VS Code extension host (real VS Code extensions are Node programs), typescript-language-server, the Code-XR MCP server, the local-model agent, the npm-installed Claude Code / Codex ACP agents, and the shared `@codexr/core` (40.6k lines, shared with the VS Code plugin; it must stay shared, product rule). So the honest target is **Rust shell + one bundled Node sidecar**, not "100% Rust".

Main-process split: ~14.4k lines move to Rust (app shell, workspace fs/watch/search, terminal, Git/worktrees/checkpoints, LSP router, debug, tasks, settings/trust/keybindings, updates, extension install); ~13.8k stay in the Node sidecar (analysis wrapping the shared core, agent sessions/ACP, extension host manager, agents/MCP).

## 4. Target architecture

```
apps/ide/
  src-tauri/           Rust: tauri 2 app (window, codexr:// protocol, CSP, capabilities, menus,
                       single instance), IPC commands, ported subsystems, sidecar supervisor
  src/renderer/        unchanged UI; window.codexr now built on @tauri-apps/api (invoke + Channel)
  src/bridge/          replaces src/preload: the frozen window.codexr over invoke, same api.ts contract
  src/sidecar/         the Node half: what was main-process code that needs Node, with no Electron
                       import (a DesktopHost interface asks Rust for dialogs, windows, clipboard, secrets)
  src/extensionHost/   unchanged, forked by the sidecar on the bundled Node
```

- **One contract**: `src/shared/api.ts` stays the single source of truth. A contract test checks every channel is served by Rust or routed to the sidecar.
- **Strangler-fig migration**: first every channel the Rust core does not own yet is forwarded as-is to the sidecar (JSON-RPC over stdio), so the app reaches parity early; then subsystems move to Rust one by one, each with its tests, without the UI noticing.
- **Node runtime**: the official Node binary per OS ships as a Tauri `externalBin` and replaces `ELECTRON_RUN_AS_NODE` everywhere.
- **Streams** (terminal output, search results, agent deltas) use `tauri::ipc::Channel`; PDF bytes use `ipc::Response`.

## 5. Known trade-offs (to accept in ADR 0003)

1. **In-IDE immersive WebXR**: today unverified on Windows and already unsupported on macOS/Linux. System webviews do not offer it. The XR paths people actually use, *Open in browser* and *On a headset* (invitation link + QR), do not depend on the shell and are unchanged.
2. **Linux rendering**: WebKitGTK's WebGL/WebRTC are the main risk for the A-Frame scenes; checked first, in the spike. Fallback: option C on Linux.
3. **Three engines instead of one**: the UI must work on Chromium (WebView2), WebKit (macOS, Linux). Renderer fixes known now: Vite target `chrome140`, CSS `field-sizing`, drag and drop on Windows, two `navigator.clipboard` calls, CSP nonces vs `'unsafe-inline'` styles.
4. **Scene view** needs Tauri's multi-webview (behind its `unstable` feature); offline scene libraries can no longer intercept `https` in the webview, so they are served by the local server instead.
5. **Extension webviews**: WebView2 maps custom schemes to `http://<scheme>.localhost`, so per-extension origins become `<id>.localhost` on a loopback server.
6. **Native dialogs** with more than 3 buttons, the screen picker (`desktopCapturer`) and Enter XR's simulated user gesture need native code per OS.
7. **Data**: user-data folder, renderer `localStorage` and Electron `safeStorage` secrets need a one-time migration (secrets: decrypt and move to the OS keyring, or ask once).
8. **Testing**: `tauri-driver` does not support macOS, so the smoke run moves into the renderer (like the benchmark driver), which works on all three.
9. **Size**: the bundled Node (~35 MB compressed) eats part of the size gain; still far below Electron's ~265 MB runtime.

## 6. Baseline (Electron 45), measured

Tool: `apps/ide/scripts/bench.mjs` (+ `benchSizes.mjs`), shell-neutral: the renderer's driver opens a folder, a file in Monaco and a terminal; the harness measures the whole process tree from outside. CI: `.github/workflows/ide-bench.yml` on the three OS.

Linux x64 (container, 4 cores, 16 GB, Xvfb, software GL), median of 5 warm runs, monorepo opened:

| Metric | Electron |
|---|---|
| Spawn to usable (folder listed, file in Monaco, terminal prompt) | 935 ms |
| CPU time to get there | 1,720 ms |
| Memory, whole tree (PSS / RSS) | 431 MB / 808 MB, 7 processes |
| Idle CPU (20 s) | 5.0 % |
| AppImage / .deb | 133.6 MB / 107.3 MB |
| Installed | 324 MB (Electron runtime ~265 MB, IDE ~52 MB, Code-XR resources 8 MB) |

GitHub-hosted runners (`IDE benchmark` workflow, 6 runs, median of the 5 warm ones; the first run is the cold start):

| Metric | Linux (ubuntu-latest, Xvfb) | Windows (windows-latest) | macOS (macos-latest, arm64) |
|---|---|---|---|
| Spawn to usable, warm | 761 ms | 1,681 ms | 986 ms |
| Spawn to usable, cold (first run) | 6,423 ms | 4,744 ms | 2,290 ms |
| CPU time to get there | 1,320 ms | 2,891 ms | 1,610 ms |
| Memory, whole tree | PSS 460 MB (RSS 932 MB), 8 processes | private 276 MB (working set 475 MB), 7 processes | RSS 575 MB, 5 processes |
| Idle CPU (20 s) | 2.7 % | 3.2 % | 3.8 % |
| Installer | AppImage 133.6 MB, .deb 108.1 MB | NSIS 129.2 MB | .dmg 127.9 MB |
| Installed | 324 MB | 414 MB | 307 MB |

Memory is compared per OS with the same metric before and after (Linux PSS, Windows private bytes, macOS RSS); RSS counts shared pages once per process, so it is not added across OS.

## 6b. R1 spike results (Tauri 2.13, `apps/ide/spike/tauri-engines`, GitHub runners, 4 Dec 2026)

Verdict: **go on the three OS; no CEF fallback needed.** Every probe passed on every engine.

| Probe | Windows (WebView2 158) | macOS (WKWebView, arm64) | Linux (WebKitGTK 2.52, Xvfb) |
|---|---|---|---|
| Monaco + TS / JSON / editor workers | pass, 1.26 s | pass, 0.88 s | pass, 3.7 s |
| xterm 6 draws rows | pass, 65 ms | pass, 85 ms | pass, 104 ms |
| pdf.js renders a page | pass, 86 ms | pass, 74 ms | pass, 199 ms |
| A-Frame + BabiaXR scene (400 animated boxes + chart), second webview | WebGL 2, 58.6 FPS | WebGL 2, 60 FPS | WebGL 2, 23 FPS |
| Same scene in an iframe | 57 FPS | 50.8 FPS | 23 FPS |
| `navigator.xr` | present | absent | absent |
| Spike binary (Rust + 18.6 MB of web assets, compressed) | 6.8 MB | 6.8 MB | 7.3 MB |

Notes:
- All runners render in software (Windows: Microsoft Basic Render Driver; Linux: Mesa llvmpipe; WebKit masks the renderer as "Apple GPU"), so the FPS figures are lower bounds; the Linux 23 FPS is software rendering on a 4-core VM, not a WebKitGTK limit (29 FPS in the container).
- WebView2 exposes `navigator.xr`: in-IDE immersive WebXR on Windows may survive the migration; to be tried with a headset in R5.
- Creating a webview from a synchronous Tauri command deadlocks on Windows: commands that create webviews must be `async`.
- On the Linux runner the first script ran 34.6 s after spawn (cold WebKitGTK start on the VM; 1.2 s in the container). R2 measures the real IDE's start-up; if it persists, it is investigated there.
- The second webview (multiwebview, `unstable` feature) works on all three, so the scene keeps its own webview as today.

## 7. Plan (epic, stories R0-R14)

Each story is one or more PRs to `ide`, merged on green CI; the IDE keeps working at every step (Electron stays until R13).

| # | Story | Done when |
|---|---|---|
| R0 (#478) | ADR 0003 + baseline benchmark | ADR merged; Electron numbers on 3 OS recorded |
| R1 (#479) | Feasibility spike (go / no-go) | A Tauri window runs the real renderer (Monaco, xterm, pdf.js) and an A-Frame scene on WebView2, WKWebView and WebKitGTK in CI; first Tauri numbers; decision on Linux engine |
| R2 (#480) | Tauri shell | `src-tauri` app: `codexr://` protocol, CSP, capabilities, menus, single instance, dev server workflow |
| R3 (#481) | Bridge | `window.codexr` over invoke/Channel, frozen; contract test api.ts to Rust/sidecar |
| R4 (#482) | Node sidecar + bundled Node | main-process Node code behind `DesktopHost`, JSON-RPC stdio, Node as `externalBin`; extension host, TS server, MCP and ACP agents run on it |
| R5 (#483) | Scene view | second webview, scene bridge, offline libraries from the local server, XR permission, honest Enter XR |
| R6 (#484) | Extension webviews | per-extension origins on loopback, postMessage bridge, compat run unchanged |
| R7 (#485) | Rust: workspace + terminal | fs, watcher (`notify`), search (`ignore` + grep crates), trash, terminal (`portable-pty`), with Rust tests |
| R8 (#486) | Rust: Git, worktrees, checkpoints, tasks, debug, LSP router, settings/trust/keybindings, updates, extension install | each subsystem ported with its tests, sidecar route removed |
| R9 (#487) | Native UI pieces | dialogs with many buttons, screen picker, clipboard, About, renderer fixes for WebKit |
| R10 (#488) | Data migration | settings, recent folders, layout/tabs, secrets moved from the Electron profile once |
| R11 (#489) | Tests and CI | renderer-side smoke on 3 OS, vsix-in-ide, `cargo test` + clippy, bench job for both shells |
| R12 (#490) | Packaging | Tauri bundler: AppImage, .deb, NSIS (WebView2 bootstrapper), .dmg; ide-release.yml |
| R13 (#491) | Remove Electron | no `electron`/`electron-builder`/preload/Playwright `_electron` left; grep gate in CI |
| R14 (#492) | Final benchmark + report + manual test guide | before/after table on 3 OS; guide for Adrián |

Parity is checked against the existing smoke probes, the 1,200 unit tests (Node ones kept for the sidecar, Rust ones for ported code) and the manual test guide.
