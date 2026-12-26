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
- **Node runtime**: the official Node binary per OS is checked against its pinned SHA-256, staged as `node/` and shipped as a Tauri resource (not an `externalBin`, see the sidecar section); it replaces `ELECTRON_RUN_AS_NODE` everywhere.
- **Streams** (terminal output, search results, agent deltas) use `tauri::ipc::Channel`. Binary payloads such as PDF bytes (`workspace.rs` `read_document`) travel as `{"$bytes": base64}` in the JSON answer, not as `ipc::Response`.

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

The spike did its job: its code and its workflow were removed in the December 2026 cleanup (#1245) and are in Git at `15d1eea4c`.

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

Each story is one or more PRs to `ide`, merged on green CI; the IDE keeps working at every step (Electron stays until R13). R13 is done: section 16.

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

## 8. Walking skeleton (R2 #480, R3 #481, R4 #482)

State on 4 Dec 2026: `npm run tauri:start --workspace=code-xr-ide -- --folder=<dir>` builds and opens the **real IDE renderer** in a Tauri 2.13 window, with the main-process code running in a Node sidecar. The Electron build is unchanged (`build`, `smoke`, typecheck, lint, unit tests green at every commit) and stays until R13.

```
codexr-ide (Rust, src-tauri)                      node out/sidecar/index.cjs (src/sidecar)
  codexr://app/ -> out/renderer + CSP header        src/main/boot.ts: the same services as Electron
  webview "main" + out/bridge/index.js (init)       src/main/ipc.ts handlers, unchanged
  codexr_ipc(channel, args) ---- ipc.invoke ---->   tauriHost.ts = src/main/host/desktop.ts
  codexr_events (Tauri channel) <- webview.send -   (WebContents / BrowserWindow shims by label)
  host.rs: dialogs, clipboard, opener, trash, <---- host.<op> requests
           theme, keyring, windows
```

What runs where:

- **The seam.** Every Node-side module imports Electron through `src/main/host/desktop.ts`. That file *is* the Electron implementation (it re-exports `electron`), so the Electron build needs no alias. The sidecar build (`scripts/viteConfigs.mjs`, target `sidecar`) resolves that one module to `src/sidecar/tauriHost.ts` and fails if anything imports `electron` directly. A unit test checks `tauriHost` exports every name the seam does.
- **Boot.** `src/main/boot.ts` is the boot sequence both shells share (services, IPC handlers, theme, language, start-up folder). `src/main/index.ts` keeps Electron's own steps (protocols, hardening, window, smoke run); `src/sidecar/index.ts` asks the core for the window.
- **Protocol.** JSON-RPC 2.0, one message per line over the sidecar's stdio; the sidecar logs to stderr only (`stdio.ts`), and the core copies sidecar lines starting with `CODEXR_` to its own stdout (bench and smoke result lines). Bytes travel as `{"$bytes": base64}` and an `undefined` argument as `{"$undefined": true}` (`src/shared/jsonCodec.ts`).
- **Bridge.** `src/preload/codexrApi.ts` builds the frozen `window.codexr` from an IPC adapter. The Electron preload passes `ipcRenderer`; `src/bridge/index.ts` (an IIFE the core injects with `initialization_script`) passes Tauri's internal `invoke` and one ordered `tauri::ipc::Channel` of events, and defines `window.codexr` non-writable. Rejections keep Electron's message shape, which the renderer strips.
- **Child processes.** `src/main/nodeRuntime.ts` gives `ELECTRON_RUN_AS_NODE=1` on Electron and nothing in the sidecar (`useRealNodeRuntime()`), so the extension host, TypeScript server, MCP server, local agent and ACP agents run on the sidecar's own Node.

Deviations from the design given for these stories:

1. The IPC adapter is `{ invoke, on }`, where `on` returns the unsubscribe function, instead of `{ invoke, on, removeListener }`: every subscription already returned one.
2. No channel allow-list in Rust. The core forwards the webview's URL and the sidecar keeps the existing check (`ALLOWED_IPC_CHANNELS` + `isTrustedIpcCall`); Rust only refuses calls from pages that are not the app, and the capability (`capabilities/app.json`, with both commands declared in `build.rs`) grants the two commands to the main window's local pages only. Note that any script in the page can call `codexr_ipc` directly (Electron's preload hid `ipcRenderer`); Tauri's isolation pattern is the R3 follow-up if that matters.
3. Events use one Tauri channel per webview (registered by the bridge, queued until it is), not `emit_to`: no event-plugin permission is needed and the order is kept.
4. The Rust core opens the main window at launch, hidden until its page has loaded (Electron's `ready-to-show`), while the sidecar boots; the sidecar adopts it (`host.window.attach`, which hands over the CSP). Page requests wait for that CSP, and IPC calls wait until every handler is registered (`openIpc` in tauriHost.ts): nothing fails. The window's `?locale=` is the sidecar's last decision (`startup-locale` in the app's cache folder, `src-tauri/src/locale.rs`) or the environment's language; the sidecar reloads the page in its own decision if they differ. Other windows are still created by the sidecar (`host.window.create`).
5. Secrets: Electron's `safeStorage` becomes AES-256-GCM in the sidecar with one random 256-bit key kept in the OS keyring (crate `keyring`), not one keyring entry per secret. Electron's ciphertexts are sealed again once at the first start (R10, section 13). Without a keyring (this container has no Secret Service) the secret store reports itself unavailable, as Electron's `basic_text` case does.
6. The profile folder is the same as Electron's (`~/.config/code-xr-ide` and equivalents; `CODEXR_USER_DATA` overrides it), and R10 kept it so (section 13).
7. Build-time icons are generated placeholders (no binary committed); the window shows the real logo, loaded at run time. Installer icons come with R12.
8. Menus were not built here; they were listed under R2 and came with the R9 native pieces and the About box (section 12).

Degraded on Tauri, each with one logged "not yet on Tauri (Rn)" line, never a crash (the scene view, its bridge and Enter XR came with R5, section 9; extension webviews with R6, section 10; the workspace and terminal channels moved to the Rust core with R7, section 11; the smoke run and running a script in an app webview came with R11, section 14): the smoke run (R11; `--codexr-smoke` starts a normal session), running a script in a webview (R5/R11), the Vite dev server (R2 follow-up), installers and a bundled Node (R12). The application menu, About box, screen picker, permission handlers, dialogs with more than three buttons and the status bar's "Electron" were on this list until R9 (section 12).

Verified by running here (Linux x64 container, Xvfb, WebKitGTK 2.52, software GL): the window opens on `--folder=`, the explorer lists the folder, Monaco opens `package.json` with Git blame, the terminal runs bash and shows its prompt, settings load, Git status shows (branch, ahead/behind, the changed-file badge, in a trusted folder), and killing the sidecar shows an error dialog. Not verified: dialogs, clipboard, opener and trash (code paths compiled, not clicked), the extension host with real extensions, Windows and macOS.

Benchmark on the same machine (`scripts/bench.mjs --runs=4 --idle-seconds=10`, Xvfb 1920x1080, monorepo opened, median of 4). "First skeleton" is the state above before the start-up and idle work; "now" is after it:

| Metric | Electron 45, before | Electron 45, now | Tauri, first skeleton | Tauri, now |
|---|---|---|---|---|
| Spawn to usable | 972 ms | 1,005 ms | 2,223 ms | 1,627 ms |
| Renderer: workbench / editor / terminal ready | 228 / 514 / 675 ms | 221 / 503 / 674 ms | 463 / 1,036 / 1,310 ms | 516 / 1,124 / 1,411 ms |
| CPU time to get there | 1,980 ms | 2,020 ms | 3,620 ms | 3,170 ms |
| Memory, whole tree (PSS / RSS) | 447 MB / 824 MB, 7 processes | 438 MB / 821 MB | 687 MB / 875 MB, 5 processes | 472 MB / 653 MB |
| Idle CPU (10 s) | 4.6 % | 1.4 % | 12.1 % | 1.6 % |

What changed, each measured alone (Tauri usable time / idle CPU / PSS, Electron where it applies):

- **Window hidden until loaded.** A visible WebKitGTK view painted before its web process is up blocks the UI thread for 500 ms (strace: one futex wait in the UI thread timing out while the web process waits on its IPC socket; WebKit's wait for `DidUpdateBackingStoreState`). Showing the window once the page loaded, as Electron does, took the page's first request from about 950 to 440 ms after spawn.
- **Window at launch, sidecar in parallel.** The page's first request now comes about 300 ms after spawn, while the sidecar is still booting: usable 2,223 to 1,604 ms (both changes together). The sidecar runs with Node's compile cache (`NODE_COMPILE_CACHE` in the app's cache folder, taken out of its environment so no child inherits it): its own start-up 165 to 120 ms. Lazy-loading sidecar modules was not done: the sidecar is ready before the page's first IPC call, so it is off the critical path.
- **Idle CPU: the terminal cursor.** Counting from inside the page in a bench run (wrapped `requestAnimationFrame`/`setTimeout`/`setInterval`, a MutationObserver, `document.getAnimations()`): no rAF loop, no DOM mutation, one 5 s interval, and one running animation, xterm.js's cursor blink (`1s step-end infinite`), which the engine ticks every frame. It now blinks from a 500 ms timer with the same look (`src/renderer/terminal/cursorBlink.ts`): Electron 4.6 to 1.4 % (0.6 % with no blink at all), Tauri 11.8 to 11.0 %. While an analysis runs, its notification spinner and the agent dock's pulse animate too (that is real progress, left as it is).
- **Idle CPU and memory: WebKitGTK's DMA-BUF renderer.** With no GPU render node (VM, container, software GL) it copies every frame through shared memory: about 25 ms of CPU per paint and 200 MB more in the web process. The core sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` only when `/dev/dri` has no openable `renderD*` node and the variable is unset, and keeps it out of the sidecar's environment: idle 11.0 to 1.6 %, PSS 683 to 472 MB (web process 450 to 256 MB). WebGL still works: the R1 spike's A-Frame scene went from 25-29 to 32-33 FPS with it.
- **Windows.** wry hands the scheme handler `http://codexr.localhost/` requests rewritten as `codexr://localhost/`; the handler only accepted the host `app`, so every request was a 404 on Windows and the CI bench never got its result line. Fixed (`is_app_request`, tested); the core now logs the sidecar start, the main window URL, each page load and every refused or missing request, and `bench.mjs` prints the app's last 60 stderr lines when a run fails.

Tried without a measured win (not kept): `WEBKIT_DISABLE_COMPOSITING_MODE=1` (alone 1.5 % / 490 MB; on top of the DMA-BUF switch no change), `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1` (no idle gain), `NO_AT_BRIDGE=1` and `GTK_A11Y=none` (no start-up gain), the WebKit cache model `DocumentViewer` through `with_webview` (PSS 472 to 474 MB). The Rust process (84 MB PSS, 151 MB RSS) is 35 MB of heap plus shared GTK, WebKit and Mesa libraries (libLLVM alone 16 MB, loaded by the UI process's GL context); the binary is 6 MB and already built with `lto`, `strip`, `opt-level = "s"`, `codegen-units = 1`, so build flags have nothing left to take.

Read with care: this is software-rendered WebKitGTK in a container. Of the Tauri tree now, the web process is 256 MB PSS (Electron's renderer: 163 MB), the sidecar 109 MB, the Rust process 84 MB. The renderer itself is still about twice as slow on JavaScriptCore as on V8 here: from Monaco's chunks being requested to the next ones about 570 ms pass with the scheme handler answering each file in under 5 ms (2.7 MB in 5 ms) and IPC round trips of 0 to 35 ms (48 calls to the usable point), so that time is parse and evaluation of about 4 MB of JavaScript. CI on macOS (before these changes) showed 2.1 s before the page's time origin and 2.8 s between the explorer and Monaco; the next CI run tells how much of it the window-at-launch change takes.

### CI on the three OS, interleaved (5 Dec 2026)

Separate jobs on separate runners disagreed by up to 2x from one run to the next (the same Tauri build measured 1.6 s and 7.4 s on macOS), so `scripts/benchCompare.mjs` now runs both shells on the same runner, interleaved: 4 rounds of Electron then Tauri, 3 launches each, the first launch of every batch dropped as a warm-up, medians over the 8 others (`ide-bench.yml`, job `compare`). Commit bebfbee4, GitHub runners (Windows: AMD EPYC 4 cores; Linux: Xeon 4 cores, Xvfb, software GL; macOS: M1 virtual, 3 cores):

| | Linux Electron | Linux Tauri | Windows Electron | Windows Tauri | macOS Electron | macOS Tauri |
|---|---|---|---|---|---|---|
| First launch | 5,100 ms | 2,959 ms | 3,047 ms | 3,924 ms | 10,988 ms | 7,863 ms |
| Spawn to usable (warm) | 849 ms | 1,248 ms | 1,167 ms | 1,412 ms | 2,015 ms | 5,826 ms |
| Page: explorer / editor / terminal | 223 / 443 / 581 | 437 / 865 / 1,080 | 189 / 407 / 985 | 256 / 490 / 1,116 | 538 / 1,025 / 1,306 | 1,720 / 3,472 / 4,002 |
| CPU time to usable | 1,695 ms | 2,190 ms | 2,032 ms | 2,852 ms | 3,180 ms | 5,570 ms |
| Memory | PSS 440 MB | PSS 466 MB | private 285 MB | private 349 MB | RSS 583 MB | RSS 564 MB |
| Processes | 8 | 5 | 7 | 11 | 5 | 6 |
| Idle CPU | 0.9 % | 1.1 % | 1.6 % | 1.7 % | 2.4 % | 5.0 % |

Reading: the skeleton is slower once warm on all three (+21 % Windows, +47 % Linux, +189 % macOS) and starts faster from cold on Linux and macOS. Memory is within 6 % on Linux and macOS and 22 % higher on Windows, where WebView2 runs 11 processes against Electron's 7. Most of the warm gap is inside the page (the explorer, Monaco and xterm steps), where Tauri pays a JSON hop to the sidecar per IPC call and, on Linux and macOS, JavaScriptCore instead of V8. macOS is bimodal (2.5 s in one run, 6-8 s in the next on the same build) and is being chased: the window was hidden while its page loaded, which WebKit treats as a background page.

Where the macOS time goes (commit 22c3204d, one Tauri launch traced with `CODEXR_IPC_TRACE=1`, `benchCompare.mjs --trace-tauri`). That run's runner was fast (Electron 855 ms warm, Tauri 2,544 ms); the traced warm launch reached usable at 2.4 s:

| Since launch | Step |
|---|---|
| 0-213 ms | Rust core up, sidecar spawned, main window and its WKWebView built |
| 260 ms | the sidecar's policy received (nothing waits on the sidecar after this) |
| 1,246 ms | WebKit asks for `/index.html`: about 1 s of WebKit's own process launch (WebContent, Networking, GPU) with nothing of ours in between |
| 1,246-1,525 ms | the entry bundle parsed and run before the first IPC call (about 270 ms) |
| 1,525-1,632 ms | the 40-odd start-up IPC calls, each answered within 1-2 ms (the round trip is 1-2 ms against Electron's 0.3, not the gap) |
| 1,625-1,987 ms | the Monaco chunks served at once, then about 360 ms of JavaScriptCore compiling them before the file is read |
| 2,290 ms | terminal created; usable |

So the gap is (1) WebKit's process launch, about 1 s on the virtual M1, before any of the app's code runs, and (2) JavaScriptCore compiling the bundles on every launch, where Electron's V8 keeps a code cache across launches. Neither is in the IPC path or the sidecar. The earlier 6 s runs were the same shape on a slower runner (explorer at 1.5-2 s). What follows from it: start-up work the page does before the explorer (the entry bundle) and before the editor (Monaco's chunks) costs about 2-3x more on JavaScriptCore than on V8, so shrinking what loads at start is the lever on Linux and macOS, and it helps Electron too.

## 9. Scene view (R5 #483)

State on 4 Dec 2026: on the Tauri build the analysis scene opens beside the code as on Electron. Verified by running here (Linux x64 container, Xvfb, WebKitGTK 2.52, software GL, a two-file project, screenshots in the project files `ide-tauri/screenshots/r5-*.png`): the folder's automatic XR analysis opens the scene in the right slot; it follows a window resize and zen mode, hides while the welcome dialog is over it and comes back after; the close button removes it and a new analysis (File, XR) opens a second one on another port; a drill-down card's *Open in editor* opens `app.py` in Monaco through the scene bridge; saving a file updates the scene live; scene text renders with the vendored font.

```
src/main/analysis/sceneView.ts (unchanged flow)        src-tauri/src/scene.rs
  new WebContentsView / addChildView / loadURL  ---->  host.scene.create: Window::add_child (unstable multiwebview),
  setBounds / setVisible                        ---->  host.scene.setBounds (applied in order on the reader thread)
  webContents.close / focus / executeJavaScript ---->  host.scene.close / webview.focus / scene.eval
  ipcMain.on(SCENE_OPEN_IN_EDITOR_CHANNEL)      <----  scene.message <- codexr_scene <- out/sceneBridge (init script)
```

- **The seam.** `src/sidecar/tauriHost.ts` implements `WebContentsView` (made in the core on its first `loadURL`, with the bounds and visibility set before), `contentView.addChildView`, and `ipcMain.on` for the scene bridge, so `sceneView.ts`, `analysisService.ts` and `ipc.ts` run unchanged. The scene webview is labelled `scene-<n>`, incognito (Electron's in-memory partition), may navigate only on its own server's origin, and new windows are refused.
- **Bridge.** `src/sceneBridge` (an IIFE in `out/sceneBridge/index.js`, injected into the scene webview only) defines the frozen `CodeXRHostBridge.openInEditor`, as Electron's scene preload does, and talks through one command, `codexr_scene`. `capabilities/scene.json` grants it to webviews `scene-*` on loopback pages (`http(s)://127.0.0.1:*`, `localhost:*`) only; the core checks the label and the origin it opened the view on again, and the sidecar hands the message to the same `ipc.ts` listener (path inside the open folder, sender frame = main frame).
- **Offline libraries.** A system webview cannot intercept `https`, so the shared core serves them: `@codexr/core/server/http/localSceneLibraries` (off by default, the VS Code plugin is unchanged; the IDE turns it on in `coreRuntime.ts` on both shells). Pages sent to this machine get the pinned CDN URLs rewritten to `/__codexr/scene-libraries/<file>`, served from `apps/vscode-extension/test/vendor/scene-libraries` (only the table's files); A-Frame's font root and BabiaXR's default font URL are rewritten inside the served scripts. Pages sent through the Cloudflare tunnel are not rewritten (guests and headsets keep the CDNs). The Electron scene session keeps its interception as a second line.
- **Enter XR.** A Tauri webview's `eval` returns nothing and cannot carry the person's gesture. `executeJavaScript` on a scene view runs the expression through the bridge (`sceneEvalScript`, answers matched by a random id and the view's label). Where `navigator.xr` exists (WebView2) and a headset is reported, Enter XR asks the scene to show its own Enter XR button, and the click inside the scene starts the session; the header says so. Where it does not (WKWebView, WebKitGTK: R1 spike), `SceneInfo.xrUnavailable` hides the header's Enter XR and the note points at *Open in browser* and *On a headset*: no dead button. The same change fixes the LivePanel check, which compared `startsWith('livepanel')` against kinds named `<target>-livepanel` and never hid the button.
- **Windows by label.** A window with the scene beside its page holds two webviews, and Tauri then no longer returns it from `get_webview_window`: the host looks windows up with `get_window` and webviews with `get_webview` (the first run showed "no window main" on focus).

Deviations: the XR permission is not armed or checked on Tauri (no webview permission handlers before R9; the in-scene click is the gesture, and WebView2 applies its own prompt); the scene's other requests are not filtered (Electron's `onBeforeRequest`; R9, or a CSP from the core in IDE mode); the screen picker stays degraded (R9, logged). Not verified by running: Enter XR on WebView2 with a headset, the eval path in a real webview (unit-tested in a VM context only, since Linux hides the button), Windows and macOS (CI), the Agent Flow view (scene-side, not exercised here). Left: a headset test on Windows. (R9 added the permission handlers and the screen capture path, and explains why request filtering has no Tauri equivalent: section 12.)

## 10. Extension webviews (R6 #484)

State on 4 Dec 2026: on the Tauri build VS Code extensions' webviews (`createWebviewPanel`, `registerWebviewViewProvider`) work as on Electron: each is a sandboxed `<iframe>` of the workbench on an origin of its own, with the same `acquireVsCodeApi` bootstrap, the same `postMessage` bridge (the workbench accepts a page's messages only from that frame's window and origin), the extension's own `<meta>` CSP, files only from its `localResourceRoots`, and the workbench's `frame-src` limited to webview origins.

```
extension host (webviews.ts)          sidecar (Node)                                  Rust core / webview
  cspSource, asWebviewUri  <- init --  webviewRegistry.ts (the same rules as Electron)
                                        configureWebviewOrigins(scheme | loopback)
  create/html/post ---------------->   extensionHostManager: create + origin ----->   renderer webviewHost.ts: iframe src = origin
                                        webview.resolve  <---- codexr-webview://<id>/ ---- webviews.rs (Linux, macOS)
                                        http://<id>.localhost:<port> (Windows) <--------- the iframe, straight to 127.0.0.1
```

**The choice: the scheme where it gives one origin per webview, loopback where it cannot.**

- **Linux (WebKitGTK) and macOS (WKWebView): a Tauri custom scheme, `codexr-webview://<id>/`**, the same URL as on Electron. Both engines take the host of a custom-scheme URL as part of its origin, so every webview id is an origin of its own (verified on WebKitGTK 2.52: `location.origin` is `codexr-webview://<id>`, the parent is unreachable, `postMessage` with that target origin arrives). `src-tauri/src/webviews.rs` registers the scheme and forwards each request to the sidecar (`webview.resolve`); the sidecar answers from the registry Electron uses (`webviewRegistry.ts`): the page as text, a file as a path the core reads. Nothing listens on a port, and nothing depends on name resolution.
- **Windows (WebView2): a loopback server in the sidecar, `http://<id>.localhost:<port>/`.** WebView2 has no custom schemes: wry reaches a scheme `x` as `http://x.localhost/` (and hands the handler `x://localhost/...`, the lesson of `is_app_request`), so every webview would share the one origin `http://codexr-webview.localhost`, and a filter for per-webview subdomains is not something wry offers. So on Windows the scheme is not registered and the sidecar serves webviews itself on `127.0.0.1` (a free port, `src/sidecar/webviews.ts`): one host name, so one origin, per webview. Chromium resolves `*.localhost` to loopback without asking DNS. The Host header must be exactly `<known id>.localhost:<port>`, so a DNS-rebound page (which sends its own host name) and plain `127.0.0.1` get a 404; ids are 128 random bits, so another local process or a web page cannot guess one either.
- Rejected: loopback everywhere (on Linux it relies on the engine resolving `*.localhost`: glibc does not here, WebKitGTK 2.52 does it itself, macOS was not checked; and it opens a port where none is needed), a scheme per webview (schemes are registered when a webview is created, webviews come and go at run time), one shared origin on Windows (any webview could then read every other's DOM and storage).

How the origin travels: the main-process code names it once (`webviewRegistry.ts` `configureWebviewOrigins`, the scheme unless the sidecar starts the loopback server), the extension host gets it in its init data (`HostInitData.webviewOrigins`: `cspSource`, `asWebviewUri`), the renderer in each `create` event (`origin`: the frame's `src`, the `postMessage` target and the origin check), and the workbench CSP's `frame-src` is built from it (`webviewFrameSources`). Electron keeps `codexr-webview:` everywhere and is unchanged. `CODEXR_WEBVIEW_LOOPBACK=1` forces the loopback server on any OS (`0` turns it off), to try the Windows path on Linux.

Other pieces: the app window's navigation rule also accepts webview pages (either spelling) and `about:blank`/`about:srcdoc`, because WebKitGTK and WKWebView ask it for frame navigations too (Electron's `will-frame-navigate` rule for the workbench's child frames). The scheme handler answers only the app's windows, never a scene view. Tauri's own IPC stays out of the frames: its initialization scripts (`__TAURI_INTERNALS__`, the invoke key) and the IDE's bridge are main-frame only, so a page sees no `window.codexr` and no Tauri internals, and a hand-made `ipc://localhost/codexr_ipc` request from a page is never answered.

Verified by running here (Linux x64 container, Xvfb, WebKitGTK 2.52, software GL, scratch profile; screenshots in the project files `ide-tauri/screenshots/r6-*.png`):

- A test extension's panel (`enableScripts`, `localResourceRoots`, its script and stylesheet through `asWebviewUri`, a strict `<meta>` CSP built on `cspSource`) loads on `codexr-webview://<id>/`; the page's first `postMessage` reaches the extension, whose reply comes back (`pong 1`), and a click on its button makes a second round trip; the page sees no `window.codexr` and no `__TAURI_INTERNALS__`, cannot touch `window.parent.document` or `window.top.location` (SecurityError), and its fetches to the app (`codexr://app/`), to another webview's origin, to `http://ipc.localhost` fail and to `ipc://localhost/codexr_ipc` never answer.
- The same with `CODEXR_WEBVIEW_LOOPBACK=1`: the panel loads from `http://<id>.localhost:<port>/` and the round trip works (the Windows code path, on WebKitGTK).
- The Code-XR extension, packaged from `apps/vscode-extension` (`code-xr-1.2.1.vsix`) and installed in the profile: its Visualization Settings color picker opens as a webview (its template files from the extension folder), and *Apply Color* sends the choice back: the tree shows `Background Color #F44336` and the extension's notification confirms it. `npm run compat` on the same vsix: activated.
- A webview frame follows its tab when the side bar is hidden (the layer over the slot, unchanged).

Not verified by running: Windows (WebView2) and macOS (WKWebView) at all, so neither the loopback server inside WebView2 nor the scheme on WKWebView; webview views in a side bar section (unit-tested, same code path); `command:` links and external links from a page. Seen twice in about fifteen runs and not investigated: the test extension's panels, opened during activation at start-up, were missing from the editor area (the extension had created them; once with a profile reused from an earlier run, once while the scratch profile was setting up its Python environment). It looks like the start-up order of the workbench, not the serving, and was not reproduced on Electron or with the panel opened later.

Deviations: none from the plan's design (`<id>.localhost` on loopback is used where custom schemes cannot give per-webview origins, Windows only). Electron's `protocol.handle` stub in `tauriHost.ts` is now a silent no-op: the sidecar serves webviews through `webviews.ts`, not that seam.

## 11. Workspace and terminal in the Rust core (R7 #485)

State on 5 Dec 2026: on the Tauri build the Rust core answers the workspace and terminal channels itself. The renderer's call goes `codexr_ipc` → `native.rs` → the Rust module, on a blocking thread (`spawn_blocking`), with no hop to the sidecar. Requests, answers and events keep the shapes in `src/shared/api.ts` and the TS handlers, error messages included (`ENOENT: no such file or directory, realpath '<path>'`, the `MODIFIED_ON_DISK` marker). Electron is unchanged: it keeps the TS handlers until R13.

```
renderer --codexr_ipc--> main.rs: native channel? --yes--> native.rs --> workspace.rs / watcher.rs / search.rs
                                                                       terminal.rs + profiles.rs / recent.rs
                                     --no---> sidecar (ipc.ts, as before)
sidecar --host.workspace.set {window, root}--> core   (in order: in place before the IPC answer reaches the page)
sidecar --host.terminal.* / host.recent.*----> core   (task and program terminals, agents' commands, recent list)
core ----workspace.fileSaved / filesChanged--> sidecar (metrics), terminal.output / terminal.exit (its terminals)
```

**What moved to Rust** (the list is `NATIVE_CHANNELS` in `native.rs`; `src/shared/nativeChannels.ts` mirrors it, and a unit test checks the two lists are equal, that every channel has a dispatcher arm, and that each is in `ALLOWED_IPC_CHANNELS`):

| Area | Channels (`codexr:workspace:` / `codexr:terminal:`) | Rust module, crates |
|---|---|---|
| Files | `list-directory`, `list-files`, `read-file`, `read-image`, `read-document`, `write-file`, `create-entry`, `rename`, `copy-path`, `copy-entry`, `move-entry`, `trash`, `reveal-in-os` | `workspace.rs` (port of `workspace.ts`, `workspacePath.ts`), `ignore_rules.rs` (port of `ignoreRules.ts`), `collation.rs` (`icu_collator` 2.4.1, `icu_locale_core` 2.4.0), `trash`, the opener plugin |
| Watcher | `set-watched` and the change events | `watcher.rs`, `notify` 9.0.0: one non-recursive watch per folder, 150 ms batches |
| Search | `search`, `cancel-search`, `replace-in-files` and the result/done events | `search.rs`, `jsregex.rs` (`regress` 0.12.0), and for literal queries `grep-searcher` 0.1.18, `grep-regex` 0.1.15, `grep-matcher` 0.1.10, `regex` 1.13.2 |
| Recent folders | `recent-folders` | `recent.rs`: the same `recent-folders.json`, ten entries |
| Terminal | `profiles`, `set-default-profile`, `add-custom-profile`, `remove-custom-profile`, `create`, `input`, `resize`, `kill` and the data/exit events | `terminal.rs`, `profiles.rs`, `portable-pty` 0.9.0: the same `terminal-settings.json`, 20 terminals per window, output flushed every 5 ms or 64 KiB, every pty killed on exit (3 s budget, before the sidecar) |

All versions are pinned in `Cargo.toml` and `Cargo.lock` (`windows-sys` 0.61.2 on Windows only). The release binary went from 7.74 MB to 8.61 MB on Linux x64 (+0.5 MB for files, watcher and terminal, +0.35 MB for search), then to 10.44 MB with the parity work of #496 (the JavaScript regex engine, and ICU4X's collation tables for every CLDR locale, which are most of the 1.83 MB).

**Shared state with the sidecar.** Each piece of state has one owner, and the other side keeps a copy that the owner updates.

- *The open folder* stays owned by the sidecar. It opens folders through the folder picker, the recent list, the command line and trust prompts, which are dialogs and settings that live there. Whenever a window's folder changes (opened, closed, window gone), `nativeWorkspace.ts` sends `host.workspace.set {window, root}`. The core answers that request in order on the reader thread, like `host.scene.setBounds`, so the folder is in place before the IPC answer that opened it reaches the renderer: the renderer's next `list-directory` always sees the new folder. The core drops a window's folder and its watcher when the window is destroyed or its page starts loading again.
- *Trust* is not copied. None of the moved channels is trust-gated on Electron either (trust gates Git, tasks, the extension host and analysis), so the core does not need it.
- *Settings*: the two files the moved code reads, `terminal-settings.json` (profiles) and `recent-folders.json`, are now owned by the core. It is the only writer of both on Tauri, and the sidecar asks it: `host.recent.list|add|remove|clear` (each answers the list as it is now, which the sidecar keeps as its copy for the menu and the welcome page) and `host.terminal.defaultProfile`. Other settings stay with the sidecar until R8.
- *Core → sidecar notifications*: the sidecar still computes metrics, so the core tells it about `workspace.fileSaved {window, path}` after a write and `workspace.filesChanged {window, paths}` after a watcher batch. Both use the same functions as Electron (`measureSavedFile`, `measureChangedFiles` in `ipc.ts`).
- *Terminals the sidecar starts* (tasks, program runs, the agents' `commandRunner`) run on core ptys through `host.terminal.spawn|input|resize|kill`, with `terminal.output` / `terminal.exit` coming back. The sidecar buffers events that arrive before the spawn's answer (`nativeTerminal.ts`). A terminal the renderer can see goes to it as usual; a hidden one (the agents') reaches only the sidecar.

The rule behind it: the core owns state that only the moved code reads and writes. State that also drives dialogs, menus or other services stays in the sidecar and is copied to the core by one ordered request, so neither side waits on the other on the hot path.

**Parity with the TypeScript code (#496).** The four deviations R7 accepted are closed; the Rust core now gives the TypeScript answers:

1. *Search patterns* are JavaScript patterns. The TypeScript code builds `new RegExp(source, 'g' | 'gi')` (no `u` flag), and `jsregex.rs` runs that same source on `regress`, an ECMAScript engine, over UTF-16 code units: look-around, backreferences, named groups, Annex B syntax (`\8`, `]`, `a{`, legacy octal), ASCII `\w`/`\b`/`\d`, `.` as one code unit, and per-line matching (lines split on `\n`, one trailing `\r` dropped), so `^`/`$` are a line's ends as before. regress's non-`u` case folding departs from the specification (it folds `ſ`, `ı`, `K`, `Ω`, `Å`, `ϴ`, `ẞ` with their partners), so without case the pattern is compiled case-sensitively after every literal and class is mapped through JavaScript's Canonicalize, and the line is matched in canonical form (one unit for one unit, backreferences included). Escapes and classes are decided in `jsregex.rs` too (`\u{61}` is `u` 61 times without `u`, `[\c1]` is U+0011, `\12` is a backreference only with twelve groups) and every class reaches regress as explicit ranges. Replacement expands `$$`, `$&`, `$1`..`$99`, `$<name>` on UTF-16 units as `expandReplacement` does, and empty matches step one unit, as `findInText` and `String.replace` do. The fast path is kept where Rust's `regex` means the same thing: a literal query that is case-sensitive, or ASCII, runs on `grep-searcher` with Unicode off for `\b` and case folding.
2. *`.gitignore`* is the TypeScript subset, ported line by line (`ignore_rules.rs`): the root `.gitignore` only (nested ones are not read, on either shell), comments, `!`, trailing `/`, anchoring `/`, `*`, `?`, `[...]`, `**`, escapes and JavaScript's trailing-whitespace rule. Each rule becomes the same regex source and runs on `jsregex.rs`, so `?` matches one UTF-16 unit and a malformed rule (`[z-a]`) fails the open with the same `Invalid regular expression: /…/: ` error. The include/exclude globs use the same code (`compileGlobs`, `pathMatches`), and a malformed glob ends the search with the TypeScript `SyntaxError: …` message. The `ignore` crate is gone.
3. *The natural sort* is `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })` through ICU4X's collator (`collation.rs`), which carries the same CLDR rules as V8's ICU: accents and case ignored (`é` with `e`), digit runs by value, and the locale's tailoring (`ñ` after `n` in Spanish, `å` after `z` in Swedish). The locale is V8's default, which is ICU's: measured on Electron 45 under Linux it follows `LC_ALL`, then `LC_MESSAGES`, then `LANG` (not `LANGUAGE`, not the app's display language), `C` gives `en-US`; Windows asks `GetUserDefaultLocaleName`, as ICU does. Ties keep `fs.readdir`'s order, which libuv sorts by bytes on Unix: the Rust core sorts by bytes first and then stable-sorts, so `README.md`, `Readme.md`, `readme.md` come out in the same order. `workspace.ts` exports `NATURAL_SORT_OPTIONS` so the options cannot drift.
4. *Case-only rename*: the TypeScript code allows a taken name when `lstat` gives the same `dev` and `ino`, on every OS. On Windows the Rust core now reads the same two numbers (`GetFileInformationByHandle` on the entry itself: volume serial number and file index, which is what libuv's `lstat` reports) instead of comparing lower-cased paths, and compares them as doubles, as JavaScript numbers are.

*How parity is tested.* `test/rustParity.test.ts` runs the TypeScript implementation (`compileQuery`, `findInText`, `replaceInText`, `parseGitignore`, `isIgnored`, `compileGlobs`, `pathMatches`, `Intl.Collator` with `NATURAL_SORT_OPTIONS`, `Workspace.listDirectory` and `rename`, `listWorkspaceFiles`) on fixed inputs and checks the outputs committed in `test/fixtures/rust-parity/`; it fails when they go stale, and `CODEXR_UPDATE_PARITY=1 npm run test:unit` rewrites them. `src-tauri/src/parity.rs` runs the Rust implementation on the same files (`include_str!`, so `cargo test` rebuilds when they change). Covered: 2,110 search cases (640 hand-written queries over five texts with accents, `ß`/`ẞ`, Greek sigma, Turkish dotted and dotless i, `ſ`, Kelvin, Ohm and Angstrom signs, emoji, CJK, CRLF, long lines; look-ahead/behind, backreferences, named groups, whole word, invalid patterns, replacements with `$1`/`$&`/`$<name>`; plus 1,500 seeded random patterns), the canonical form of all 65,536 BMP units against V8's `toUpperCase`, six `.gitignore` files and twelve globs over 38 paths (negation, anchoring, `**`, escapes, BOM, CRLF, malformed), 117 names compared pairwise in 16 locales, and a real folder (dotfiles, `README.md`/`Readme.md`/`readme.md`, `file2`/`file10`/`file02`, `é`/`Ü`, a nested `.gitignore`, an emoji name) listed folder by folder, walked by quick open, and renamed (a taken name, a hard link, case-only both ways, a missing entry). Before the fixtures, a differential run against Node (about 330,000 random patterns and texts) found the regress quirks handled above (case folding, `\u{…}` without `u`, quantified assertions, escaped surrogate pairs joined); none were left after the fixes.

What still differs, and why:

- The *reason* inside an invalid-pattern message is regress's wording (`Unbalanced parenthesis`), not V8's (`Unterminated group`); everything before it (`Invalid regular expression: Invalid regular expression: /(/gi: `) is the same, and the same patterns are refused.
- A lone surrogate in a result preview (a match of `.` on half an emoji, or the 40-unit cut landing inside a pair) reaches the renderer as U+FFFD: the JSON the core sends cannot carry a lone surrogate. Every offset is the same and it draws the same. Replaced text was already U+FFFD on both, since Node's UTF-8 encoder writes it so.
- A pattern with group modifiers (`(?i:…)`, which Electron 45's V8 accepts) cannot be canonicalized as a whole and uses regress's own case folding, so the seven characters above can fold differently inside such a pattern. Duplicate named groups and modifiers are accepted as in Electron 45; the fixtures leave them out because Node 22 refuses them.
- The collation and case tables are ICU4X 2.4's and Rust 1.97's Unicode, not the exact ICU inside Electron 45: identical on every fixture case against Node 22's ICU 78.3; a character added in a later Unicode version could compare differently.
- The default locale was measured on Linux only; on macOS (environment variables, as ICU reads them) and Windows (`GetUserDefaultLocaleName`) it follows ICU's documented behaviour, not a run. The Windows code paths (`entry_id`, the locale call) pass `cargo check --target x86_64-pc-windows-msvc` here and have not run.
- Quick open's order is the file system's on both (TypeScript walks `fs.opendir`, Rust `read_dir`, both breadth first), so the fixture compares the set of files; the folder fixture is skipped on a case-insensitive disk, where it cannot be created.

**Before and after** (Linux x64 container, Xvfb 1920x1080, software GL, `node apps/ide/scripts/bench.mjs --runs=4 --idle-seconds=10 -- apps/ide/src-tauri/target/release/codexr-ide`, monorepo opened, median of 4; "before" is the release build of bebfbee4, "after" the build of 2d8f178b, same machine, one after the other):

| Metric | Tauri before R7 | Tauri after R7 |
|---|---|---|
| Spawn to usable | 1,517 ms | 1,450 ms |
| Renderer: workbench / editor / terminal ready | 480 / 1,055 / 1,365 ms | 433 / 1,009 / 1,270 ms |
| CPU time to get there | 2,920 ms | 2,310 ms |
| Memory, whole tree (PSS / RSS) | 425.7 / 611.1 MB | 417.3 / 603.2 MB |
| of which sidecar / Rust core (PSS) | 67.0 / 84.4 MB | 51.6 / 87.5 MB |
| Idle CPU (10 s) | 1.5 % (runs 1.7, 1.5, 1.5, 1.8) | 1.8 % (runs 1.9, 1.9, 1.8, 1.8) |

Reading: start-up is 4 % faster to usable and uses 21 % less CPU, because the explorer, quick open and the terminal no longer go through the sidecar's JSON hop and Node's module loading for them. The sidecar is 15 MB smaller (node-pty and the watcher are not loaded) and the core 3 MB bigger. Idle CPU is 0.3 points higher, within the spread of the runs. Per-thread sampling of the core over 10 s idle showed 1 to 2 ticks in total, and no IPC happens at idle, so the difference is not in the core (the web process and Node account for the rest). A bug found this way was fixed before measuring: listing a watched folder made inotify report an `IN_OPEN` access event, which made the renderer relist every 160 ms. Access events are now ignored (`watcher.rs`, with a test that fails without the fix).

Verified by running here (Linux x64, scratch folder and profile through `CODEXR_USER_DATA`, `CODEXR_IPC_TRACE` showing "answered in Rust"): the explorer lists the folder (`list-directory`), quick open (`list-files`), Monaco opens a file (`read-file`), `set-watched` is set up, and a file created outside the app shows in the explorer through the watcher. The terminal profiles load, and a terminal is created and runs a command whose output is drawn (bench run). `recent-folders.json` is written by the core, and a second launch without `--folder` lists it. Rust unit tests (58) cover the ports module by module, with real ptys and a real watcher on Unix.

Not verified by running: search and replace from the UI (Rust tests only), trash, copy and move, rename, the custom profile dialogs, and task and program terminals on Tauri (TS test with a fake core only). Windows and macOS are not verified at all.

**What runs where after R7, and what CI must prove on the other OS.** These code paths compile by reasoning only and are not built here:

- Windows: ConPTY through `portable-pty`, and the Git Bash lookup through `reg.exe` with `CREATE_NO_WINDOW` (`profiles.rs`, `cfg(windows)`); stripping the `\\?\` prefix from real paths handed to the trash, the shell and a terminal's folder (`plain_path`); case-insensitive containment (`same_component`) and `same_entry`; the profile folder under `%APPDATA%`; `trash` on the Recycle Bin.
- macOS: `notify`'s FSEvents backend used non-recursively, one watch per folder (FSEvents delivers coalesced events, and the 150 ms batch has to absorb them); login shells (`-l`) for the default profile; the profile folder under `~/Library/Application Support`.
- Both: the Rust tests marked `cfg(unix)` (ptys, inode comparison) do not run on Windows. A `cargo test` on a Windows runner runs the rest; no CI job runs `cargo test` on Windows or macOS yet. The `ide-bench.yml` jobs build the release binary on all three OS, so they prove the code compiles there and the bench exercises the explorer and the terminal; the tests are still owed.

**Degraded / left for later.** Nothing new is degraded on Tauri: every channel that moved keeps working, and none logs a "not yet on Tauri" line.

- Still in the sidecar: `workspace:current`, open folder, open recent, close folder and Save As (they open dialogs or change the folder, which the sidecar owns), trust, settings and every other channel (R8).
- `node-pty` stays a dependency: Electron uses it until R13. On Tauri it is no longer loaded.
- Seen once in a trace and not investigated: a Monaco page error "request is not allowed by the user agent". It looks unrelated to this story (clipboard or permission related in WebKitGTK) and was probably there before.

## 12. Native UI pieces (R9 #487)

State on 5 Dec 2026: every "not yet on Tauri (R9)" line is gone. The pieces either work as on Electron or, where a system webview cannot do what Chromium did, use the engine's own equivalent; the cases are listed below. Electron is unchanged.

| Piece | Electron | Tauri after R9 | Where |
|---|---|---|---|
| Message boxes | `dialog.showMessageBox`: any number of buttons, `defaultId`, `cancelId`, checkbox | The same options in the OS's own dialog: `GtkMessageDialog` (Linux), `TaskDialogIndirect` (Windows), `NSAlert` (macOS), one button per label in order, answering `{response, checkboxChecked}` | `src-tauri/src/message_box.rs`, `src/sidecar/messageBox.ts` |
| Application menu | `Menu.buildFromTemplate` / `setApplicationMenu` | The same template, sent as plain nodes (`src/sidecar/menuModel.ts`) and built with `tauri::menu`; accelerators, checkboxes, roles, the macOS app and Help menus; `keybindings:set-menu` and the display-language rebuild reinstall it | `src-tauri/src/menu.rs` |
| About | `app.setAboutPanelOptions` + a message box | The same box, with the shell's versions: Tauri and the engine (WebKitGTK, WebView2 or WKWebView), plus Node.js | `shellVersionList()` in both seams |
| Status bar, welcome page | "Electron x · Chromium y" | `AppInfo.runtime`, from the shell: "linux · Tauri 2.13.0" | `ipc.ts`, `workbench.ts` |
| Permissions | `setPermissionRequestHandler` per session | `on_permission_request` on every webview asks the sidecar (`permission.request`), which runs the session's handler; no answer within 5 s, or no sidecar, denies | `src-tauri/src/permissions.rs`, `TauriSession` |
| Screen picker (virtual screen) | `setDisplayMediaRequestHandler` + `desktopCapturer` + a message box listing the sources | The engine's own picker, behind the same rule (a scene on its own server, COLLAB-IDE-1) | `permissions.rs`, `handlePermissionRequest` |
| Clipboard from the renderer | `navigator.clipboard.writeText` (Chromium grants it) | `window.codexr.app.writeClipboard` → `codexr:app:write-clipboard` → the host clipboard, on both shells (16 MiB cap) | `ipc.ts`, `codexrApi.ts` |
| Renderer build | `target: chrome140` | `['chrome140', 'safari16']`: the CSS gains the `-webkit-` prefixes WebKit needs (`user-select`, `backdrop-filter`), ~20 KB | `scripts/viteConfigs.mjs` |
| `field-sizing: content` | Chromium only | The chat composer grows by script where `CSS.supports('field-sizing','content')` is false | `src/renderer/fieldSizing.ts` |
| Drag and drop | HTML5 drops reach the page | Windows are built with `disable_drag_drop_handler()`, so Tauri's file-drop handler no longer swallows HTML5 drops (WebView2 and WebKitGTK) | `host.rs` |
| CSP nonces | none (Electron serves the header) | none: `tauri.conf.json` keeps `csp: null` and `dangerousDisableAssetCspModification: true`, so Tauri adds no nonce or hash, which would cancel Monaco's inline styles under `'unsafe-inline'`; the core serves the sidecar's policy as a header (section 8) | test pin |

**Message boxes.** plugin-dialog (rfd) stops at three buttons with fixed roles, reorders them by platform convention and has no checkbox, so the index it answers is not always the button's place in the list. `message_box.rs` ports Electron's three implementations instead (message_box_gtk.cc, message_box_win.cc with `noLink`, message_box_mac.mm). The dialog runs on the main thread (`run_on_main_thread`) and the request thread waits for it. `cancelId` follows Electron's default when it is not given (`electronCancelId`: the first button labelled Cancel or No, else 1 when `defaultId` is 0 and there are several buttons, else 0), and closing the dialog answers it. `TaskDialogIndirect` is looked up at run time (`GetProcAddress` on comctl32), because it exists only in comctl32 v6, which the manifest `tauri-build` embeds selects; without it the box answers its cancel button and logs why.

**The menu.** The template keeps being built by `src/main/menu.ts`, unchanged. `menuModel.ts` turns it into nodes (`click` handlers stay in the sidecar under an id), and `menu.rs` builds them. A click on a `js:` item, Close or Quit comes back as `menu.click {id, window}`; the other roles act in Rust (minimize, full screen, reload, zoom, undo/redo/delete/paste through `execCommand`, devtools in debug builds only). An identical menu is not sent twice. Choices forced by muda (`tauri::menu`), found by running:

- On GTK, muda's predefined Copy, Cut, Paste and Select All show their key but do not register it (the page handles the key), while Undo and Redo do register Ctrl+Z, which took it away from Monaco. On Linux, Undo and Redo are therefore custom items that run `document.execCommand`, with the key shown but not registered.
- GTK handles a menu's accelerators before the page, so the items Electron builds with `registerAccelerator: false` are sent without an accelerator at all (the keybinding service handles those keys in the page, as on Electron).
- Zoom in/out/reset: Tauri zooms the webview, so the scene view's bounds are scaled by the window's zoom factor (`scene.rs zoomed`): the scene keeps to its slot. 0.5 zoom levels per step, factor 1.2^level, as Chromium.
- muda names `Plus` `Equal`; `role_accelerator` gives each role Electron's default key per OS.

**Permissions.** The engines call their permission hook synchronously on the main thread (WebKitGTK's `permission-request`, WebView2's `PermissionRequested`, WKWebView's media capture delegate), so `permissions.rs` sends `permission.request {webview, kind, url}` and waits up to 5 s. The sidecar maps wry's kind to Electron's name (`electronPermission`: microphone and camera become `media` with their media type, `other` becomes `unknown`) and runs the handler of the webview's session: the app's pages have none (deny), the scene's session grants XR right after Enter XR (#19, `sceneXrPolicy.ts`) and nothing else. Autoplay is left to the engine (`Default`): Electron has no permission for it either. This closes a hole: without a handler, wry granted camera and microphone on WKWebView.

**Screen capture for the virtual screen.** A system webview cannot be handed a stream picked outside it: there is no `desktopCapturer` and no way to answer `getDisplayMedia` with a source. So the scene's capture goes to the engine's own picker, behind the same rule as on Electron (a scene, on its own origin, with a display-media handler set):

- WebKitGTK exposes `getUserMedia` and `getDisplayMedia` only with its `enable-media-stream` setting, which the scene views and (#951, dictation in the chat) the app windows turn on (`enable_media_stream`); every request is still decided by the sidecar, a screen capture from a window is refused, and the capture goes through the desktop portal's picker (PipeWire).
- WebView2 starts a capture without a permission request, so `ScreenCaptureStarting` (`ICoreWebView2_27`, WebView2 1.0.2420+) asks the sidecar the same question and cancels it when refused (`guard_screen_capture`, every webview of the core). An older runtime has no such event and its own picker decides (logged).
- WKWebView reports only camera and microphone to its delegate; its `getDisplayMedia` (macOS 13+) shows the system's picker.

`desktopCapturer.getSources` resolves `[]` on Tauri, and the many-button source picker of Electron is not shown there.

**Request filtering.** Electron's scene session cancels requests that are not HTTPS, loopback, `data:`, `blob:` or `about:` (`webRequest.onBeforeRequest`). A system webview gives no hook on a page's subresource requests, so that call is a silent no-op on Tauri, documented in `TauriSession`. The equivalent there is the core's navigation rule (the scene view only navigates to its own server) and the local copies of the libraries the scene loads (section 9, `localSceneLibraries`), so the scene needs no CDN. A CSP from the scene server in IDE mode would close it fully; it belongs to the scene templates, which are the VS Code plugin's and stay untouched here.

**Deviations from the issue.**

- The screen picker is the engine's, not a Code-XR message box listing sources (no API can feed the chosen source back to the page).
- On macOS the alert is app-modal (`runModal`), not a sheet on its window as Electron does with a parent: a sheet answers through a completion handler on the main run loop, which the waiting request thread cannot block on. It looks different, answers the same.
- The About box has no icon (Electron passed the app's `NativeImage`; the message box takes none yet).
- A role this OS has no item for (the Speech items outside macOS) is left out of the menu, where Electron ignored it.
- No nonces were added: Tauri's own nonce injection is what is turned off, on purpose (above).

**Verified by running** (Linux x64 container, Xvfb 1600x1000 without a window manager, WebKitGTK 2.52.6, release build, `CODEXR_NODE=$(which node)`, scratch folder and `CODEXR_USER_DATA` profile, a scratch extension showing a modal message with four items; screenshots in `ide-tauri/screenshots/r9-linux-*.png`):

- A modal with five buttons (four items and Cancel): pressing "Gamma" answered index 2, Escape answered the cancel id (the extension got `undefined`), Enter pressed the default button.
- The menu bar (File, Edit, View, Go, Window, Help) with accelerators and checkboxes drawn; Ctrl+B toggles the side bar through the menu's accelerator; Ctrl+= zooms and the scene view follows its slot; Edit > Undo undoes in Monaco and Ctrl+Z still reaches Monaco.
- Help > About shows Tauri 2.13.0, WebKitGTK 2.52.6, Node.js 22 and the dependencies; the status bar says "linux · Tauri 2.13.0".
- The scene's Share button now reaches WebKit's `getDisplayMedia` (it was refused before).
- The copy-scene-address action writes the host clipboard: the X CLIPBOARD selection held `http://localhost:3000` afterwards.
- Light and dark themes render the workbench; the dialogs and the menu draw in the GTK theme.

**Not verified, and why:**

- The capture itself on Linux: the container has no desktop portal or PipeWire (WebKit logs "Video capture was requested but no device was found"), and the scene template asks for `audio: true` and Chromium-only constraints, which WebKit rejects ("Invalid constraint"). The template is the VS Code plugin's; making its constraints portable is a follow-up there.
- Dark GTK chrome: the container has only GTK's default theme, so the menu and dialogs stayed light under the dark workbench. On a desktop they follow the system's GTK theme, as Electron's do.
- Pasting into Monaco text copied by another program: the host write is confirmed, but Ctrl+V inserted nothing when another X client owned the clipboard (pastes of the page's own copies work). It looks like WebKitGTK under Xvfb without a clipboard manager, unrelated to the new channel; to check on a desktop.
- The chat composer's growth (needs an agent; unit-tested), the display-language rebuild of the menu, and drag and drop of a file onto the explorer (Xvfb has no drag source).

**What CI must prove on Windows and macOS** (compiled here with `cargo clippy --release --target x86_64-pc-windows-msvc` and `--target aarch64-apple-darwin`, `-D warnings`, never run):

- Windows: `TaskDialogIndirect` found through comctl32 v6 (the manifest), buttons in order, Escape and the close button answering the cancel id, the verification checkbox; muda's menu bar with accelerators while WebView2 has focus (WebView2 takes keys first, so a menu accelerator may need the page to pass it on); `ScreenCaptureStarting` on the runner's WebView2 version; HTML5 drop with the drop handler off.
- macOS: `NSAlert` buttons in order with Return and Escape, the suppression button as checkbox; the app menu (About, Hide, Quit) and Window and Help menus from muda; WKWebView's camera and microphone now denied for the app's pages; the `-webkit-` prefixes on WKWebView (Safari 16 baseline). The minimum macOS version of the bundle belongs to R12.
- All: the light and dark themes on each engine (R11's engine screenshots), and the smoke probes once R11 runs them on Tauri.

**Open problems.**

- GTK prints "no accelerator installed in accel group" (about 26 lines per start) each time muda replaces a menu. Cosmetic; identical menus are no longer re-sent, which keeps it to start-up and real changes.
- The scene's `getDisplayMedia` constraints (plugin side, above).
- Running a script in a webview is still degraded (R5/R11), and the smoke run (R11).

Tests: `test/tauriNativeUi.test.ts` (16) covers the message box request and answer, `electronCancelId`, the menu nodes of the real template on the three OS, the click path (Close, Quit, a checkbox), `aboutPanel`, the permission mapping and decisions (deny without a handler, display capture only for a scene on its own origin), the Vite targets, the CSP pin, the drop handler, no `navigator.clipboard` in the renderer, and the autosize helper. Rust: `message_box.rs`, `menu.rs`, `permissions.rs` and `scene.rs` tests (81 in all with the rest). The release binary is 10.50 MB on Linux x64 (10.44 MB before).

## 13. Profile migration (R10 #488)

State on 5 Dec 2026: on its first start the Tauri build carries over what an existing Electron user has: settings, keybindings, recent folders, trust decisions, terminal profiles, extensions, agents, the renderer's localStorage (layout, tab sessions, layout mode, the tour, folded sections and every other key) and the secrets sealed with Electron's `safeStorage`. Each step runs once; the Electron profile is never deleted, and the only Electron files that change are the vault files, each copied to `<file>.electron-backup` first.

**Where each piece lives, and what moves.**

| Piece | Electron build | Tauri build | How it carries over |
|---|---|---|---|
| Profile folder | `app.getPath('userData')`: `<appData>/<app.name>`, and `app.name` is package.json `productName`, else `name`: `code-xr-ide` (electron-builder's `productName: 'Code-XR IDE'` names the installers and the bundle, not `app.name`; it does not write `productName` into the packaged package.json, checked in `app-builder-lib`). So `~/.config/code-xr-ide` (or `$XDG_CONFIG_HOME`), `%APPDATA%\code-xr-ide`, `~/Library/Application Support/code-xr-ide` | The same folder: `getPath('userData')` in `tauriHost.ts` and `user_data_dir()` in `native.rs`; `CODEXR_USER_DATA` overrides it on both | Nothing to move. A unit test pins the name in package.json, `tauriHost.ts`, `native.rs` and `migration.rs` |
| `settings.json`, `keybindings.json`, `workspace-trust.json`, `recent-folders.json`, `terminal-settings.json`, `extensions/`, `agents/`, `agent-sessions/`, `core/`, `checkpoints/`, `worktrees/` | Written by `src/main` (Node), plain JSON or folders | Read and written in place by the same Node code in the sidecar, or by the Rust ports of R7 in the same format (`recent.rs`, `profiles.rs`) | Nothing to move ("copied once" in the issue became "used in place", which the issue prefers) |
| Renderer localStorage | Chromium LevelDB in `<userData>/Local Storage/leveldb`, origin `codexr://app` | WebKitGTK: `<XDG_DATA_HOME>/org.codexr.ide/localstorage/codexr_app_0.localstorage` (SQLite, measured here); WebView2: `%LOCALAPPDATA%\org.codexr.ide\EBWebView`, origin `http://codexr.localhost`; WKWebView: its default data store | The core reads the LevelDB once and the main window's first page sets the keys (below) |
| Secrets | `KeyVault` files (`agents/keys.json`, `agent-sessions/agent-keys.json`, `agent-sessions/local-model-keys.json`, `extensions/secrets.json`): base64 Chromium OSCrypt blobs | The same files, entries sealed with AES-256-GCM under one key in the OS keyring (`cxr1` prefix, `tauriHost.ts`) | The sidecar opens each OSCrypt blob with the key the OS holds for Electron and seals it again (below) |
| Not carried over | Chromium's own state: `Preferences` (the zoom level the View menu's zoom roles set, per origin), `Cookies`, caches, `Session Storage` (not persistent anyway), the logs | | Left as they are. The zoom level is the only one a person may notice; it is one Ctrl+= away |

**localStorage: read in Rust, set by an initialization script.** `src-tauri/src/migration.rs` loads the LevelDB's files (`CURRENT`, `MANIFEST-*`, `*.log`, `*.ldb`) into the in-memory environment of `rusty-leveldb` 4.0.2 (pure Rust, `default-features = false`: no disk environment), opens it there and keeps the rows `_codexr://app\0<key>`, whose key and value carry Chromium's format byte (0: UTF-16LE, 1: Latin-1). Opening a LevelDB replays and compacts its log, which must not happen in the Electron profile (Electron may even be running), hence the copy in memory. The main window then gets one more initialization script, before its own scripts run, that sets every key the page does not have yet (a value the Tauri build already saved wins) and `codexr.migratedFromElectron`, so a reload does not set them again. The marker is written when the main window's first app page has finished loading, so a window that dies before running the script leaves the step pending.

Why not the other designs: moving localStorage behind the host (an IPC store with a renderer fallback) would touch the fourteen renderer modules that use it and need a key list kept in sync, and it still had to read Chromium's store for users who jump straight from an old Electron version; parsing LevelDB in the sidecar would mean a hand-written log/table/Snappy reader, and the core needs the entries before the window opens, which is before the sidecar is up. The script carries every key of the origin, including ones added after this story, and changes nothing in the renderer.

**Secrets: opened with Electron's key, sealed again.** OSCrypt as Electron 45 writes it (`src/sidecar/profileMigration.ts`; the core's half is `electron_secret_key` in `migration.rs`):

| OS | Blob | Key, and where the core finds it |
|---|---|---|
| Linux | `v11` + AES-128-CBC (IV of 16 spaces) | PBKDF2-SHA1(password, `saltysalt`, 1 iteration, 16 bytes). The password is in the Secret Service, item with `xdg:schema` `chrome_libsecret_os_crypt_password_v2` (then `_v1`) and `application` = `code-xr-ide` (seen here: label "Chromium Safe Storage"), read with `dbus-secret-service` 4.2.0 (already under `keyring`); else in KWallet, folder `Chromium Keys`, entry `Chromium Safe Storage`, over D-Bus (`kwalletd6`, then `kwalletd5`) |
| Linux | `v10` | The fixed password `peanuts`: Electron's `basic_text` fallback. The vault refuses that backend, so such blobs only exist from older runs; they are opened without asking the OS |
| macOS | `v10` + AES-128-CBC | PBKDF2-SHA1(password, `saltysalt`, 1003 iterations). The Keychain password `code-xr-ide Safe Storage`, account `code-xr-ide Key`, then `code-xr-ide`, through the `keyring` crate. macOS asks the person whether Code-XR may read the other app's item: that is the "asked once", from the OS |
| Windows | `v10` + 12-byte nonce + AES-256-GCM + 16-byte tag | `os_crypt.encrypted_key` in `<userData>/Local State`, base64, `DPAPI` prefix, unprotected with `CryptUnprotectData` (`CRYPTPROTECT_UI_FORBIDDEN`): the AES key itself |

The core only hands over the key material (`host.migration.electronSecretKey`, base64); the sidecar does the AES and PBKDF2 with Node's `crypto`, checks the plaintext is valid UTF-8 (a wrong CBC key passes the padding check about once in 256), and seals with the Tauri `safeStorage`. It runs after `initTauriHost` and before `startServices`, so no `KeyVault` has read its file yet. Outcomes:

- Every entry opened: the file is rewritten with `cxr1` entries (mode 0600), after `<file>.electron-backup` is written with the original text. Entries already sealed by the Tauri build are kept as they are.
- The key could not be had (no entry, a locked or refused keyring, the person denied the Keychain prompt, another machine's DPAPI) or an entry does not open: those entries leave the live file (the backup keeps them), and after the first window one native message lists, per vault, the ids to enter again and the reason. The marker records the step as done, so it is asked once.
- No keyring for the Tauri build itself: nothing is touched, one message says the keys move once a keyring is available and that keys entered meanwhile last for the session; the step stays pending and runs again on each start, silently.

**Marker.** `tauri-migration.json` in the profile folder: `{ "version": 1, "localStorage": { "entries": n } | { "source": "none" | "empty" } | { "error": … }, "secrets": { "done", "moved", "unreadable", "reason", "noticeShown" } }`. The core is its only writer; the sidecar reads and records through `host.migration.get` / `host.migration.record`. A benchmark run (and `--codexr-smoke`, until R11 runs it on Tauri) neither reads nor writes anything, as on Electron.

**Verified by running here** (Linux x64 container, Xvfb 1600x1000, `dbus-run-session` with `gnome-keyring-daemon` unlocked, release build, scratch `CODEXR_USER_DATA`, `XDG_DATA_HOME` and `HOME`):

- An Electron profile produced by Electron 45 itself: a small app with `name: code-xr-ide` registered `codexr://` as the IDE does, wrote the layout (side bar 480 px), layout mode `classic`, `codexr.tour.done`, the onboarding flag and a two-tab session into localStorage, and sealed three API keys with `safeStorage` (backend `gnome_libsecret`); `settings.json` (dark theme, font size 18), `workspace-trust.json` (the folder trusted), `recent-folders.json` and `keybindings.json` were written in the IDE's format beside them.
- First Tauri start on that profile: the window opened in the classic layout with the 480 px side bar, dark, both tabs restored with the right one active, no tour, no trust prompt or Restricted Mode badge. The WebKit store held the five keys and `codexr.migratedFromElectron = 5`; the vaults held `cxr1` entries that decrypt, with the key the Tauri build put in the keyring, to the three original API keys; the backups were byte-identical to the originals; `Local Storage/`, `Local State`, `Preferences` and every other Electron file were unchanged (`diff -r` against a copy).
- Second start: no migration line in the log, marker and vaults byte-identical; without `--folder` it reopened the folder at the head of the carried-over recent list.
- The same profile with a keyring that lacks Electron's entry: the three keys left the live files, the message listed "IDE agents: anthropic, openai" and "Coding agents: gemini" with the reason, once. With no Secret Service at all: the "not carried over yet" message, files untouched, step pending.
- The LevelDB reader on a real Chromium store with a compacted table: a profile where Electron wrote 8 MB (forcing an `.ldb`), then deleted and overwrote keys in a second run, read correctly (`cargo test -- --ignored real_profile` with `CODEXR_ELECTRON_PROFILE`).

**Tests.** Rust (`migration.rs`, 9 more, 90 in all): the committed Electron-written store `test/fixtures/electron-profile/` (two runs: overwrite, delete, add, another origin's key, UTF-16 and Latin-1 strings, an empty key), the Electron files left byte-identical, a store with a table (built with `rusty-leveldb`), no store, the string formats, the script's JSON, the marker (pending until the page loaded, once, nothing in a benchmark run), `Local State` parsing. TypeScript (`test/profileMigration.test.ts`, 9): blobs written by Electron on Linux opened with the Secret Service password, `v10`/macOS/Windows formats sealed per Chromium's code and opened, wrong keys refused, every `new KeyVault(...)` file of `src/` in the list, the app name pinned, and the migration over a scratch profile (sealed again with backup and 0600, Tauri entries kept, once; unreadable dropped with the message once; no keyring untouched and retried; nothing asked when there is nothing to move). Gates: typecheck, lint (0 warnings), 1,258 unit tests, `cargo clippy --release -D warnings` for the host, `x86_64-pc-windows-msvc` and `aarch64-apple-darwin` (`CC_aarch64_apple_darwin=clang`), `cargo test --release`, `npm run tauri:build`; the Electron smoke run passes unchanged. The VS Code plugin is untouched.

**What CI on Windows and macOS still has to prove** (the code compiles for both with clippy here and has not run):

- Windows: `CryptUnprotectData` on a real `Local State` written by the Electron IDE, and the GCM blobs it seals; that WebView2 runs the initialization script on `http://codexr.localhost` before the page's scripts and persists the keys in its `EBWebView` profile; the profile folder under `%APPDATA%\code-xr-ide` on both builds.
- macOS: the Keychain item's service and account names. `code-xr-ide Safe Storage` / `code-xr-ide Key` is Electron's convention as documented for other Electron apps, not read off a Mac here; the code also tries the account `code-xr-ide`, and if both are wrong the person gets the "enter again" message, never a wrong key. Whether the Keychain prompt names Code-XR clearly, and what "Always Allow" versus "Allow" means for the one read. WKWebView's persistence of the `codexr://` origin.
- Linux desktops: KWallet (no KWallet here: the D-Bus path is compiled, never answered) and a locked GNOME keyring (the unlock prompt comes from the keyring daemon).
- A CI job that produces an Electron profile with the real `dist` build on each OS, runs the Tauri build on it and checks the marker and the WebKit/WebView2 store: the same as above, scripted. R11 (smoke on Tauri) is the natural home.

**Deviations from the issue.**

1. Files are used in place, not copied: both builds already shared the folder, and copying would have forked it.
2. localStorage is migrated by the core and an initialization script, not moved behind the host (reasons above).
3. Unreadable secrets are dropped from the live vault rather than left in it, so the Tauri build does not report a stored key it cannot use; the backup keeps them for the Electron build.
4. "Asked once" is a native message box after the first window, naming what to enter again, not a prompt that collects the keys: each key has its own place in the UI (the Agents view, the agent sign-in, the extension that asked).

**Open problems.**

- Going back to the Electron build after the migration: the vault files now hold `cxr1` entries it cannot read (it asks again); the `.electron-backup` files hold its own. Not automated: R13 removes the Electron build.
- Installing `gnome-keyring` in this container (for the run above) means `dbus-run-session` sessions here can now activate a Secret Service; earlier sections that say "this container has no Secret Service" describe the image as it was.
- The Electron smoke run's Search probe (15 s to find `renderWorkbench`) failed once here while `src-tauri/target` also held the Windows and macOS clippy builds (1.1 GB, 7,200 more files): the TypeScript search walks `src-tauri/target` because only the root `.gitignore` is read, and `apps/ide` has none. It passed with those folders removed. Unrelated to this story, but a trap for anyone running the cross-target clippy before the smoke run.
- The release binary is 10.76 MB on Linux x64 (10.50 MB before): `rusty-leveldb` with Snappy, and the D-Bus calls.

## 14. Tests and CI on Tauri (R11 #489)

State on 5 Dec 2026: the smoke run, the Code-XR extension check (vsix-in-ide) and the compatibility probe run on the Tauri build, without Electron and without WebDriver, and a workflow runs them with `cargo clippy`, `cargo test` and the unit tests on Linux, Windows and macOS. The Electron smoke and its CI jobs are unchanged (R13 removes them).

```
scripts/smoke.mjs --tauri                      codexr-ide --codexr-smoke --folder=apps/ide
  CODEXR_USER_DATA = scratch profile             sidecar: the same services as Electron's smoke run (isSmoke)
                                                 smokeRun.ts: runSmoke(win) -- the probes of src/main/smoke.ts
                                                   executeJavaScript(probe) --host.webview.eval--> core: webview.eval(wrapper)
                                                   page: wrapper runs the probe, awaits it, calls __codexrEvalReply
                                                   bridge --codexr_ipc "codexr:tauri:eval-result"--> sidecar resolves it
                                                 probeProgramInput (typing into programs, through the core's ptys)
                                                 host.smoke.native -> menu, message box parse, migration marker
  reads CODEXR_SMOKE_RESULT <---- stdout ------- host.stdout.line (written and flushed before the exit)
```

**The design: the probes stay where they were, and `executeJavaScript` works on Tauri.** The issue asks for probes "run from inside the renderer", because macOS has no `tauri-driver`. Electron's smoke run already ran them inside the page (strings sent with `webContents.executeJavaScript`); what Tauri lacked was that call, since a Tauri webview's `eval` answers nothing. So `TauriWebContents.executeJavaScript` now has the core evaluate a wrapper (`src/shared/webviewEval.ts`, the scene view's mechanism of R5 made general) that runs the expression, awaits it, and hands the outcome to `__codexrEvalReply`, which the main window's bridge defines (non-writable, not enumerable) and sends back through `codexr_ipc` on `codexr:tauri:eval-result`. The sidecar takes that channel before its handlers, accepts only an id it is waiting for from the window it asked (random UUIDs, never a page's), and refuses it from a webview it does not know. The core runs a script only in an app page (`smoke::may_evaluate`: never a scene view, never a page that is not the app's). This also closes the R5/R9 line "running a script in a webview is still degraded": any main-process caller of `executeJavaScript` on an app window now works on both shells.

Rejected: moving the 500 lines of probes into the renderer bundle as a driver like `benchDriver.ts` (a large port for no gain: the probes would ship in every build, and the Electron smoke would have to change with them); WebDriver (`tauri-driver` has no macOS support; Playwright has no Tauri support).

**What changed to make the probes pass on Tauri.**

- The sidecar runs a smoke run as a smoke run (`isSmoke`, so settings, keybindings, trust and agents in memory, no downloads, English, the folder given), instead of logging "not yet on Tauri (R11)" and starting a normal session. It does not write its display language to the core's cache either.
- The core: no single-instance lock in a smoke run (as Electron), no recent folders recorded and terminal profiles in memory (`Native::new(.., smoke)`, Electron's `memoryStore`), no profile migration (it was already off).
- The main window of a smoke run is incognito (`incognito(true)`: WebKitGTK's ephemeral session, WebView2 InPrivate, a non-persistent WKWebView store). Without it, one run in eight here restored the previous run's tab session (the terminal probe leaves `src/main/index.ts` open), so the page started with a file open instead of the welcome view. WebKit writes localStorage to disk at once where Chromium's lazy commit is cut by `app.exit`, which is why Electron, on the person's real profile, does not see it. It also keeps the smoke run out of the person's webview profile.
- The renderer probe waits for its own `eval` check's CSP report (up to 3 s) instead of a fixed 200 ms: WebKit delivered it later once in about six runs, and it was then counted as the app's violation. The Electron smoke passes with the change (three runs here).
- `executeJavaScript` takes an expression: the wrapper is `Promise.resolve((code))`, so statements are a syntax error that never answers (Electron accepted statements). The one statement in the probes, the navigation attempt, is now `(location.href = '…', true)`, identical on Electron.
- Typing into a program the sidecar started (`probeProgramInput`, #297) needed `TerminalHost.input`, `resize` and `kill` on the sidecar's side: they were "answered by the core" stubs, since the renderer goes to the core directly; they now send `host.terminal.input|resize|kill` for the window's terminal.
- The result line goes out through `host.stdout.line`: the core writes and flushes it before it answers, so the line cannot be lost to the exit (the stderr copy of `CODEXR_` lines races `app.exit`; it stays as the fallback).
- `apps/ide/.gitignore` repeats the ignores of the repository's `.gitignore` files (`out/`, `src-tauri/target/`, `node_modules/`, ...): the smoke runs open `apps/ide`, and the IDE reads only the opened folder's root `.gitignore`, so the Search probe walked a multi-gigabyte `src-tauri/target` (the trap of section 13). Both shells' smoke runs passed here with a 5.3 GB `target`.

**Native probe (R9, R10).** After the page probes, the sidecar asks `host.smoke.native` (refused outside a smoke run) and fails the run unless: the application menu has File, Edit, View and Help (R9, muda's menu as built; macOS adds its app menu first); a four-button message box (`Alpha, Beta, Gamma, Cancel`, `defaultId` 0) built by the sidecar's `messageBoxRequest` is read by the core's `MessageBox::from_params` with the buttons in order and `cancelId` 3, and the OS dialog is available (`message_box::native_ready`: GTK initialized, `TaskDialogIndirect` found in comctl32 v6 on Windows, AppKit on macOS), all without drawing a dialog, which would block the run; and the migration marker is empty, no marker file was written and no localStorage script is pending (R10: a smoke run reads and writes nothing). From outside, `smoke.mjs --tauri` gives the run a scratch `CODEXR_USER_DATA` and fails if `tauri-migration.json`, `recent-folders.json`, `terminal-settings.json`, `settings.json`, `workspace-trust.json` or `keybindings.json` appear in it.

**vsix-in-ide and compat on the Tauri build.**

- `node scripts/vsixE2e.mjs --tauri <vsix>` starts the Tauri build with `--codexr-smoke --codexr-smoke-vsix=<file> --folder=<scratch>`. The sidecar gives the dialogs the answers the Playwright script gives on Electron (the package for the file dialog, yes to installing, no to anything about Python; `answerVsixDialogs`), runs `VSIX_PROBE` in the page (wait for the folder, trust it, `installVsix()`, open the Code-XR container, read its tree and the extensions log) and prints `CODEXR_VSIX_RESULT`; the checks are vsixE2e.mjs's (`evaluateVsix`: SERVERS and ANALYSIS sections, activated, no missing API, no activation failure). The Electron path of the script is unchanged.
- `npm run compat:tauri -- <vsix>` (`extensionCompat.mjs --built`) runs the built extension host `out/extensionHost/index.cjs`, the bundle the sidecar forks, on plain Node (`CODEXR_NODE`, else the script's), which is how the Tauri build runs it; the Electron build runs the same bundle with `ELECTRON_RUN_AS_NODE`. `ProbeOptions.execPath` is new.

**CI: `.github/workflows/ide-tauri.yml`, job `tauri (<os>)` on windows-latest, ubuntu-latest and macos-latest**, on pull requests to `master`, `v*` and `ide` and on pushes to `ide` and `claude/**`, when `apps/ide/**`, the shared core, the root package files or the workflow change. Steps: `npm ci`, Tauri's system libraries and the user-namespace sysctl (Linux), Rust stable with clippy, `npm run tauri:build`, `cargo clippy --release --locked --all-targets -- -D warnings`, `cargo test --release --locked`, `npm run test:unit`, the Tauri smoke (Linux: `xvfb-run -a -s "-screen 0 1920x1080x24" dbus-run-session --` with `WEBKIT_DISABLE_DMABUF_RENDERER=1`), `npm run package:vsix` (the plugin is packaged, not changed), vsix-in-ide on Tauri, and the compatibility probe on the built host. `CODEXR_NODE` is the runner's Node until R12 bundles one. `ide-bench.yml` (job `compare`) already measures both shells. Electron's `ide-smoke` and `vsix-in-ide` jobs in `ci.yml` stay as they are.

**Verified by running here** (Linux x64 container, Xvfb 1600x1000, `dbus-run-session`, WebKitGTK 2.52, release build, scratch `HOME`/`XDG_*`):

- `node scripts/smoke.mjs --tauri`: every probe of the Electron smoke passes on Tauri (CSP blocks `eval`, `window.open` and navigation blocked, `require`/`process` unreachable, the frozen API answers, explorer, traversal refused, trust gating Git, tasks, debug and remote operations, Monaco, file icons, palette, quick open, Search, status bar, layout, tabs, Settings, theme, Keyboard Shortcuts, Output, Problems, the terminal with find and a file link), typing reaches both programs, and the native probe shows the menu `File, Edit, View, Go, Window, Help`, the message box read with `cancelId` 3 and GTK ready, and an untouched migration. About 9 s from launch to verdict (Electron's: about 13 s); 8 runs in a row green after the two fixes above (before them, 2 of 6 failed).
- `npm run smoke` (Electron) still passes on the same build output.
- `node scripts/vsixE2e.mjs --tauri apps/vscode-extension/artifacts/code-xr-1.2.1.vsix` (packaged here with `npm run package:vsix`): installed `amontesl.code-xr 1.2.1`, activated, the tree shows SERVERS, ANALYSIS and the other sections.
- `extensionCompat.mjs --built` and the source-run probe on the same vsix: activated.
- Gates: typecheck, lint (0 warnings), 1,265 unit tests passing and 1 skipped (`test/tauriSmoke.test.ts`, 8 new: the wrapper in a VM context, `executeJavaScript` through a fake core with forged and malformed answers refused, the bridge and core pins, the native probe's verdicts, the vsix flag, dialogs and verdict, the program-input rule; `test/tauriNative.test.ts` covers the sidecar's terminal input), `cargo clippy --release --all-targets -D warnings` on the host and `cargo clippy --release` for `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`, `cargo test --release` (93 passed, 3 new in `smoke.rs`), `npm run tauri:build`. The VS Code plugin is untouched.

**Not verified here** (the workflow is the proof, after the push):

- Windows and macOS: the whole job. In particular `webview.eval` on WebView2 and WKWebView carrying a promise-returning wrapper, the bridge's reply from `http://codexr.localhost`, `TaskDialogIndirect` found from a real (manifest-carrying) binary, muda's menu read back with `items()` on both, the search and terminal probes against ConPTY and Git Bash, and the Code-XR extension's install on the Tauri build there.
- The page errors seen in every run, on Tauri only: Monaco's clipboard write on synthetic key presses ("The request is not allowed by the user agent", followed by an unhandled `Canceled`), 13 and 16 lines per run. They fail nothing (no probe reads the clipboard) and match the one seen in section 11; WebKit refuses `navigator.clipboard.write` without a user gesture, which synthetic events are not.

**Deviations from the issue.**

1. "Probes run from inside the renderer" is met by making `executeJavaScript` work on Tauri rather than by a renderer-side driver: the probes run inside the real page on both shells, and only the transport differs (rejected alternatives above).
2. vsix-in-ide on Tauri is a smoke-run variant (`--codexr-smoke-vsix`), not a normal session as on Electron: smoke mode is what keeps the run from installing the IDE's Python environment and from writing a profile. What the extension itself does on activation (it starts setting up its own environment in its scratch storage) is the same on both.
3. The message box is checked without being shown: drawing one would block the run on every OS, and pressing its buttons needs a GUI driver. The pieces a real dialog uses (the request, its parse, the native entry point) are each checked; the button order on screen remains R9's manual check.
4. compat on the Tauri build is the built host on plain Node, not a run inside the Tauri app: the extension host is a Node child of the sidecar, so that is exactly what the Tauri build runs.

**Open problems.**

- A statement passed to `executeJavaScript` on Tauri never answers (until the 5-minute limit): a syntax error in the wrapper cannot be reported back. Callers pass expressions (all do today).
- The Tauri smoke job builds Rust without a target cache (only the registry is cached), so each OS pays a full release build plus clippy and the test build; caching `target` would trade minutes for gigabytes of cache per OS.

### First smoke runs on Windows and macOS (5 Dec 2026, commit e0ef7b86)

The first workflow run that reached the Tauri smoke on every OS failed in four places. Each cause and fix:

- **Windows, `cargo test`: a listing reported as a change.** NTFS writes a folder's last-write time lazily, often when the folder is next opened, and `ReadDirectoryChangesW` reports it as a modification of the folder in its parent: listing `src` reported `["", "src"]`, and the explorer relists on every change. `watcher.rs` now drops `Modify(Any | Metadata)` events whose paths are all folders (`is_folder_metadata`): the explorer shows no folder times, and what changes inside a folder arrives as its own path. Electron's `fs.watch` reports these too (libuv); the Tauri build is now stricter.
- **Windows, typing into a program the sidecar started: nothing printed but `ESC [ 6 n`.** portable-pty opens every ConPTY with `PSEUDOCONSOLE_INHERIT_CURSOR`, so the pseudo console first asks where the cursor is and lets nothing through until it is answered. xterm.js answers in a shown terminal; nobody answers for an agent's login program or a task, which hung. node-pty never asked for the flag. `terminal.rs` answers the opening question itself (top left) and keeps it from the renderer (`opening`), so it is answered exactly once. Mode requests that newer pseudo consoles send before it are passed on.
- **Theme picker (Windows `previewed:false`, Linux installed `stored:false`).** Every `host.*` request ran on a thread of its own, so the picker's Dark-then-Light previews reached `set_theme` in either order. `host.theme.set` and `host.menu.set` now run one after another on one thread (`runs_in_sequence`): two Keyboard Shortcuts menu rebuilds (keys suspended while recording, restored on Enter) raced the same way, and the suspended menu could land last. The probe also waited for the stored setting by a single read that could be answered before the picker's write; it now polls until the setting, the page and Monaco all say Light.
- **macOS, Keyboard Shortcuts `recorded:false, works:false`.** Opening the view reads keybindings.json, and a key recorded at once is saved before that read is answered; the renderer applied the late, older read last, which put the old rules back in the view and in the registry (the new key stopped working until the view was opened again). Seen here in a trace with a delayed read; the failure itself reproduced under CPU load with the old build (2 of 7 runs) and not with the new sidecar and probe (0 of 19, 8 of them on the old core). `loadKeybindings` now drops a read answered after any later report was applied. Inferred, not proven, for the macOS run: the probe now reports what it saw (focus, the recorded value, the saved rules, how long it waited, notifications) if it fails again.
- **Windows installed build, "eval is not blocked by the CSP".** The CSP header is served from `http://codexr.localhost` like on the other OSes. The probe called `eval` in the first synchronous part of the injected script whenever the welcome view was already up; WebView2 runs `ExecuteScript` the way DevTools' `Runtime.evaluate` does, whose `allowUnsafeEvalBlockedByCSP` is on for that script and the microtasks it settles. The check now runs from a timer task, as page code, and if eval is still not blocked the failure names the `Content-Security-Policy` header the page was served with. Inferred from WebView2's design; the next Windows run confirms it.

What the next CI run must show: `cargo test` green on Windows; the Tauri smoke green on all three OS, with `native` program input `answered:true` on Windows; the installed NSIS smoke with `evalBlocked:true` (if not, the message carries the served CSP).

### Second round on Windows and macOS (5 Dec 2026, commit 58adf3a0)

- **Windows (dev and installed NSIS), theme picker `previewed:false, darkShown:false`.** The Dark preview never changed `prefers-color-scheme` on WebView2, although the sidecar sends `dark` (`previewColorTheme` -> `nativeTheme.themeSource`), tao posts a ThemeChanged for the main window (it has no per-window theme, so the app-wide one applies) whose handler in tauri-runtime-wry sets the profile's PreferredColorScheme, and 58adf3a0's own call sets it again on every webview, with no error printed. A per-window `Window::set_theme` would end in the same profile setter, so it was not the gap. What only the smoke runs have is the InPrivate profile of their window (`incognito`, section 14); Edge's InPrivate windows are reported to ignore the browser theme, and the page stayed on the OS's Light. **Inferred, not seen**: on Windows a smoke run's pages now keep their storage in a new folder of the run's own (`smoke::webview_data_dir`: inside the harness's scratch `CODEXR_USER_DATA`, else the temp directory) instead of InPrivate, which keeps the empty start; Linux and macOS stay incognito. A normal session never used InPrivate, so the product's dark mode on Windows is inferred to work already (tao's handler plus the core's call). To make the next run self-explaining, `theme.rs` records every `host.theme.set` with what each webview's profile reads back (`inPrivate`, the setter's result, `reads`), prints any error of the COM chain or of `with_webview`, `host.smoke.native` returns it as `theme`, and a failed theme check appends it to its message (`; the core: {...}`).
- **macOS dev, "the terminal (bash) did not print the output of echo", and macOS installed, "a file link in the terminal did not open".** One cause, confirmed here: the screens show an empty prompt followed by a prompt holding the unexecuted command, that is, the Enter reached bash before the line. Every `window.codexr` call is one `codexr_ipc` invocation, and Tauri runs async commands on its runtime's worker threads beside each other, so two `terminal.input` calls in a row could reach the pty swapped (the sidecar's `host.terminal.input` ran on a thread per request too). With the probe typing one input per key, Linux showed `echoc odexr-smoke` in 1 of 3 runs before the fix and 0 of 11 after. The bridge now sends a terminal's inputs one call at a time (`src/bridge/orderedInput.ts`: what is typed while a call is out waits and goes, joined up to the core's 1,000,000-unit limit, in the next call), `host.terminal.input|resize` run in order on the sidecar reader thread (`runs_in_order`), and the probe keeps typing one input per key. The macOS banner ("The default interactive shell is now zsh") is inferred not to be involved: the installed run's first echo, typed the same way right after it, worked.
- **Root `npm test`: the plugin's uiPolicy test found emoji in the IDE's tests and parity fixtures.** They are written as `\u` escapes now; the parity serializer escapes everything outside printable ASCII, and the regenerated fixtures parse to the same values. That test walks `apps/ide` without reading `.gitignore` (it skips only `node_modules`, `.git`, `artifacts`, `dist`, `out`, `vendor`), so a local `src-tauri/target` with a bundle still fails it: the extension's file icons `default.svg` and `ttcn3.svg`, copied into `target/{stage,release}/resources` and the deb and AppImage trees, hold emoji and NUL bytes. CI runs the root tests without a Rust build, so only local runs see it; the scan is the plugin test's to change.

What the next CI run must show: the Tauri smoke green on all three OS. On Windows (dev and NSIS) `theme.previewed:true`, and `native.theme.applied` entries with `inPrivate:false` and `reads:"dark"` for the Dark preview; if the theme check still fails, its message ends with that report (a `reads:"dark"` with the page still Light rules out the core). On macOS (dev and installed) `echoed:true` and `link.opened:true`.

## 15. Installers (R12 #490)

State on 5 Dec 2026: `npm run tauri:bundle --workspace=code-xr-ide` builds the Tauri installers for the OS it runs on into `apps/ide/release-tauri/`: AppImage and `.deb` on Linux, an NSIS `.exe` on Windows (WebView2 through Microsoft's bootstrapper, downloaded by the installer only when the machine has no WebView2), a `.dmg` on macOS. Unsigned as the Electron ones (ad hoc signature on macOS). Each carries the Rust core, the IDE's build, the Code-XR resources and a pinned Node runtime, so an installed IDE needs neither Electron nor a system Node. The Electron installers (`npm run dist`) are unchanged and stay until R13.

```
scripts/tauriBundle.mjs
  tauri.mjs build (cargo: false)        web build, sidecar, bridges into out/
  stage -> src-tauri/target/stage/      app/out (no main/preload/scenePreload, no .map), app/package.json,
                                        app/THIRD_PARTY_NOTICES.md, app/node_modules/{typescript-language-server,typescript},
                                        node/{node,LICENSE}  <- bundledNode.mjs (nodejs.org, SHA-256 pinned, cached)
                                        dist/code_analysis, templates, examples, resources (filtered),
                                        test/vendor/scene-libraries, LICENSE, THIRD_PARTY_NOTICES-extension.md
  tauri icon build-resources/icon.png   installer icons (git-ignored, as the build-time ones)
  tauri build --config target/bundle.conf.json --bundles <this OS>   (overlay: bundle.active, resources, icon)
  -> release-tauri/  Code-XR-IDE-<v>-x64-tauri.AppImage, code-xr-ide_<v>_amd64-tauri.deb,
                     Code-XR-IDE-Setup-<v>-x64-tauri.exe, Code-XR-IDE-<v>-arm64-tauri.dmg

installed                               Rust core (src-tauri/src/install.rs)
  /usr/bin/code-xr-ide                    exe not in Cargo's output (no .cargo-lock beside it)
  /usr/lib/Code-XR IDE/  (resource dir)   -> Tauri's resource_dir; holds app/out/bridge/index.js
     app/out/...                          out = <res>/app/out, node = <res>/node/node[.exe]
     node/node                            sidecar started with CODEXR_RESOURCES=<res>
     dist/ templates/ resources/ ...      sidecar: app.isPackaged, installRoot() = CODEXR_RESOURCES
```

**Layout.** The resource folder of an installed Tauri IDE is laid out like Electron's `resources/`, so nothing in the Node half looks anywhere new: `app.getAppPath()` (out/sidecar/../..) is `app/`, which holds `out/`, `package.json` (the version) and the language server's packages (`lspHost.ts` resolves them from `app/package.json`), and `installRoot()` is the resource folder, which holds the extension's resources exactly where electron-builder's `extraResources` put them. The folder is `/usr/lib/Code-XR IDE` (.deb), `$APPDIR/usr/lib/Code-XR IDE` (AppImage), the install folder (NSIS, `%LOCALAPPDATA%\Code-XR IDE` by default, per user like electron-builder's `perMachine: false`) and `Code-XR IDE.app/Contents/Resources` (.dmg). Spaces in these paths are today's situation on Electron too (`/opt/Code-XR IDE`, `/Applications/Code-XR IDE.app`).

**Finding it (install.rs).** The core takes the packaged layout when its executable is not in Cargo's output folder (`target/<profile>` holds a `.cargo-lock`; the bundler also copies the resources next to that binary, and that stale copy must never win over a fresh `apps/ide/out`) and Tauri's `resource_dir` holds `app/out/bridge/index.js`. Then `out` is `<res>/app/out`, the Node is `<res>/node/node` (`node.exe` on Windows) and the sidecar gets `CODEXR_RESOURCES=<res>`; the window icon comes from `<res>/resources/icon.png`. Otherwise it is the source tree, as before. `CODEXR_IDE_OUT` and `CODEXR_NODE` still win over both (development, CI's source-tree jobs). In the sidecar, `app.isPackaged` is `Boolean(CODEXR_RESOURCES)` and `installRoot()` reads it (`src/main/installRoot.ts`, shared by Electron's `process.resourcesPath`); the core mode is `production` as on a packaged Electron.

**Parity with electron-builder** (`test/tauriBundle.test.ts` holds them together until R13 removes the Electron config):

| electron-builder | Tauri installers |
|---|---|
| `extraResources`: `dist/code_analysis`, `templates`, `examples`, `resources` (icon.png, icon.svg, avatars, languages_icons/color), `test/vendor/scene-libraries`, `LICENSE`, `THIRD_PARTY_NOTICES-extension.md` | the same seven entries, same targets, same filter (`EXTENSION_RESOURCES`, compared entry for entry with the config) |
| `files`: `out/**` minus `out/sidecar`, `out/bridge`; `package.json`; `THIRD_PARTY_NOTICES.md`; no `.map` | `out/` minus Electron's own entry points (`main`, `preload`, `scenePreload`); the same two files; no `.map`. A test fails if `out/` gains a folder neither list names |
| asar-unpacked `typescript-language-server`, `typescript` | in `app/node_modules` with their production dependencies (none today) |
| asar-unpacked `node-pty` | **left out**: on Tauri the core owns every pty (#485) and the sidecar never loads node-pty (`nativeTerminal.ts`); the installed smoke's terminal and program-input probes pass without it |
| Electron's runtime (its Node: `ELECTRON_RUN_AS_NODE`) | Node 24.23.0 from nodejs.org, `node` and `LICENSE` only |
| `appId` org.codexr.ide, `productName` Code-XR IDE, `executableName` / deb `packageName` code-xr-ide | `identifier`, `productName`, `mainBinaryName` the same (the .deb package is `code-xr-ide`); `version` read from `apps/ide/package.json` |
| `linux.category` Development, `mac.category` developer-tools | `bundle.category` DeveloperTool (Development in the .desktop file), deb section `devel` |
| `nsis.perMachine: false`, `mac.identity: '-'` | `installMode: currentUser`, `signingIdentity: '-'` |
| file associations, protocol handlers | none in either |
| `allowToChangeInstallationDirectory` | Tauri's NSIS always has a folder page in its interactive mode |

**The bundled Node (scripts/bundledNode.mjs).** Version pinned (24.23.0, the Node 24 line Electron 45 embeds and `.nvmrc` names). The release's `SHASUMS256.txt` must hash to a SHA-256 pinned in the script, and the archive must hash to its line there; a forged list is refused and not kept (tested). Cached under `CODEXR_NODE_CACHE` or `~/.cache/codexr-ide/node` (CI caches it per OS and arch). Only `bin/node` (`node.exe`) and `LICENSE` are kept: no npm, npx, corepack, headers or docs; the IDE already finds npm on PATH for agent installs (Electron never shipped one). On Linux the binary is stripped of its symbol tables (127 to 109 MB; `.dynsym`, which native addons link against, stays); the macOS and Windows binaries are signed by the Node project and copied byte for byte. It is a resource, not a Tauri `externalBin`: the .deb puts `externalBin` sidecars in `/usr/bin`, where a `node` would collide with the distribution's.

**Windows: no console window.** A release build of the core is now a GUI program (`windows_subsystem = "windows"`, as Electron's executable is): started from the Start menu it opens no console. The sidecar is started with `CREATE_NO_WINDOW`, and its children already hide theirs (`windowsHide`). Standard handles still reach a parent that passes pipes, which is how the smoke run and the benchmark read their result lines; CI on Windows is what proves it (below).

**Measured here** (Linux x64 container, `benchSizes.mjs --label=tauri`, MiB as the Electron baseline of section 6):

| | Electron 45 | Tauri | Change |
|---|---|---|---|
| AppImage | 133.6 MB | 127.7 MB | -4 % |
| .deb | 107.3 MB | 58.2 MB | -46 % |
| Installed (Linux) | 324 MB (runtime ~265, IDE ~52, Code-XR resources 8) | 168 MB (Node 103.9, core + IDE 56.4, Code-XR resources 7.8) | -48 % |

Reading: the .deb and the installed size halve; the AppImage barely moves. An AppImage must run where WebKitGTK is not installed, so the bundler puts WebKitGTK (91 MB), JavaScriptCore (32 MB), ICU (36 MB), GTK and the rest, 243 MB uncompressed, beside the app, already zstd-compressed; that is about what Electron's own Chromium weighs. The .deb instead depends on the distribution's `libwebkit2gtk-4.1-0` and `libgtk-3-0`. Of the 168 MB installed, the Node runtime is 104 MB, so it is now the biggest single piece; the IDE's own `app/` is 47 MB (TypeScript alone 23 MB, the renderer 18 MB), the core 10 MB.

**Verified by running here** (Linux x64 container, Xvfb, `dbus-run-session`, WebKitGTK 2.52; scratch `HOME`/`XDG_*`, `PATH=/usr/bin:/bin` with no Node on it, `CODEXR_NODE` unset):

- `npm run tauri:bundle`: AppImage and .deb built (Tauri CLI 2.13.0, now a devDependency of the IDE).
- The .deb extracted into a scratch prefix (`dpkg-deb -x`), `node scripts/smoke.mjs --tauri --installed <prefix>/usr/bin/code-xr-ide`: every probe passes; the core logs `Installed IDE in <prefix>/usr/lib/Code-XR IDE` and starts the sidecar on `<prefix>/usr/lib/Code-XR IDE/node/node`; the new runtime probe (`probeRuntime` in `smokeRun.ts`) reports Node v24.23.0 from the resource folder, `installRoot()` equal to it, the Python backend, templates, examples, icon and scene libraries present, and the TypeScript server resolvable from `app/`. The folder is a scratch copy of the files the probes open, not the repository.
- The AppImage itself, the same way (`APPIMAGE_EXTRACT_AND_RUN=1`, no FUSE in the container): passes, resource folder `$APPDIR/usr/lib/Code-XR IDE`.
- `node scripts/vsixE2e.mjs --tauri --installed <vsix> <prefix>/usr/bin/code-xr-ide`: the Code-XR extension installs from its .vsix and activates in the installed IDE, its extension host on the bundled Node.
- Gates: typecheck, lint (0 warnings), 1,280 unit tests (1,279 passing, 1 skipped; `test/tauriBundle.test.ts` is new, 14 tests), `cargo clippy --release --all-targets -D warnings` on the host, `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`, `cargo test --release` (96 passing, 4 new in `install.rs`; `parity::case_canonicalization_matches_v8_for_every_bmp_unit` fails here on four code points, and fails the same on the commit before this story, so it is not R12's), `npm run tauri:build`, the source-tree Tauri smoke and the Electron smoke.

**What CI must prove on Windows and macOS** (`.github/actions/ide-tauri-installers`, used by `ide-release.yml` job `tauri-installers` and by `ide-tauri.yml` job `installers` on pushes): the bundler builds the NSIS installer (with NSIS and the WebView2 bootstrapper it downloads) and the .dmg; the NSIS installer installs silently per user (`/S /D=`) and the .app copies out of the .dmg; `smoke.mjs --tauri --installed` passes against the installed `code-xr-ide.exe` and `Code-XR IDE.app/Contents/MacOS/code-xr-ide` without `CODEXR_NODE` (Tauri's resource folder is the install folder on Windows and `Contents/Resources` on macOS; Node's own signature on macOS survives the ad hoc signing of the bundle); the GUI-subsystem core still hands its result line to the smoke run's pipe on Windows and opens no console for the sidecar; vsix-in-ide in the installed IDE; and the download and installed sizes of both (`release-tauri-sizes-<os>.json` in the artifacts), to fill the Windows and macOS rows of R14's table.

**Deviations from the issue.**

1. `node-pty` is not shipped (above): the Tauri build never loads it, and it was 27 MB of prebuilds for every OS.
2. Node is a resource, not `externalBin` (the .deb `/usr/bin/node` collision above).
3. The Tauri installers carry `-tauri` in their names so both shells can sit in one draft release until R13 renames them.
4. The CI job that builds the installers on pushes is separate from the `tauri` job and does not run on pull requests: it costs a full release build per OS plus bundling.

**Open problems.**

- The AppImage is as big as Electron's (above). xz instead of zstd would take roughly another 15-20 % off at the cost of start-up time; linuxdeploy also writes `librsvg` three times instead of symlinking it (13 MB uncompressed). Not changed here.
- Gatekeeper on a downloaded .dmg (quarantine): the README's right-click > Open applies to the .app; whether the nested Node binary, signed by the Node project, needs anything more after the app is opened once is to be checked by hand on a Mac.
- A WebView2-less Windows machine (the bootstrapper's download path) is not covered by CI: the runners have WebView2.
- `tauri build` leaves `target/release/code-xr-ide` (the renamed binary) and the staged resources beside it; `npm run tauri:build` rebuilds `target/release/codexr-ide`, which the source-tree scripts use.

## 16. Electron removed (R13 #491)

State on 5 Dec 2026: the IDE runs on Tauri 2 and its Node sidecar only. `apps/ide` has no `electron` or `electron-builder` dependency, no Electron entry point, no preload, no Playwright `_electron` driver and no Electron CI job; the root lockfile has no Electron package left (`electron-to-chromium`, a browserslist data package with no Electron code, stays as a dependency of the build tools). The VS Code extension is untouched.

**Removed.**

| What | Where it was |
|---|---|
| The Electron main process: entry, window, `codexr://` app protocol and asset paths, process-wide hardening, `ELECTRON_RUN_AS_NODE` runtime, the extensions' webview protocol server, the scene's screen-share picker | `src/main/index.ts`, `window.ts`, `appProtocol.ts`, `assetPath.ts`, `hardening.ts`, `nodeRuntime.ts`, `extensions/webviewServer.ts`, `analysis/sceneScreenShare.ts` (and their tests) |
| Both preloads | `src/preload/index.ts`, `src/scenePreload/index.ts`; the API builder moved to `src/bridge/codexrApi.ts` |
| Packaging and start-up | `electron-builder.config.cjs`, `scripts/electronBinary.mjs`, `scripts/start.mjs`, `npm run dist`; the Tauri installers lose their `-tauri` suffix and go to `apps/ide/release/` |
| The Electron-only checks | `secureWebPreferences`/`assertSecureWebPreferences` (`security.ts`), the Playwright paths of `vsixE2e.mjs` and `smoke.mjs`, the `DESKTOP_SHELL` switch, the Vite alias that swapped the seam (`desktop.ts` now re-exports `tauriHost.ts`), the `protocol`/`desktopCapturer` stand-ins |
| Electron's environment | `ELECTRON_RUN_AS_NODE` and friends: no child is started with them, and the terminals strip only `NODE_OPTIONS` (TypeScript and `terminal.rs` alike) |
| CI | `ci.yml` jobs `ide-smoke` and `vsix-in-ide` (the Tauri ones in `ide-tauri.yml` replace them), `ide-release.yml`'s Electron installer job (`tauri-installers` is now `installers`, artifacts `code-xr-ide-<os>`, sizes `release-sizes-<os>.json`) |

Renamed where the word now meant the desktop host: `core/electronHost.ts` -> `core/ideHost.ts` (`createIdeHost`), `agents/electronCipher.ts` -> `agents/safeStorageCipher.ts`, `electronAccelerator` -> `menuItemAccelerator`, `electronPermission` -> `sessionPermission`, `electronCancelId` -> `defaultCancelId`, the core's `migration.electronSecretKey` -> `migration.legacySecretKey`. The root scripts keep their names and now drive Tauri: `ide:dev` (build, run, rebuild and restart on change), `ide:build` (bundles + `cargo build --release`), `ide:start`, `ide:smoke` (`ide:smoke:tauri` is gone: it is the smoke run), `ide:test`.

**The gate.** `apps/ide/scripts/legacyShellGate.mjs` lists the tracked files of `apps/ide`, `.github` and the root `package.json` (`git ls-files`) and fails on any case-insensitive mention of Electron in a path or a line, outside its allowlist; it also fails on an allowlist entry that matches no file, so the list cannot rot. It is the first step of `npm test` in `apps/ide` (so of the root `npm test` and `ci.yml`'s gate) and a step of `ide-tauri.yml`; `test/legacyShellGate.test.ts` checks it. The allowlist, each entry with its reason in the script:

| Path | Why it may name Electron |
|---|---|
| `apps/ide/scripts/legacyShellGate.mjs` | the gate itself |
| `apps/ide/src-tauri/src/migration.rs` | R10: reads the earlier builds' profile formats (LevelDB localStorage, the OSCrypt key) |
| `apps/ide/src/sidecar/profileMigration.ts` | R10: re-seals the earlier builds' secrets |
| `apps/ide/test/profileMigration.test.ts`, `apps/ide/test/fixtures/electron-profile/` | R10: their test and a profile as those builds wrote it |
| `apps/ide/scripts/benchCompare.mjs`, `.github/workflows/ide-bench.yml` | R14: the before/after benchmark builds and runs the historical baseline |

Outside its scope on purpose: `docs/` (this plan, the inventory, ADRs, audits), the CHANGELOGs and the git history, which record what was there.

**The pinned baseline.** The benchmark's "before" side is commit `58adf3a035a0a0f4859da67163354b9c69cab48e` (the branch head right before this story, "fix(ide): Dark preview reaches WebView2, parity fixtures stay LF on Windows (#489)"), pinned as `BASELINE_SHA` in `ide-bench.yml`. Job `baseline-sizes` checks it out and builds its installers with its own `npm run dist` and `benchSizes.mjs`; job `compare` checks it out beside the working tree, moves it to `$RUNNER_TEMP/baseline`, runs its own `npm ci` and `npm run ide:build` there, and `benchCompare.mjs --baseline=<checkout> --baseline-ref=<sha>` runs it (`node_modules/electron/path.txt` of that checkout, `<checkout>/apps/ide`) interleaved with the Tauri build of the current commit, the opened folder being the current repository for both. Nothing in the current tree depends on it.

**Verified by running here** (Linux x64 container, Node 24, Xvfb + `dbus-run-session`, `WEBKIT_DISABLE_DMABUF_RENDERER=1`, scratch `HOME` and `CODEXR_USER_DATA`):

- Gates: the legacy-shell gate (716 tracked files, Electron only in the 7 allowlisted places), typecheck, lint (0 warnings), 1,249 unit tests (1,248 passing, 1 skipped; 19 fewer than before with the Electron web-preferences tests gone, 2 new for the gate), `cargo clippy --release --locked --all-targets -D warnings` on the host, `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`, `cargo test --release` (99 passing, 1 ignored), `npm run build`.
- `npm run ide:smoke`'s run (`node scripts/smoke.mjs` on the build): every probe passes, program input answered for the native program and for Node.
- `node scripts/vsixE2e.mjs <vsix>` and `extensionCompat.mjs --built <vsix>`: the Code-XR extension installs, activates and shows its tree.
- `npm run tauri:bundle`: `release/Code-XR-IDE-0.1.0-x64.AppImage` (127.7 MB) and `release/code-xr-ide_0.1.0_amd64.deb` (58.2 MB), names without `-tauri`. The .deb extracted into a scratch prefix, with `CODEXR_NODE` unset and no Node on `PATH`: `smoke.mjs --installed` passes on the bundled Node v24.23.0 and `vsixE2e.mjs --installed` passes; installed size 168.1 MB.
- `benchCompare.mjs --baseline=<archive of 58adf3a0, its own npm ci and ide:build> --rounds=1 --runs=2`: both shells run interleaved and the table is written (numbers from one round in a container, not a result: R14 takes them from CI).

**Not verified here.** Windows and macOS (CI: `ide-tauri.yml`, `ide-release.yml`, `ide-bench.yml`); the CI baseline jobs themselves (the archive-based local run stands in for `actions/checkout` at the SHA).

## 17. Call order and the keyring off the start-up path (#497, #498)

**Call order (#497).** Tauri runs each `codexr_ipc` command as its own task on the async runtime (after a fetch on the IPC scheme, which the web engine may also reorder), so two calls a page made in a row could reach the sidecar in either order. `ipcRenderer.invoke` used to keep send order. Now the bridge stamps every call with its page's id (16 random bytes, new at each page load) and a sequence number taken synchronously when the call is made (`src/bridge/ipcCalls.ts`; the evaluation replies of the smoke run are stamped too). `codexr_ipc` takes a turn in `src-tauri/src/call_order.rs` before it hands the call on: call `n` of a page goes only after call `n - 1` went. Only the hand-over is ordered: for a sidecar call, writing the request to its stdin (`Sidecar::send_request`); for a channel the core answers itself, the moment its handler starts on the blocking pool. Answers come back as each handler finishes, so a slow call holds back no later call's answer, the same semantics as before. Webviews, and the pages of one webview, never wait for each other. A stamped call that never arrives would block the rest, so after 2 s (`GAP_WAIT`) the turn moves past it (logged); a call of a page the webview replaced long ago, or a call without a stamp, goes at once; a destroyed window's waiters are released.

The guards added piecemeal during #489 stay, because each covers something call order does not:

- the keybindings read guard (`src/renderer/main.ts`): handlers may still *finish* out of order (a read started first can answer after a save started second);
- `host::runs_in_sequence` (theme, menu) and `host::runs_in_order` (scene bounds, workspace, terminal input and resize): these order the sidecar's requests *to the core*, each of which otherwise runs on a thread of its own, which call order does not touch;
- `orderedInput` (`src/bridge/orderedInput.ts`): the core's terminal handler now *starts* in send order, but two inputs still run on two blocking threads and could reach the pty swapped; the queue also joins what was typed while a call was out, so a fast typist costs no more calls.

**The keyring off the start-up path (#498).** The sidecar used to wait for `host.secrets.masterKey` (and then for the R10 secrets migration, which may ask the OS store for the earlier builds' key) before it started the services, so a Secret Service that did not answer (D-Bus gives up after 25 s) kept the window's folder unset: `workspace:current` answered null and Search, Quick Open, the tab session and terminal links failed for that session. Now `startSecrets` (`tauriHost.ts`) runs in the background from the start: the key, then the migration's secrets step (not in a smoke or benchmark run, as before). `safeStorage.isReady()`/`whenReady()` say when both are done. `KeyVault` decrypts nothing and makes every write wait until then, then reads its file again on first use, because the migration may have sealed its entries again in the meantime. The migration's semantics are unchanged: without a keyring nothing moves and a later start tries again. Its one-time message is shown whenever the store becomes ready. The Rust core never touched the keyring at start-up (`Migration::start` reads only LevelDB), and each host request already ran on its own thread.

The test hook: in a smoke run, `CODEXR_SMOKE_KEYRING=hang` makes the core hold every keyring call forever (`smoke::hold_if_keyring_hangs`, before `master_key` and `migration.legacySecretKey`; ignored outside a smoke run). `node scripts/smoke.mjs --hung-keyring` sets it and also fails unless the native probe reports a held call (`keyring.held`). `ide-tauri.yml` runs it after the normal smoke on all three OS.

**Verified here** (Linux x64, Node 24, Xvfb + `dbus-run-session`, `WEBKIT_DISABLE_DMABUF_RENDERER=1`, scratch `HOME`). `npm test` in `apps/ide` passes (gate, typecheck, lint 0 warnings, 1,261 unit tests: 1,260 passing, 1 skipped) and so does the root `npm test`. `cargo clippy --release --all-targets -D warnings` passes on the host, `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`. `cargo test --release` passes (108 tests, 1 ignored), and the eight `call_order` tests pass in 15 repeated runs. Three normal smoke runs and two `--hung-keyring` runs pass, each `--hung-keyring` run holding one keyring call. The same `--hung-keyring` run against the previous sidecar (keyring awaited before the services) timed out after 240 s with no result. Windows and macOS are left to CI.

## 18. Start-up optimisation (#499)

State on 5 Dec 2026. CI's interleaved compare against the Electron baseline (58adf3a0) had warm start-up at +10 % on Windows (1,525 -> 1,671 ms), +43 % on Linux (964 -> 1,380 ms) and +217 % on macOS (2,233 -> 7,086 ms); on Linux the page steps were explorer 203 -> 376 ms, editor 401 -> 741 ms, terminal 524 -> 934 ms. Section 8 ("Where the macOS time goes") showed where: WebKit's own process launch, then JavaScriptCore compiling the entry bundle and Monaco on every launch. This round measures what the page and the sidecar do before the explorer and the editor are usable and takes off the critical path what is not needed for the first paint.

**The measurement.** A benchmark run's report now carries the page's start-up timeline (`src/renderer/startup/startupMarks.ts`, `performance.mark`s plus the navigation's own timings), printed by `scripts/bench.mjs` per run as `[bench] run N timeline: html-received@.. entry-start@.. modules-evaluated@.. shell-drawn@.. main-done@.. explorer-shown@.. editor-requested@.. editor-modules-loaded@.. editor-created@.. terminal-requested@.. terminal-modules-loaded@..` (ms since the navigation started), and kept in the JSON (`renderer.startup`). Together with `CODEXR_IPC_TRACE=1` (`benchCompare.mjs --trace-tauri`) it gives the whole path, core and page, on every OS CI runs.

**What the start-up was** (Linux x64 container, Xvfb, software GL, WebKitGTK 2.52, warm runs of the bench folder, before this round):

| Step | Time | What it is |
|---|---|---|
| navigation -> `index.html` received | 70-120 ms | the core holds the page's requests until the sidecar sends the window's policy (CSP); the sidecar needed ~130 ms for it, ~90 ms of which compiling and running its 3.2 MB bundle (the whole of `boot.ts`: builtins ~20 ms, the core's HTTPS certificate code `@peculiar/x509` ~12 ms, `zod` of the agent SDKs ~13 ms) before the first line of `main()` |
| -> entry chunk starts | 70-140 ms | fetching and parsing the 575 KB entry chunk (`main.ts` 55 KB, the agents UI ~150 KB, extensions ~70 KB, `qrcode-generator` 44 KB, Monaco's codicon table 36 KB...) and the 73 KB shared chunk (both catalogues of messages, settings) |
| module top levels, shell | 3-6 ms, 20-30 ms | |
| `main.ts` body | 50-95 ms | every view is created; the Keyboard Shortcuts pane drew one row per command (21-58 ms) and the Settings pane every setting (6-24 ms), twice each (again when the start-up reads answered), for panes nobody had opened |
| -> first frame, first answers | ~45 ms, ~25 ms | the page's ~45 start-up IPC calls only leave once the script has ended |
| -> explorer drawn | ~80 ms | the root listing was a second round trip, asked for from `workspace:current`'s answer and answered behind the ~40 other answers (agents, Code-XR, extensions...) and what each draws |
| warm runs: Monaco before the explorer | 130-300 ms more | the restored tab session imported Monaco from `workspace:current`'s answer, so Monaco's chunks were compiled before the explorer's listing: explorer at 420-860 ms |
| Monaco | 400-490 ms + 100-115 ms | `editor.api` 2.7 MB, `monaco` 1.3 MB, contributions 88 KB, `editorGroup` 49 KB: from the import to the modules evaluated, then the editor group created |
| terminal | 100-200 ms + 200-260 ms | the xterm.js chunk (370 KB), then the shell started and its prompt drawn |

The IPC itself is not the problem (1-2 ms a call, as on macOS); the CPU work on the page's one thread is, and its order.

**What changed** (one commit each):

1. *The settings and keybindings panes draw when they are shown* (`settingsView.ts`, `keybindingsView.ts`: an `isShown` hook and `shown()`, called by `main.ts` from `workbench.onDidChangeView`). A hidden pane keeps the latest snapshot and draws it, synchronously, the moment it comes on screen (the smoke probes read the rows right after the click and still pass).
2. *The explorer first* (`main.ts`, `explorer.ts`): `workspace:current` and the root's `workspace:list-directory` are the page's first calls, in the same round trip, so their answers are handled first and the explorer is drawn from the first one; the listing asked for ahead is used once (`explorer.show(workspace, rootListing)`) and asked again if it failed (no folder yet). The restored tab session now opens once the explorer has listed the folder and a frame was painted (`explorerListed`, `afterNextPaint`, at most 100 ms with no frame); a file opened meanwhile loads Monaco at once, as before.
3. *The editor's and the terminal's chunks load at idle* (`startup/idle.ts`, `main.ts`, `terminalPanel.preload()`): once the explorer is on screen, after 200 ms and an idle period (`requestIdleCallback` where it exists; WebKit has none, so the timer stands in), Monaco's modules and then xterm.js are imported. Nothing is created: no editor group, model, worker, language client or shell starts before it is asked for (a test checks the warm-up calls neither `editorGroup()` nor a terminal).
4. *Monaco without its LSP client* (`viteConfigs.mjs`, `withoutMonacoLspClient`): `monaco-editor`'s main entry brings `monaco.lsp`, a bundled LSP client the IDE never uses (its language features go through `lsp/languageClient.ts` and the sidecar); it resolves to an empty module, 75 KB less of the `monaco` chunk to compile on every first file open.
5. *The core holds the page's native calls until the sidecar opens IPC* (`native.rs` `IpcGate`, `host.ipc.open` from `tauriHost.openIpc()`, applied in order after `host.workspace.set`): the workspace and terminal channels used to answer at once, so a page faster than the services got "No folder is open in this window" for the folder it was opening. The sidecar's channels already waited for `openIpc()`; now both do (60 s at most, released if the sidecar dies). It makes the next change safe.
6. *The sidecar sends the window's policy before it loads its services* (`src/sidecar/index.ts` keeps only what the policy needs; the services, terminals, workspaces, smoke run and display language are in `session.ts`, a chunk of its own in `out/sidecar/assets`, loaded right after `window.attach`, while the core serves the page; the profile migration's secrets step is its own chunk too). The entry is 173 KB instead of 3.2 MB, and the policy goes out about 35 ms after Node starts instead of about 130 ms. The V8 compile cache the core already gives the sidecar (`NODE_COMPILE_CACHE`, section 11) covers the chunks: its folder holds an entry for each after a run. `build.mjs`'s one-Tauri-host check reads every chunk. Two consequences of a page that is now ready before the sidecar: `openIpc()` comes after `afterFirstWindow` (the start-up folder is set first), or the smoke run's Search, Quick Open, tab session and terminal link failed in about one run in three; and the page now subscribes before that folder is set, so the folder's own change event reached it while its first `workspace:current` was out and every view loaded twice (two Quick Open file walks of about 1 s each in the core, +800 ms of CPU per start in the benchmark). `main.ts` drops an event for the folder that first read returns.

**Measured here** (Linux x64 container, Xvfb, software GL, WebKitGTK 2.52, the bench folder; before = b8cae77e (JavaScript and core), after = this round; `scripts/bench.mjs --runs=3 --idle-seconds=1`, run 0 (cold) dropped, the two builds interleaved over six rounds, 12 warm samples each, medians)

| | before | after | change |
|---|---|---|---|
| `readyMs` (launch to explorer, editor and terminal all usable) | 1,801 ms | 1,485 ms | -18 % |
| explorer shown | 599 ms | 239 ms | -60 % |
| editor ready | 1,168 ms | 948 ms | -19 % |
| terminal ready | 1,624 ms | 1,303 ms | -20 % |
| CPU to get there (whole process tree) | 4,295 ms | 3,860 ms | -10 % |
| PSS after start-up | 358 MB | 340 MB | -5 % |
| sidecar entry chunk | 3,221 KB | 173 KB (+ 2,992 KB loaded after the policy) | |
| `monaco` chunk | 1,300 KB | 1,225 KB | -6 % |

The page's timeline after this round (medians of the same 12 runs): `html-received@11 entry-start@67 modules-evaluated@71 shell-drawn@95 main-done@131 explorer-shown@201 editor-requested@239 editor-modules-loaded@613 editor-created@746 terminal-requested@949 terminal-modules-loaded@1084`. Before, `html-received` was at 70-120 ms and the explorer at 420-860 ms in warm runs. The benchmark asks for the editor and the terminal as soon as the explorer is shown, so it shows the warm-up only in part: the editor still waits for most of Monaco's evaluation (the idle wait has not started yet), and the terminal's chunk is ready ~135 ms after it is asked for instead of 100-200 ms. A person, who opens a file or a terminal later, gets both without the wait. Run-to-run spread on this machine is about ±150 ms on `readyMs`, so the explorer line is the only one where a single run tells the builds apart. An earlier interleaved run of the first three changes alone (eight samples each) gave the explorer 561 -> 347 ms with `readyMs` unchanged, which is the expected split: items 1-3 move the explorer, items 4-6 move the rest.

**What did not help, or was not done.**

- *Loading Monaco earlier than the explorer.* Before this round, warm runs did it by accident (the tab session), and the explorer paid for it with 130-300 ms; JavaScriptCore compiles and runs a module graph on the page's one thread, so overlapping it with the explorer only moves the time from one step to the other. `<link rel="modulepreload">` would not change that either: the time is in evaluating Monaco's 4 MB (from the chunks served to the modules loaded is ~400 ms), not in fetching it.
- *Creating the hidden views lazily* (agents, Code-XR sections, extensions, debug): the largest part of the entry chunk and of the start-up calls, but `main.ts` wires them into commands, context keys and each other; worth a follow-up of its own, view by view, with the timeline to show each one's gain.
- *The core's order.* Nothing in the core is serial before the webview's first request any more: the sidecar is spawned (about 1 ms) and the window built in `setup`, and the page's requests waited only for the policy, which item 6 brings forward. The window is not created before the sidecar: the spawn costs nothing measurable, and the policy is the wait.
- *WebKit's process launch (macOS ~1 s, Linux ~50 ms).* Not avoidable from the core: WKWebView launches its WebContent, Networking and GPU processes on the first load, and the window is already built about 20 ms after `main` (section 8). The initialization script (`out/bridge/index.js`, 48 KB) is injected as a user script at document start, a few milliseconds; the custom-scheme handler is registered before the window is built and answers off the webview's thread; the data store is the default persistent one (a non-persistent one would lose `localStorage`, the tab session and the layout). WebKit has no supported API to prewarm a web process for a WKWebView, and the hidden-until-loaded window on Linux (section 12) was kept.
- *JavaScriptCore bytecode caching.* Not available to the app (inferred, not measured): WebKit keeps a script's cached bytecode only with entries of its HTTP disk cache, and the responses of a custom-scheme handler (`codexr://`, `WKURLSchemeHandler` on macOS, `webkit_web_context_register_uri_scheme` on Linux) never enter that cache. WebView2 is in the same position for V8's code cache (Electron's protocol had `codeCache: true`). Serving the renderer from a loopback HTTP server with cache headers would bring the caches back but undo the custom-scheme origin the security baseline is built on; not done. What helps every engine is what this round did: compile less before the first paint.
- *The sidecar's own top level* (`@peculiar/x509`, `zod`): in the extension's core and the agent SDKs; untouched (the extension is out of scope), and since item 6 they load after the policy, beside the page.

**What CI must show** (`ide-bench.yml`, interleaved against 58adf3a0): on Linux and macOS the explorer step well down (the policy wait and the second round trip gone, the panes not drawn), the editor and terminal steps and `readyMs` down, the timeline line per run showing `html-received` within ~20 ms of the navigation on Linux; on Windows no regression (WebView2 serves the app the same way; the gains there are the page's). macOS keeps WebKit's launch second: that and JavaScriptCore's compile of what remains are what is left of the gap.

**Verified here** (Linux x64, Node 24, Xvfb + `dbus-run-session`, `WEBKIT_DISABLE_DMABUF_RENDERER=1`, scratch `HOME` and `CODEXR_USER_DATA`). `npm test` in `apps/ide` passes (gate, typecheck, lint with 0 warnings, 1,266 unit tests: 1,265 passing, 1 skipped) and so does the root `npm test` (the extension's 1,464 tests, then the IDE's gate and tests again). Every commit of the round passes `typecheck` and `lint` on its own. `cargo clippy --release --all-targets -D warnings` passes on the host, `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`; `cargo test --release` passes (110 tests, 1 ignored; the new one is `the_ipc_gate_holds_calls_until_the_sidecar_opens_it`). Four normal smoke runs and two `--hung-keyring` runs pass on the final build, each `--hung-keyring` run holding one keyring call, so the IPC gate and the #497 call order hold the probes (a call held at the gate keeps its turn). Packaging is unchanged (the sidecar's chunks are under `out/`, which the installers ship whole), so the installed `.deb` was not run again. Windows and macOS are left to CI.

## 19. Final report (R14 #492)

State on 5 Dec 2026, commit ffba5246 on `claude/project-thread-urap9o`. Every number below comes from CI, not from the container: the `compare` job of `ide-bench.yml` runs the Electron build of the pinned baseline (58adf3a0, the last commit before the migration) and the Tauri build of the commit interleaved on the same runner, and the medians are of the warm runs (the first, cold run of each round is reported apart). The sizes come from the `installers` job of `ide-tauri.yml` and the `electron baseline sizes` job of `ide-bench.yml`. Runners: GitHub's `windows-latest`, `ubuntu-latest` (Xvfb, software GL) and `macos-latest` (M1, virtualised).

### What the migration delivered

- The IDE runs on Tauri 2.13: a Rust core (`apps/ide/src-tauri`) owns the windows, the menus, the dialogs, the webviews, the workspace watcher, the terminals (ptys) and the profile; one Node sidecar (`src/sidecar`) keeps what has to stay on Node (extension host, agents over ACP, language servers, MCP, the shared Code-XR core). Section 4 has the architecture, ADR 0003 the decision.
- No Electron left: no dependency, no code path, no CI job. `scripts/legacyShellGate.mjs` fails `npm test` on any mention outside its 7 allowlisted files (the profile migration from the Electron builds, and the benchmark's baseline).
- Parity: every probe of the Electron smoke run passes on the Tauri build on the three OS (`ide-tauri.yml`: smoke, the Code-XR extension installed from its `.vsix`, the extension compatibility probe, the installed build's smoke, and a smoke run with a keyring that never answers). Data from an Electron install (settings, keybindings, recent folders, secrets, layout) moves over on first start (R10, section 13).
- Installers on the three OS with a bundled Node 24.23.0 (SHA-pinned): NSIS on Windows, `.dmg` on macOS, `.deb` and AppImage on Linux.

### Numbers (Electron baseline -> Tauri, warm medians)

| | Windows | Linux | macOS |
|---|---|---|---|
| Start-up, launch to explorer, editor and terminal usable | 1,321 -> 1,430 ms (+8 %) | 907 -> 1,226 ms (+35 %) | 2,066 -> 6,320 ms (+206 %) |
| Explorer shown | 222 -> 148 ms (-33 %) | | 472 -> 591 ms (+25 %) |
| Editor ready | 481 -> 482 ms (0 %) | | 985 -> 3,874 ms |
| First (cold) launch | 2,143 -> 3,584 ms | 1,782 -> 1,870 ms (+5 %) | 9,069 -> 7,455 ms (-18 %) |
| Memory after start-up | private 285 -> 302 MB (+5.9 %) | PSS 439 -> 437 MB (-0.6 %) | RSS 583 -> 538 MB (-7.6 %) |
| CPU to get there (process tree) | +25 % | +17 % | +55 % |
| Idle CPU | 1.3 -> 2.1 % | 0.8 -> 1.2 % | 2.1 -> 4.0 % |
| Processes | 7 -> 12 | 8 -> 5 | 5 -> 6 |
| Installer | 129.2 -> 34.9 MB (-73 %) | `.deb` 107 -> 58.2 MB (-46 %) | `.dmg` 127.9 -> 56.5 MB (-56 %) |
| Installed | 413.7 -> 147.9 MB (-64 %) | 324 -> 168.1 MB (-48 %) | 307.4 -> 179.1 MB (-42 %) |

Averages over the three OS: installers -58 %, installed size -51 %, memory -0.8 % (equal within run-to-run spread), warm start-up +8 % / +35 % / +206 %. Of the installed size, the bundled Node is 86.9 MB on Windows, 103.9 MB on Linux and 117.2 MB on macOS: it is now the largest single part of the app. The AppImage stays about the same size (134 -> 132.3 MB), because it carries WebKitGTK and its libraries, which the `.deb` takes from the system.

How the start-up moved during the work: b8cae77e (Electron removed) +10 % / +43 % / +217 %; 83a6f61b (first round of #499) +6 % / +32 % / +206 %; ffba5246 +8 % / +35 % / +206 %. The Linux container measures the page's part on its own (section 18): explorer 599 -> 239 ms, `readyMs` -18 % between b8cae77e and the round.

### Reading the numbers

- **Size is the clear gain.** No Chromium shipped: the system web engine (WebView2, WKWebView, WebKitGTK) does the rendering.
- **Memory is a wash.** Electron's Chromium processes are gone, but the Node sidecar holds the same services Electron's main process held, and the system engine's processes are counted in the tree. A "Discord-like" drop would need the services off Node, which the extension host and the agent SDKs do not allow (section 2).
- **Start-up is slower, and macOS most.** Chromium kept a V8 code cache for the app's scripts; none of the three system engines caches bytecode for responses of a custom-scheme handler (section 18), so every launch compiles the page's JavaScript again. On Windows the gap is small (the explorer is even faster), on Linux it is WebKitGTK on software GL. On macOS the time is in the editor: WKWebView's process launch (~1 s), then JavaScriptCore blocking the page's thread for ~1 s on Monaco's chunks and ~1.4 s until the editor's worker exists, with the page's own CPU low. That is follow-up #500, not part of this epic.
- **Lost:** immersive WebXR inside the IDE's own window (the scene view opens in a browser or headset for that), which was Windows-only on Electron and never verified (ADR 0003).

### What is left

- #500: macOS editor start-up.
- The manual test guide (`docs/ide/tauri-test-guide.md`), after which the stories R2-R14 can close.
- The pull request of `claude/project-thread-urap9o` into `ide`.

## 20. Monaco's editor worker early, and `editor.api` (O36 #539)

State on 6 Dec 2026, after #533 (editor warmed up offscreen at idle, `--open-delay` / `--warm-editor` in the bench). #500's macOS timeline had ~1.4 s between `editor-model-set` and `worker-created:editor`: Monaco creates its editor worker lazily, on the first request of a feature that needs it (links, Unicode highlights, word-based suggestions), shortly after the first model is set, and the worker then fetches and compiles its ~300 KB module graph before it answers.

**What changed.** `editor/earlyWorker.ts` (pure, tested in `test/earlyWorker.test.ts`) holds one worker created ahead; `editor/editorWorkerSlot.ts` wires it to Monaco's `editor.worker` (only Vite's few-line `?worker` constructor, so the entry chunk can import it: +0.8 KB), and `MonacoEnvironment.getWorker` (`editor/monaco.ts`) hands that worker to Monaco on its first request, then creates new ones as before. The worker waits for its first message before it initialises and posts nothing until then, so one created ahead loses nothing. `main.ts` starts it at idle once Monaco's chunks are loaded (before the #533 throwaway editor), and, when a file is opened first, just before the editor group is built. One never handed over is terminated after 5 minutes, Monaco's own idle time for its worker. The CSP is unchanged: the worker is the same bundled file from the app's own origin (`worker-src 'self'`). New marks: `worker-requested:editor` (Monaco asked), beside the existing `worker-created:editor` and `worker-first-message:editor`.

**Measured here** (Linux x64 container, 4 cores, Xvfb, software GL, WebKitGTK 2.52; base = efd17bf3, after = this change; the same release binary with the two `out/` folders through `CODEXR_IDE_OUT`; `scripts/bench.mjs --runs=1 --idle-seconds=1`, a fresh `HOME`, `XDG_*` and `CODEXR_USER_DATA` per run so no profile restores a tab; the builds interleaved, round 0 dropped, medians). "Request to answer" is `worker-requested:editor` (base: `worker-created:editor`, which is the same moment there) to `worker-first-message:editor`.

| | base | after |
|---|---|---|
| File clicked as the explorer appears (7 + 7 runs): worker request to answer | 193 ms | 170 ms |
| same: editor ready (`editorReadyMs`) | 832 ms | 834 ms |
| same: `readyMs` | 1,262 ms | 1,293 ms |
| File clicked 1 s after the explorer (`--open-delay=1000`, 6 + 6): worker request to answer | 254 ms (the 1 run of 6 where it answered before the report) | 91 ms |
| same: click to editor drawn (`editorOpenMs`) | 224 ms | 235 ms |
| File clicked 3 s after the explorer (`--open-delay=3000`, 6 + 6): worker request to answer | not answered before the report (> ~250 ms) in any run | 46 ms |
| same: click to editor drawn | 196 ms | 200 ms |

Reading them: the bench's editor step waits for the first drawn line, which never needed the worker, so `editorReadyMs`, `editorOpenMs` and `readyMs` do not move (their differences are inside the ±150 ms run-to-run spread). What moves is when the worker-backed features answer: for a file opened once the page has been idle a moment, the worker is ready and answers in ~50-90 ms instead of the ~200 ms its load took, and on macOS, where that load was the 1.4 s gap, it should go entirely; for a file clicked the instant the explorer appears the gain is small (193 -> 170 ms, bimodal: some runs ~50 ms, others unchanged).

**What did not help, and was reverted.**

- *Starting the worker before Monaco's chunks* (at `editor-requested`, or at idle before `editorModules()`): created ~690 ms ahead, the worker still answered 174 ms after the request (median of 7) and `editor-requested -> editor-modules-loaded` went 343 -> 420 ms. On WebKit the worker's script loads compete with Monaco's chunks on the web process (custom-scheme loads are dispatched through it), so it only overlaps where the page's thread has room: hence after the chunks.
- *Splitting `editor.api` by leaving out code the standalone editor cannot run*: the WebGPU renderer (`editor/browser/gpu/**` and its view parts, created by `view.js` only when `experimentalGpuAcceleration` is `'on'`) and tree-sitter tokenization (`editor/common/model/tokens/treeSitter/**`, used only for a language the standalone tree-sitter service supports, and it supports none), each import replaced by a throwing stand-in in a `pre` plugin like #518's. The chunk went 2,699 -> 2,601 KB (-3.6 %), but `editor-requested -> editor-modules-loaded` stayed 414 -> 418 ms (7 + 7 runs), below the spread; reverted rather than carry a patch of Monaco's internals for no measured gain. The rest of `editor.api` is the editor itself (options, text model, view parts, cursor, the diff editor the IDE uses in four places, the quick input, list/tree widgets), statically imported by `standaloneEditor.js`; and every contribution still in the `monaco` chunk is reachable from a setting or a key (sticky scroll, folding, colour picker, links, code lens, inlay hints...). What is left to try belongs to macOS CI: whether JavaScriptCore's time is in the parse (bytes) or in evaluating the modules' top levels.

**What CI must show** (`ide-bench.yml` on macOS, best with `--open-delay`): the `worker-created:editor` mark long before `editor-model-set`, and `worker-first-message:editor` shortly after `worker-requested:editor` instead of ~1.4 s after the model is set.

**Verified here.** `npm test` in `apps/ide` passes. One normal smoke run passes on the final build (the `Unhandled rejection: Canceled` page errors it logs are Monaco's cancelled requests and appear the same with the base build).
