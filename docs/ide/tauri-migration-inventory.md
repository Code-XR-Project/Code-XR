# Code-XR IDE: Electron inventory for a Tauri 2 migration

Snapshot: `apps/ide`, HEAD `fd7c5e5d` (merge of PR #469), read-only survey on 2026-12-04.
Electron `^45.5.0`, electron-builder `26.18.1`, Vite 8, Monaco 0.57, xterm 6, pdfjs-dist 6.5.

Claims are labelled where it matters: **confirmed** (read in code), **inferred** (my reading of how the pieces fit), **verify** (depends on webview/Tauri behaviour that must be tested on each OS before committing to it).

> **Read first:** ADR 0001 (`adr/0001-code-xr-ide-platform.md`, "Also discarded: a native shell (e.g. Tauri / Rust)") rejected Tauri explicitly because "it renders through the operating system's webview, where WebXR support is not reliable across platforms". ADR 0002 records that the extension host runs on "Electron's own Node (`ELECTRON_RUN_AS_NODE`)". A migration means a new ADR that supersedes 0001 and amends 0002.

---

## 0. The headline finding: removing Electron does not remove Node

Electron's binary is also the IDE's **Node runtime**. Seven kinds of child process start as `process.execPath` with `ELECTRON_RUN_AS_NODE=1` (**confirmed**):

| Child process | Where it is launched | What it runs |
|---|---|---|
| VS Code extension host (one per window) | `main/extensions/extensionHostManager.ts:143` (`fork`, `stdio: [..,'ipc']`, `serialization: 'advanced'`) | `out/extensionHost/index.cjs`: real VS Code extensions (`require('vscode')` shim, 5,688 lines) |
| Extension compatibility probe | `main/extensions/compatProbe.ts:126` (`fork`) | same host, for `npm run compat` |
| TypeScript language server | `main/lsp/lspHost.ts:56`, `lsp/lspServers.ts:35` | `typescript-language-server` + `typescript` (npm packages, which fork tsserver the same way) |
| Code-XR MCP server (AF10) | `agentSessions/codexrMcpSpec.ts:52`, `agentSessionsRuntime.ts:275` | `out/codexrMcp/index.cjs` (`@modelcontextprotocol/sdk` + `analysisQueries`) |
| Local-model ACP agent (#312) | `agentSessions/agentSessionsRuntime.ts:107` | `out/localAgent/index.cjs` (`@agentclientprotocol/sdk`, `@codexr/local-models`) |
| Third-party ACP agents (Claude, Codex adapters) | `agentSessions/agentCatalog.ts:456,473` | npm packages `@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`, installed by `agentInstaller.ts` with npm (`npm-cli.js` run by the IDE's Node) |
| Smoke "node-in-ide" case | `main/smokeProgramInput.ts:73` | `node -e` through the IDE binary |

Plus the main process itself bundles **`@codexr/core`** (40,602 lines in `apps/vscode-extension/src/core`, shared with the VS Code plugin; 35 distinct modules imported by main) which uses `http` (13 imports), `https` (3), `net` (2), `ws` (9), `child_process` (8): the analysis HTTP/SSE servers, the collaboration WebSocket room, the Python venv manager, cloudflared. It must keep being shared with the plugin, so it must keep running on Node.

**Consequence (inferred, high confidence):** a Tauri IDE must ship a **Node runtime as a sidecar** (Tauri `bundle.externalBin`, or a Node single-executable-application binary) to keep: the extension host, every LSP/MCP/ACP child that is a JS package, the npm-based agent installer, and the shared core. "No trace of Electron" is achievable; "no Node" is not, without dropping VS Code extensions, the TS language server, ACP agents and the shared core. The honest target architecture is:

```
Tauri (Rust)  ── windows, webviews, menus, dialogs, protocols, CSP, capabilities, IPC router,
   │             fs/watch/search, pty, git CLI runner, keyring, zip, updates, single instance
   │  stdio JSON-RPC (or a local socket)
   ▼
Node sidecar  ── @codexr/core (analysis, servers, collaboration, python env, cloudflared),
                 extension-host manager (+ the extension host itself as its child),
                 agent sessions (ACP client, npm installer, local agent, Code-XR MCP server),
                 typescript-language-server
```

Size effect (inferred): Electron 45 ships ~100 MB of binaries (Chromium + Node). Tauri on Linux/macOS uses the system webview (few MB of Rust), but a bundled Node 24 binary is ~100-120 MB uncompressed (~40 MB compressed). Installer and disk savings are therefore much smaller than the usual "Tauri app is 10 MB" figure; RAM savings come mostly from dropping Chromium's browser + GPU + utility processes, while the webview (WebView2 is itself Chromium on Windows) and the Node sidecar remain.

---

## 1. Every file importing `electron` (43 under `src/`, plus 2 tests and 2 scripts)

Tauri column: core API names are Tauri 2 Rust/JS APIs; `plugin-x` = official `tauri-plugin-x`; "custom" = a `#[tauri::command]` or Rust code using a crate; "platform" = needs `with_webview` + per-OS code (webview2-com / objc2-web-kit / webkit2gtk).

### 1.1 App shell, windows, menu, process lifecycle

| File (lines) | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `main/index.ts` (255) | `app.requestSingleInstanceLock`, `app.on('second-instance')` | One IDE instance; a second launch focuses the first window | `plugin-single-instance` |
| | `app.whenReady`, `app.on('will-quit' / 'window-all-closed' / 'activate')`, `app.quit`, `app.exit` | Start-up, kill terminals/agents/LSP/debug/extension hosts on quit, macOS re-open | `Builder::setup`, `RunEvent::ExitRequested/Exit`, `RunEvent::Reopen` (macOS), `AppHandle::exit` |
| | `app.getPath('userData' / 'temp' / 'home')` | `settings.json`, `keybindings.json`, `workspace-trust.json`, `recent-folders.json`, `extensions/`, `core/` | `app.path().app_data_dir()`, `temp_dir()`, `home_dir()` — **note:** Tauri derives the folder from `identifier` (`org.codexr.ide`), not `code-xr-ide`: needs a one-time data migration or an explicit path |
| | `app.isPackaged`, `app.asar` paths, `unpackedPath()` | Dev-server URL only in development; extension host outside the asar | `cfg!(debug_assertions)` / `tauri::is_dev()`; no asar in Tauri (resources are plain files: `app.path().resource_dir()`) |
| | `app.dock.setIcon` | macOS dock icon in development | Bundle icon (`bundle.icon`); nothing at run time |
| | `nativeTheme.themeSource = 'system'` | Follow the OS theme at start | `app.set_theme(None)` (Tauri ≥ 2.0 has `AppHandle::set_theme`; **verify** WebKitGTK `prefers-color-scheme` follows it) |
| | `BrowserWindow.getAllWindows`, `webContents.send` | Push `workspaceChanged` to the window | `Emitter::emit_to(label, …)` or a `tauri::ipc::Channel` |
| `main/window.ts` (47) | `new BrowserWindow({width,height,minWidth,minHeight,title,icon,show:false,backgroundColor,webPreferences})`, `ready-to-show` | The single main window, hidden until loaded, with secure prefs | `WebviewWindowBuilder` (`inner_size`, `min_inner_size`, `title`, `visible(false)`, `background_color`), show on first `PageLoadEvent::Finished` |
| | `webContents.getLastWebPreferences()` + `assertSecureWebPreferences` | Refuse to start if the window weakened contextIsolation/sandbox/nodeIntegration | No equivalent (system webviews have no Node to disable). Replace with a start-up assertion over the **capabilities** in effect (`tauri.conf.json` + `capabilities/*.json`) and the CSP string |
| | `nativeTheme.shouldUseDarkColors` | Background colour before paint | `Window::theme()` |
| `main/menu.ts` (188) | `Menu.buildFromTemplate`, `Menu.setApplicationMenu` | Application menu, rebuilt when keys/recent folders/locale change | `tauri::menu::{Menu, Submenu, MenuItem, CheckMenuItem, PredefinedMenuItem}`, `app.set_menu`, `on_menu_event` |
| | `dialog.showMessageBox` with `nativeImage.createFromPath` | Help > About with the logo and an "Install missing dependencies" button | `plugin-dialog` `message`/`ask` cannot show a custom icon; About becomes an in-app panel or `PredefinedMenuItem::about` (macOS) |
| | `app.getVersion` | Version string | `app.package_info().version` / `@tauri-apps/api/app getVersion` |
| `main/menuTemplate.ts` (157) | type `MenuItemConstructorOptions`, roles: `appMenu`, `undo`, `redo`, `cut`, `copy`, `paste`, `pasteAndMatchStyle`, `delete`, `selectAll`, `startSpeaking`/`stopSpeaking`, `reload`, `toggleDevTools`, `resetZoom`, `zoomIn`, `zoomOut`, `togglefullscreen`, `minimize`, `close`, `quit`, `windowMenu`, `help` | Menu layout, unit-tested | `PredefinedMenuItem` covers undo/redo/cut/copy/paste/select_all/minimize/close_window/quit/fullscreen/about/services/hide. **No** predefined zoom, delete, pasteAndMatchStyle, speech, reload, devtools: implement as custom items (`Webview::set_zoom`, `Webview::open_devtools` with the `devtools` feature, `Webview::reload`) |
| `main/displayLanguage.ts` (41) | `app.getPreferredSystemLanguages`, `app.getLocale` | Pick English/Spanish UI | `plugin-os` `locale()` (one value) or crate `sys-locale` (`get_locales()` list) |
| `main/appIcon.ts` (17) | `app.isPackaged`, `process.resourcesPath` | Icon path and the core's install root | `resource_dir()` |
| `main/unsavedGuard.ts` (65) | `win.on('close')` + `preventDefault`, `webContents.send/once`, `dialog.showMessageBox`, `BrowserWindow.fromWebContents` | Ask the renderer for unsaved tabs, then Save All / Don't Save / Cancel | `WindowEvent::CloseRequested { api }` → `api.prevent_close()`; 3-button question: `plugin-dialog` `message` with `MessageDialogButtons::YesNoCancelCustom` (**verify** Tauri ≥ 2.3) |
| `main/settings/theme.ts` (23) | `nativeTheme.themeSource` | Dark / Light / Follow OS for every page, including the scene | `AppHandle::set_theme(Some(Theme::Dark/Light) / None)`; **verify** on WebKitGTK (GTK prefers-dark) and that it reaches child webviews |
| `main/hardening.ts` (115) | `app.enableSandbox`, `app.commandLine.hasSwitch('no-sandbox')` | Chromium OS sandbox for every renderer | Not applicable. WebView2/WKWebView sandbox their content processes themselves; WebKitGTK's bubblewrap sandbox is off unless enabled (`WebKitWebContext::set_sandbox_enabled`, platform) |
| | `session.defaultSession.setPermissionRequestHandler/CheckHandler(() => false)` | Deny every permission | No Tauri API. Platform: WebView2 `PermissionRequested`, WKWebView `WKUIDelegate` media-capture decision, WebKitGTK `permission-request` signal |
| | `session.webRequest.onHeadersReceived` (dev only) | CSP header on Vite dev responses | Have Vite send the header (`server.headers`) |
| | `app.on('web-contents-created')` + `will-navigate`, `will-redirect`, `will-frame-navigate`, `setWindowOpenHandler`, `will-attach-webview` | Block navigation away, block popups, keep extension iframes on `codexr-webview:` | `WebviewBuilder::on_navigation` (top frame; **verify** whether sub-frame navigations reach it on each OS), `on_new_window` (recent Tauri 2.x) → deny; `<webview>` does not exist. Sub-frame policy otherwise falls to the CSP `frame-src` |
| `main/appProtocol.ts` (41) | `protocol.registerSchemesAsPrivileged`, `protocol.handle('codexr')`, `net.fetch(file://)` | Serve the renderer from `codexr://app/` with CSP + nosniff headers | Built-in asset protocol (`tauri://localhost`, `http://tauri.localhost` on Windows) with `app.security.csp`, or `register_asynchronous_uri_scheme_protocol("codexr", …)`. **Origin changes per OS**: on Windows custom schemes become `http://codexr.localhost/` |
| `main/ipc.ts` (321) | `ipcMain.handle` ×207 via `handle()`, `ipcMain.on` (scene bridge), `event.senderFrame.url` check, `BrowserWindow.fromWebContents/getFocusedWindow/getAllWindows`, `webContents.send/isDestroyed/focus/loadURL`, `clipboard.writeText`, `shell.openExternal/trashItem/showItemInFolder`, `app.getVersion`, `app.on` | Registers the whole `window.codexr` surface; refuses calls from untrusted frames; reload for locale change; copy path; reveal in OS; open links | `#[tauri::command]` + `invoke_handler`; per-window/per-URL permission via **capabilities** (`windows`, `webviews`, `remote.urls`); `WebviewWindow` from the `Webview` argument; `plugin-clipboard-manager`; `plugin-opener` (`open_url`, `reveal_item_in_dir`); crate `trash` for `trashItem`; `Webview::navigate` for reload |
| `main/smoke.ts` (616) | type `BrowserWindow`; `webContents.executeJavaScript` (probes), `getURL`, `send` | In-app smoke: sandbox, CSP `eval`, navigation/popup block, frozen API, terminal echo, icons | `Webview::eval` returns no value: needs an IPC round-trip or platform `ExecuteScript`/`evaluateJavaScript`/`run_javascript`. Better: move the smoke to WebDriver (`tauri-driver`, Linux/Windows only; no macOS WKWebView driver) |
| `main/smokeProgramInput.ts` (75) | type `WebContents`; `process.execPath` + `ELECTRON_RUN_AS_NODE` | Types into programs in the terminal, incl. "node in the IDE" | Rewrite; the node-in-IDE case becomes "node sidecar" |

### 1.2 Workspace, settings, trust, output

| File | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `main/workspace/workspaceWindows.ts` (215) | `dialog.showOpenDialog` (openDirectory), `dialog.showSaveDialog` (Save As), `dialog.showMessageBox` (discard and open), `BrowserWindow.fromWebContents/getFocusedWindow/getAllWindows`, `win.focus`, `webContents.send/once`, `WebContents.id` as the window key | One folder per window; Open Folder, Open Recent, Save As | `plugin-dialog` (`blocking_pick_folder`, `save_file`, `message`); window key becomes the webview **label** |
| `main/workspace/searchService.ts` (125) | type `WebContents` | Streams search results to the sender every 100 ms | `tauri::ipc::Channel<SearchEvent>` |
| `main/trust/workspaceTrust.ts` (96) | `BrowserWindow.getAllWindows` | Broadcast trust changes | `emit` |
| `main/outputPanel/outputService.ts` (91) | `BrowserWindow.getAllWindows`, `webContents.send/isDestroyed` | Broadcast output lines | `emit` / Channel |
| `main/problems/functionMetricsService.ts` (98) | type `WebContents` | Per-window metric snapshots | label key |

### 1.3 Analysis, scene view, Code-XR core host

| File | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `main/analysis/sceneView.ts` (247) | `WebContentsView` (`setBounds`, `setVisible`, `win.contentView.addChildView/removeChildView`, `webContents.loadURL/close/getURL`) | Scene laid over a slot of the main window, one per window | `Window::add_child(WebviewBuilder, pos, size)` — **requires Tauri's `unstable` feature (multiwebview)**; `Webview::set_position/set_size`, `hide`/`show`, `close` |
| | `session.fromPartition('codexr-scene')` (in-memory) | Isolated, cookie-less session | `WebviewBuilder::incognito(true)` (**verify** on WebView2 it is InPrivate and does not share the main webview's environment) |
| | `sceneSession.protocol.handle('https', …)` + `net.fetch(request, {bypassCustomProtocolHandlers})` | Answer pinned CDN URLs (A-Frame, BabiaXR, fonts) from vendored files; pass loopback through | **No equivalent**: WKWebView refuses a handler for `http`/`https`, WebKitGTK cannot re-register them, Tauri exposes no request interception. Needs a change in how the scene gets its libraries: rewrite CDN URLs to a loopback route the core server serves when hosted by the IDE (core is shared, so behind a host option), or a local proxy |
| | `sceneSession.webRequest.onBeforeRequest` (cancel non-https/non-loopback) | Nothing leaves the machine | Platform: WebView2 `AddWebResourceRequestedFilter`, WKWebView `WKContentRuleList`, WebKitGTK `UserContentFilterStore`; or a CSP header added by the core server in IDE mode |
| | `setPermissionRequestHandler` (XR armed 15 s), `setPermissionCheckHandler` | XR permission only after Enter XR | Platform permission handlers (see hardening) |
| | `setDisplayMediaRequestHandler` + `desktopCapturer.getSources({types:['screen','window']})` + `dialog.showMessageBox` (N buttons) | Virtual-screen Share (COLLAB-IDE-1): the IDE picks the screen/window | **No equivalent.** WebView2 shows its own picker for `getDisplayMedia`; WKWebView/WebKitGTK support is version-dependent (**verify**; WebKitGTK goes through xdg-desktop-portal/PipeWire). Source enumeration in Rust: `xcap`/`scap` crates, but they cannot be handed to the webview as a MediaStream |
| | `webContents.executeJavaScript('navigator.xr.isSessionSupported(...)')`, `executeJavaScript('scene.enterVR()', userGesture=true)` | Enter XR from the IDE header | `Webview::eval` has no result and **cannot grant user activation**; WebXR `requestSession` needs it. See §4 |
| | `BrowserWindow.fromId` | Window of a scene | `get_webview_window(label)` |
| `main/analysis/analysisService.ts` (796) | `BrowserWindow.fromWebContents/getFocusedWindow/getAllWindows`, `webContents.fromId`, `clipboard.writeText` | Runs `AnalysisOrchestrator` per window; copies scene/invitation address | Stays in the **Node sidecar** (core); clipboard and window lookup become RPCs to Rust |
| `main/codexr/analysesService.ts` (72), `settingsService.ts` (86) | `BrowserWindow.getAllWindows`, `webContents.send` | Broadcast analyses/settings | sidecar → Rust `emit` |
| `main/codexr/serversService.ts` (206) | `clipboard.writeText`, broadcast | Active servers view, copy URL | sidecar + Rust clipboard |
| `main/codexr/codexrIpc.ts` (43) | `shell.openExternal` | Open scene in browser | `plugin-opener` |
| `main/core/coreRuntime.ts` (101) | `app.getPath`, `app.isPackaged`, `app.once('will-quit')`, broadcast | Starts the core with `<userData>/core`, disposes tunnels on quit | sidecar, with paths passed in from Rust and a shutdown RPC |
| `main/core/electronHost.ts` (157) | `dialog.showMessageBox` (confirm, consent), `shell.openExternal`, `clipboard.writeText`, `BrowserWindow.getFocusedWindow/getAllWindows` | The core's `CodeXRHost` implementation | Becomes `sidecarHost.ts`: each UI call is an RPC to Rust (dialog/opener/clipboard) |
| `main/agentSessions/agentSessionsRuntime.ts` (363) | `dialog.showMessageBox` ×4 (install/remove/share/import/save), `net.fetch` (npm registry), `webContents.fromId/getAllWebContents`, `BrowserWindow.fromWebContents`, `app.getAppPath/isPackaged/getPath` | ACP agents runtime, agent install consent, Code-XR MCP spec | sidecar; `net.fetch` → Node `fetch` (loses Chromium's system-proxy handling) |
| `main/agentSessions/agentSessionsIpc.ts` (63) | type `IpcMainInvokeEvent` | Handlers | sidecar RPC behind a Rust command router |

### 1.4 Agents hub, terminal, git, LSP, debug, tasks, updates

| File | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `main/agents/electronCipher.ts` (24) | `safeStorage.isEncryptionAvailable/getSelectedStorageBackend/encryptString/decryptString` | Encrypt API keys and extension secrets (Keychain / DPAPI / libsecret-kwallet; refuse `basic_text`) | crate `keyring` (store each secret in the OS store directly), or `keyring` + AES-GCM with a master key. **Existing ciphertexts are Chromium OSCrypt (`v10`/`v11`) and unreadable without porting OSCrypt**: plan a one-shot migration (read the "Code-XR IDE Safe Storage" key from Keychain/libsecret, DPAPI on Windows) or ask users to re-enter keys |
| `main/agents/agentsRuntime.ts` (69) | `dialog.showMessageBox` (allow command), `app.getPath`, `getFocusedWindow` | Agent tool consent | `plugin-dialog` (2 buttons) |
| `main/agents/agentsIpc.ts` (65) | types | Handlers | commands |
| `main/terminal/terminalHost.ts` (185) | `dialog.showOpenDialog` (shell exe), `dialog.showMessageBox` (save profile), `app.getPath`, `fromWebContents` | Wires node-pty and profiles | `plugin-dialog`; pty in Rust (§2) |
| `main/git/gitIpc.ts` (367) | `dialog.showMessageBox` (trash untracked, discard, stage all, pick remote: **N+1 buttons**), `shell.trashItem`, `fromWebContents` | SCM confirmations | `plugin-dialog` supports ≤ 3 buttons: the remote picker (`[...shown,'Cancel']`) needs another UI (see note below); `trash` crate |
| `main/lsp/lspHost.ts` (268), `lspIpc.ts` (18) | type `WebContents`; `process.execPath` | Per-window language servers | Rust LSP router + Node only for typescript-language-server |
| `main/debug/debugHost.ts` (367) | types | DAP sessions (debugpy, in-house Node adapter) | Rust or sidecar (§2) |
| `main/tasks/taskHost.ts` (167) | types | Tasks / Run Current File | Rust |
| `main/updates/updateCheck.ts` (72) | `net.fetch` (GitHub releases API), `dialog.showMessageBox`, `shell.openExternal`, `app.getVersion` | Opt-in update check, opens the release page | `reqwest` (or `plugin-http`), `plugin-dialog`, `plugin-opener`. **Not** `plugin-updater` (project rule: nothing downloads/installs itself) |

### 1.5 VS Code extensions

| File | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `main/extensions/extensionHostManager.ts` (699) | `dialog.showOpenDialog/showSaveDialog/showMessageBox` (extension-driven, **arbitrary items**), `clipboard.readText/writeText`, `shell.openExternal`, `app.getVersion/getPath/getAppPath`, `BrowserWindow.getAllWindows/fromWebContents` | Backs `vscode.window.show*`, `env.clipboard`, `env.openExternal`, `env.appRoot` for the extension host | sidecar (forks the host with Node IPC `serialization:'advanced'`, which Rust cannot speak) + RPCs to Rust for dialogs/clipboard/opener |
| `main/extensions/extensionsService.ts` (360) | `dialog.showMessageBox` ×4 (install/uninstall consent), `dialog.showOpenDialog` (VSIX), `net.fetch` (Open VSX), `fromWebContents`, broadcast | Install/uninstall, gallery | Rust (`reqwest`, `plugin-dialog`) |
| `main/extensions/webviewServer.ts` (36) | `protocol.handle('codexr-webview')`, `net.fetch(file://)`, privileges `standard, secure, supportFetchAPI, corsEnabled` | Each extension webview on its own origin `codexr-webview://<random id>/` | `register_asynchronous_uri_scheme_protocol`. **Per-webview origins break on Windows**: WebView2 custom schemes are mapped to `http://codexr-webview.localhost/…`, so the random id can only be a path, i.e. one shared origin for every extension webview. Alternative: a loopback HTTP server with `<id>.localhost:<port>` hosts (distinct origins) |

### 1.6 Preloads (renderer side)

| File | Electron API | What it does | Tauri 2 equivalent |
|---|---|---|---|
| `preload/index.ts` (364) | `contextBridge.exposeInMainWorld('codexr', frozen api)`, `ipcRenderer.invoke` ×207, `ipcRenderer.on/removeListener` (19 subscriptions over 33 event names) | Typed, frozen `window.codexr`, one member per allow-listed channel | Becomes a normal renderer module: `invoke('cmd', args)` from `@tauri-apps/api/core`, `listen`/`Channel`. No preload/isolation boundary exists in the same way: the guarantee moves to **capabilities** + Tauri's optional **isolation pattern** (an iframe that vets every IPC message) |
| `scenePreload/index.ts` (19) | `contextBridge.exposeInMainWorld('CodeXRHostBridge', {openInEditor})`, `ipcRenderer.send` | The scene's only bridge to the IDE | `WebviewBuilder::initialization_script` + one command allowed to that webview label and to `remote.urls: ["http://127.0.0.1:*/*", "http://localhost:*/*"]` in a capability |

### 1.7 Type-only imports (no runtime API)

`agentSessions/agentSessionsIpc.ts`, `agents/agentsIpc.ts`, `debug/debugHost.ts`, `lsp/lspHost.ts`, `lsp/lspIpc.ts`, `menuTemplate.ts`, `problems/functionMetricsService.ts`, `smoke.ts`, `smokeProgramInput.ts`, `tasks/taskHost.ts`, `workspace/searchService.ts`, and the tests `test/i18n.test.ts`, `test/ideBasics.test.ts`. They still matter: **`WebContents` (and its `.id`) is the per-window key across main** (`workspaceOf(event.sender)`, per-window maps in analysis, terminal, LSP, extension hosts, agents). In Tauri that key is the webview label; this is a cross-cutting refactor, not a rename.

### 1.8 Note on native dialogs

Electron's `showMessageBox` takes any number of buttons, `cancelId`, `defaultId`, `noLink`, `detail`. `plugin-dialog` offers Ok / OkCancel / YesNo / YesNoCancel (with custom labels), i.e. ≤ 3 buttons. Call sites with more: `git/gitIpc.ts:282` (remote list + Cancel), `analysis/sceneView.ts:109` (one button per screen/window), `extensionHostManager.ts:473` (extension `showInformationMessage(..., ...items)`), `menu.ts:42` (About with repair). The README's rule "questions a person must answer are native modal dialogs in the main process, never something the renderer can answer" means these should not become HTML modals in the main webview; options: a dedicated small Tauri window with no capabilities except "answer this dialog", or native per-OS code (`rfd` has the same 3-button limit).

---

## 2. Node-only capabilities beyond Electron, per subsystem

| Subsystem (lines) | Node capability | Port to Rust? | Crate / notes |
|---|---|---|---|
| **workspace** (1,497) | `fs`/`fs/promises` (read/write with mtime check, copy/move with limits, BOM), `fs.watch` non-recursive per folder (`watcher.ts:81`), breadth-first file index (50k), text search (regex, globs, binary sniff, 2 MB cap, 8 in parallel, streamed), `.gitignore` root rules | **Yes** | `tokio::fs`, `notify` (+ `notify-debouncer-full`), `ignore` (gitignore + walk), `grep-searcher`/`grep-regex` or `regex` + `globset`. JS-regex semantics (`$1`, `$<name>`, flags) differ from Rust `regex` (no look-around/backrefs): `fancy-regex`, or keep `shared/searchText.ts` semantics in the sidecar. Tests: `workspace*.test.ts`, `search.test.ts`, `watcher.test.ts`, `ignoreRules.test.ts` must be rewritten |
| **terminal** (764) | `node-pty` 1.2.0-beta.18 (native N-API), `execFile` (shell detection) | **Yes** | `portable-pty` (wezterm; ConPTY on Windows). Output to renderer via `Channel<Vec<u8>>` |
| **git** (1,446) + **worktrees** (939) + **checkpoints** (1,103) | `execFile('git')` without shell, env scrubbing (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, strip `ELECTRON_RUN_AS_NODE`), `fs.watch` on `.git` files, blame/status parsers | **Yes** | Keep the **git CLI** (`tokio::process::Command`) for parity with hooks, credential helpers, LFS; `gix`/`git2` only optional for status/read speed. `notify` for `.git` |
| **lsp** (1,359) | `spawn` + `vscode-jsonrpc/node` stream framing; `createRequire` to locate `typescript-language-server`/`typescript` | **Router yes, TS server no** | `lsp-types`, `async-lsp` or hand-written Content-Length framing on `tokio::process`. pyright/pylsp are found on PATH. **typescript-language-server is an npm package**: needs the Node sidecar runtime |
| **debug** (1,434) | `spawn` debugpy (Python) and `node --inspect-brk` on the user's Node; in-house DAP↔CDP adapter (`nodeAdapter.ts`, uses WebSocket to the inspector) | **Yes, medium effort** | `tokio`, `serde_json`, `tokio-tungstenite` for CDP. Or keep the Node adapter in the sidecar (it is a translator, not UI) |
| **tasks** (246) | `spawn` through profiles, problem matchers | **Yes** | `tokio::process`, `regex` |
| **settings / keybindings / trust / recent / log** (~700) | JSON-with-comments files (`jsonc-parser`) | **Yes** | `jsonc-parser` crate or `json5`/`serde_jsonrc`; **but** validation lives in `shared/settings.ts`/`shared/keybindings.ts` (pure TS used by the renderer too) → duplicate in Rust or generate from one schema |
| **updates** (127) | `net.fetch` | **Yes** | `reqwest` (rustls); note Electron `net` honoured OS proxy/PAC, `reqwest` only env proxies (`system-proxy` crate or `reqwest`'s system proxy support on Windows/macOS) |
| **extensions** (2,633 of 3,332, without the host manager) | `yauzl` (VSIX unzip with zip-slip/symlink/size checks), Open VSX `fetch` + SHA-256, `plist` parsing, manifest/contributions, store, run state, webview registry | **Yes** | `zip` (or `async_zip`), `sha2`, `reqwest`, `plist`, `serde`. Tests `extensions*.test.ts` to rewrite |
| **extensionHostManager** (699) + **extensionHost** (5,688) + compatProbe (245) | `fork` with Node IPC `serialization:'advanced'`, `node:module` `require('vscode')` interception, `fs.watch` recursive (`api.ts:654`), extensions' own `require` of npm deps | **No: must stay Node** | The host executes arbitrary VS Code extensions. The manager could move to Rust only if the host protocol changes from Node IPC to stdio NDJSON/JSON-RPC (structured-clone types like `Map`, `Uint8Array` would need explicit encoding) |
| **agents** (4,288) | Provider HTTP + SSE streaming (Anthropic, OpenAI, Gemini, retries), MCP client (stdio `spawn` incl. Windows `.cmd` handling, HTTP transport), tools (workspace, edit, command via node-pty, analysis queries), key vault, usage ledger | **Possible, large** | `reqwest` + `eventsource-stream`, `rmcp` (official Rust MCP SDK) client, `portable-pty`. But `agents/tools/analysisQueries.ts` is also compiled into the Node-run `codexrMcp` server and `providers/openai.ts` + `mcp/*` into `localAgent`: porting duplicates them. Recommended: **stay in the sidecar** for phase 1 |
| **agentSessions** (5,420) | `@agentclientprotocol/sdk` (ACP client over stdio NDJSON), `spawn` of agents, npm installs (`agentInstaller.ts`, runs `npm-cli.js` on the IDE's Node, reads the npm registry), agent terminals (`spawn`), session store, Claude login import, `@codexr/core/agent-flow` | **Stay Node (sidecar)** | A Rust ACP crate exists (`agent-client-protocol`), but the agents it talks to are npm packages that need Node, the installer is npm, and `agentFlowFeed` uses the shared core |
| **localAgent** (634) | ACP agent (`@agentclientprotocol/sdk` `agent()`), `@codexr/local-models` | Stay Node | Runs as a child; shares code with the VS Code extension's local models |
| **codexrMcp** (107) | `@modelcontextprotocol/sdk` stdio server, `zod` | Stay Node (or Rust `rmcp` server later) | Spawned by external agents; reuses `analysisQueries.ts` |
| **analysis / codexr / core / problems / python / dependencies** (3,411) | `@codexr/core`: HTTP/SSE analysis servers, `ws` collaboration room, Python venv creation and pip installs (`execFile` python), cloudflared download/verify/spawn, function metrics, scene refresh `fs.watch` | **Stay Node** | Shared with the VS Code plugin; porting would fork the core (explicitly not allowed) |
| `crypto` (17 imports), `os`, `path`, `url`, `readline`, `stream` | utilities | Yes where the module moves | `sha2`, `rand`, `uuid`, `dirs`, `std::path` |
| `child_process` totals | 14 import sites: extensionHostManager, compatProbe, debugHost, nodeAdapter, terminalHost, mcpTransports, languageServer, worktreeGit, agentInstaller, agentTerminals, acpConnection, checkpointStore, pythonEnvironment, gitRunner | — | — |
| `worker_threads`, `net`/`http` servers in IDE `src/` | none found (servers live in `@codexr/core`) | — | — |

---

## 3. The IPC surface

**Confirmed by importing `src/shared/api.ts` with Node's type stripping:**

- `IPC_CHANNELS`: **207** request/response channels (all `ipcRenderer.invoke` → `ipcMain.handle`), all prefixed `codexr:`. By area: agent-sessions 42, workspace 27, agents 27, extensions 22, git 19, analysis 13, debug 12, codexr 11, terminal 8, keybindings 5, settings 4, lsp 4, tasks 4, python 3, app 2, output 2, problems 2.
- `IPC_EVENTS`: **33** main→renderer event names (`webContents.send` → `ipcRenderer.on`), several of them high-frequency streams: terminal data/exit, search results (every 100 ms, up to 20k matches), agent chat deltas, agent session messages, output appended, debug events, extension host UI, LSP diagnostics, progress.
- One fire-and-forget renderer→main channel outside the list: `SCENE_OPEN_IN_EDITOR_CHANNEL` (`ipcRenderer.send` from the scene preload, `ipcMain.on` in `ipc.ts`).
- Contract is split across `shared/api.ts` (799), `agents.ts`, `agentSession.ts`, `git.ts`, `lsp.ts`, `tasks.ts`, `extensions.ts`, `debug.ts`, `codexr.ts`, spread into the two lists. Start-up check asserts every channel has a handler; `isTrustedIpcCall` checks `event.senderFrame.url` against trusted origins.
- Preload exposes a frozen object tree (`window.codexr.agents`, `.agentSessions`, `.git`, `.tasks`, `.debug`, `.lsp`, `.extensions`, `.host`, `.python`, `.codexr`, `.workspace`, …); 207 `ipcRenderer.invoke` call sites, a `subscribe()` helper that strips the Electron event.
- **No `MessagePort` / `MessageChannelMain` / `postMessage` to main** (grep: none in main/preload).
- **Binary transfer**: one channel, `workspace.readDocument` → `Uint8Array` up to **64 MB** (PDF viewer, `MAX_DOCUMENT_BYTES`). `readImage` returns a `data:` URL string (≤ 8 MB). Electron structured-clones these; Tauri JSON-serialises command results unless you return `tauri::ipc::Response` (raw bytes) — use that for `readDocument`, or serve PDFs through a custom protocol URL.
- Extension host ↔ main uses Node IPC with **`serialization: 'advanced'`** (structured clone), and `wire.ts` RPC over it.

**Mapping (inferred):** keep `CodeXRApi` and the renderer untouched by re-implementing the preload as a renderer module that calls `invoke(name, args)`; a generated table (from `IPC_CHANNELS`) routes each command either to a Rust handler or to the Node sidecar over JSON-RPC. Streams → `tauri::ipc::Channel<T>` (ordered, faster than global events). Type sharing Rust↔TS: `specta` + `tauri-specta` or `ts-rs`. The per-call frame check becomes Tauri **capabilities** (commands scoped to the main window label, the scene bridge scoped to the scene webview + loopback remote URLs).

---

## 4. Windows, webviews, protocols, permissions, XR, Chromium-only features

### 4.1 Windows and views

- **One `BrowserWindow` constructor** (`window.ts`); the design is "one folder per window" and keys everything by `WebContents`, but only `openMainWindow` creates windows (start-up and macOS `activate`). Tauri: `WebviewWindow` per window; fine.
- **`WebContentsView`** for the scene (one per window), sized every frame while dragging sashes. Tauri multi-webview (`Window::add_child`) is behind the **`unstable`** feature flag in Tauri 2; z-order, focus, resize jank and hide/show must be verified per OS. Known (inferred) issue: native child webviews over a page hide HTML toasts, exactly as now (the README already handles this).
- **Extension webviews** are `<iframe>`s (not Electron views) on `codexr-webview://<id>/`, sandboxed, no preload, frame-src in CSP. Under Tauri they stay iframes; the origin-per-webview problem on Windows is in §1.5. **Verify** that `__TAURI_INTERNALS__`/IPC is not reachable from those iframes (Tauri injects into the main frame by default; check the IPC origin checks on all three OSes).
- **No `desktopCapturer` use besides the scene screen share**; no `Tray`, no `globalShortcut`, no `Notification` (toasts are HTML), no `powerMonitor`, no `crashReporter`, no `autoUpdater`, no `screen`, no `webFrame`, no `utilityProcess` (grep confirmed).

### 4.2 Custom protocols

| Scheme | Purpose | Tauri risk |
|---|---|---|
| `codexr://app/` | Renderer + CSP + `nosniff`; path traversal tests (`assetPath.test.ts`) | Fine via asset protocol/custom scheme; origin becomes `http://codexr.localhost` on Windows: `security.ts` `APP_ORIGIN`/`trustedOrigins` and the CSP builder become per-OS |
| `codexr-webview://<random>/` | One origin per extension webview, CORS enabled | **Windows cannot keep per-id origins** (see §1.5) |
| `https` interception in session `codexr-scene` | Vendored CDN libraries for offline scenes | **Not possible** in Tauri/WKWebView/WebKitGTK; requires a core/template change (IDE-hosted mode) |
| `codexr-file:` | LSP document URIs, not a browser protocol | n/a |

There is **no OS-level protocol registration (deep link)** and **no file associations** in `electron-builder.config.cjs` (confirmed), so `plugin-deep-link` is not needed for parity.

### 4.3 CSP / session / permissions

- CSP (`security.ts buildContentSecurityPolicy`): `default-src 'none'`, scripts from self, `'wasm-unsafe-eval'` (vscode-oniguruma), `style-src 'unsafe-inline'` (Monaco), `img-src 'self' data:`, `frame-src codexr-webview:`. Tauri's `app.security.csp` rewrites the CSP (adds nonces/hashes and `ipc:`/`http://ipc.localhost` to `connect-src`); `'unsafe-inline'` styles plus Tauri's injected nonces can conflict (a nonce in `style-src` disables `'unsafe-inline'` in CSP3) → set `dangerousDisableAssetCspModification: ["style-src"]` (**verify**).
- All permissions denied by default, XR granted for 15 s to one scene origin: no portable Tauri API (platform code per webview).
- Screen share request handler: no Tauri API (see §1.3).

### 4.4 WebXR / Enter XR (#19)

Current state (README support matrix, confirmed): Windows untested ("tried if Chromium reports `immersive-vr`"), macOS and Linux **already unsupported** (`isSessionSupported('immersive-vr')` false on Electron 45/Linux). The working XR paths are **Open in browser** and **On a headset** (Cloudflare invitation link + QR) — neither depends on Electron.

Under Tauri (inferred / verify):
- **WebView2**: it is Chromium, but WebXR immersive sessions in WebView2 are not a documented, supported feature; treat as unsupported until tested with an OpenXR runtime.
- **WKWebView (macOS)**: no WebXR.
- **WebKitGTK**: WebXR exists only as experimental OpenXR work (mostly WPE); treat as unsupported.
- `executeJavaScript(…, userGesture=true)` (how the header's Enter XR calls `scene.enterVR()`) has no Tauri equivalent; `Webview::eval` neither returns a value nor grants transient activation.
- Net effect: in-IDE immersive XR on Windows (unverified today) is lost; the README matrix's other rows are unchanged. This is precisely ADR 0001's stated reason against Tauri; the new ADR must accept it.

### 4.5 Web platform features the renderer and scenes depend on

Renderer (confirmed by grep in `src/renderer`):
- Vite build target `chrome140` (`viteConfigs.mjs` rendererConfig) → must become a WebKit-compatible target (e.g. `safari16`/`es2022`); Vite only lowers syntax, not APIs.
- Web Workers via Vite `?worker`: Monaco (editor/json/css/html/ts workers) and pdf.js worker. Work in all three webviews; under a custom scheme on WebKitGTK/WKWebView module workers from custom protocols need **verify**.
- WebAssembly (`vscode-oniguruma`, fetched from own origin; `'wasm-unsafe-eval'`).
- `navigator.clipboard.writeText` in `agents/agentsView.ts:45` and `main.ts:1255` (despite the README's "renderer has no clipboard permission"); WebKit requires a user gesture → route through the clipboard command.
- CSS: `field-sizing` (`agentFirst.css:200`, not supported by WebKit stable → textarea autogrow needs a JS fallback), `:has()` (3 files), `@container` (1), `color-mix()` (3), `inert` (1): supported by Safari 16.4+/17 and recent WebKitGTK (2.42+); old LTS distros' WebKitGTK may lag.
- `ResizeObserver` (8), `IntersectionObserver` (1), `localStorage` (5: layout sizes, tab sessions per folder): **existing localStorage lives in Chromium's LevelDB under the Electron user-data folder and will not carry over**; the new origin also differs per OS.
- pdf.js 6.x targets modern engines; **verify** on the oldest WebKitGTK/WKWebView supported.
- Keyboard: physical-key matching (`event.code`), chords, capture-phase listener; WebKitGTK/WKWebView generally fine, but menu accelerators and webview key handling differ (macOS: Cmd keys reach the menu first; Linux muda menus) → re-audit `docs/ide/keybindings.md`.
- Drag and drop: tabs and explorer use HTML5 DnD; Tauri's window-level file-drop handling intercepts DnD on Windows unless `dragDropEnabled: false` (**must set**).

Scene (A-Frame 1.7.1 + BabiaXR, templates in the extension; confirmed by grep in `templates/`):
- WebGL (A-Frame/three.js; WebGL2 preferred), `OffscreenCanvas` (1 file), `WebSocket` (8, collaboration), `EventSource` (1, SSE live reload), `RTCPeerConnection` (2, virtual screen WebRTC), `getDisplayMedia` (1, virtual screen share), `AudioContext` (2).
- Risk on **WebKitGTK**: WebGL depends on hardware acceleration/DMABUF; known blank or black webviews on NVIDIA/older Mesa/VMs (workarounds like `WEBKIT_DISABLE_DMABUF_RENDERER=1`/`WEBKIT_DISABLE_COMPOSITING_MODE=1`) — the scene is the product's core, so this is the biggest Linux risk. WebRTC in WebKitGTK depends on the distro build (GStreamer webrtc), `getDisplayMedia` on the portal.
- Risk on **WKWebView**: WebGL2 fine; `getDisplayMedia`/WebRTC in an embedded WKWebView need entitlements and recent macOS (**verify**).
- **WebView2**: Chromium; lowest risk for the scene.
- No `SharedArrayBuffer`, no `requestIdleCallback`, no File System Access API found in renderer or templates.

---

## 5. Electron-specific build, packaging, test and CI pieces

| Piece | Where | Electron-specific part | Tauri replacement |
|---|---|---|---|
| Packaging | `apps/ide/electron-builder.config.cjs` | electron-builder: `appId org.codexr.ide`, `productName "Code-XR IDE"`, `executableName code-xr-ide`, asar + `asarUnpack` (node-pty, typescript-language-server, typescript, `out/extensionHost`), `extraResources` (Python backend `dist/code_analysis`, `templates`, `examples`, icons/avatars, vendored scene libraries, licences), Linux AppImage + deb, Windows NSIS (per-user, choose dir), macOS dmg ad-hoc signed (`identity: '-'`), `publish: null`, `npmRebuild:false` | `tauri.conf.json` `bundle`: `identifier`, `resources` (same extra resources + the Node sidecar's JS bundles + `node_modules` for typescript-language-server/typescript), `externalBin` (Node runtime per target triple), targets `appimage`, `deb`, `nsis`, `dmg`; macOS ad-hoc signing (`signingIdentity: "-"`). Windows also needs the **WebView2 runtime** install mode (`webviewInstallMode`). Linux `.deb` must depend on `libwebkit2gtk-4.1-0` |
| npm scripts | `apps/ide/package.json` | `dist` runs electron-builder; `start`/`smoke` spawn Electron; devDeps `electron`, `electron-builder`; `main: out/main/index.cjs` | `tauri build` / `tauri dev` via `@tauri-apps/cli`; `src-tauri/` Cargo crate; `cargo test`, `cargo clippy` in the gate |
| Vite targets | `scripts/viteConfigs.mjs` | Builds main/preload/scenePreload as CJS for Electron (`electron` external), renderer `target: chrome140`; codexrMcp/extensionHost/localAgent as CJS for `ELECTRON_RUN_AS_NODE` | Renderer: WebKit target; preload disappears; main → Node sidecar bundle (CJS/ESM for plain Node) |
| Launch helpers | `scripts/electronBinary.mjs` (22), `dev.mjs` (73: restarts Electron on main rebuild), `start.mjs` (10), `smoke.mjs` (45) | Spawn the Electron binary, `--no-sandbox` when root | `tauri dev` (Rust rebuild + `devUrl`), sidecar watch mode |
| Smoke | `src/main/smoke.ts` (616), `smokeProgramInput.ts` (75), `scripts/smoke.mjs`, `--codexr-smoke` flag | Runs inside Electron main with `executeJavaScript`; checks sandbox/`require`/`process`, CSP `eval`, navigation + `window.open` blocks, frozen API, terminal echo, icons, trust | Rebuild as a `#[cfg]`/flag-driven in-app smoke with eval + IPC round-trips, or WebDriver via `tauri-driver` (Windows + Linux only; **no macOS WebDriver for WKWebView**) |
| VSIX-in-IDE E2E | `scripts/vsixE2e.mjs` (96) | Playwright `_electron.launch` | Playwright cannot drive Tauri. `tauri-driver` + WebdriverIO, or a CDP connection to WebView2 (`--remote-debugging-port` via `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, Windows only) |
| Compat probe | `scripts/extensionCompat.mjs`, `main/extensions/compatProbe.ts` | forks host with Electron Node | Run with the Node sidecar binary |
| Unit tests | `apps/ide/test/` — 91 files, 16,314 lines, `node:test` over `.ts` | Mostly pure TS logic of main/shared/renderer; `agentLoginImport`, `agentSessions`, `codexrMcp` tests encode Electron exec paths | Logic that moves to Rust needs Rust tests (security-critical ones first: `workspacePath`, `assetPath`, `security`, `extensions` zip-slip, `lsp`, `trust`, `terminal`); sidecar tests stay |
| CI gate | `.github/workflows/ci.yml` env `ELECTRON_SKIP_BINARY_DOWNLOAD: '1'` | — | Add Rust toolchain + `cargo` caching; Linux runner needs `libwebkit2gtk-4.1-dev`, `libsoup-3.0-dev`, `librsvg2-dev`, etc. |
| CI `ide-smoke` | `ci.yml:139-185`, matrix Windows/Ubuntu/macOS | `ELECTRON_SKIP_BINARY_DOWNLOAD: '0'`, AppArmor `kernel.apparmor_restrict_unprivileged_userns=0` for Chromium's sandbox, `xvfb-run -a npm run ide:smoke` | `xvfb-run` stays for WebKitGTK; AppArmor step goes; macOS smoke can no longer use WebDriver |
| CI `vsix-in-ide` | `ci.yml:255-292` | `xvfb-run -a node apps/ide/scripts/vsixE2e.mjs` (Playwright `_electron`) | WebDriver-based rewrite |
| CI `extensions-compat` | `ci.yml:294-336` | host on Electron Node | sidecar Node |
| CI `package` | `ci.yml:214` (windows-latest) | (packages the extension; check if it builds the IDE) | — |
| Release | `.github/workflows/ide-release.yml` | `npm run dist` with electron-builder on 3 OSes, `CSC_IDENTITY_AUTO_DISCOVERY: 'false'`, uploads `*.AppImage *.deb *.exe *.dmg`, draft release on `ide-vX.Y.Z` | `tauri-apps/tauri-action` or `npm run tauri build`; artifact globs move to `src-tauri/target/release/bundle/**`; macOS universal/arm64 target choice |
| Auto-updater | none (`publish: null`; opt-in "Check for Updates…" reads GitHub API) | — | Keep as-is with `reqwest`; do not add `plugin-updater` (project rule) |
| Icons | `build-resources/icon.png` (512×512), runtime icon from extension resources | electron-builder derives .ico/.icns | `tauri icon build-resources/icon.png` generates the set |
| File associations / protocol registration | none | — | none needed |
| Signing | unsigned (Windows), ad-hoc (macOS) | `identity: '-'` | Same in Tauri config |
| Docs that name Electron | `apps/ide/README.md` (whole security baseline is Electron's checklist), ADR 0001/0002, `docs/ide/*.md` (extensions 3, keybindings 3, localization 3, vscode-api-inventory 4, visual-audit 2, ai-ide-market-study 2, feature-audit 1, local-models 1 mentions), root `CLAUDE.md` row for `apps/ide/` ("Electron + Monaco") | — | Rewrite; per the repo's rule, record inconsistencies rather than silently deleting docs |

---

## 6. Size table (lines, `wc -l` of `.ts`/`.css`/`.html`, confirmed)

IDE source total ≈ 79.7k lines (+16.3k tests). Classification of main-process code is my recommendation (inferred).

| Subsystem | Lines | Renderer / web (stays) | Main-process Node → port to Rust | Must stay Node (sidecar) | Notes |
|---|---:|---:|---:|---:|---|
| `src/renderer` | 35,475 | 35,475 | | | Unchanged except preload replacement, build target, clipboard, CSS fallbacks |
| `src/shared` | 9,119 | 9,119 | (partial duplication) | (used by sidecar) | Types + pure logic (`keybindings`, `settings`, `searchText`, `whenClause`, `lineDiff`, i18n). Logic used by ported Rust modules must be duplicated or generated |
| App shell: `index`, `ipc`, `window`, `menu`, `menuTemplate`, `hardening`, `security`, `appProtocol`, `assetPath`, `appIcon`, `displayLanguage`, `closePrompt`, `unsavedGuard`, `log`, `recentFolders` | 1,631 | | 1,631 | | Becomes `src-tauri` + capabilities |
| Smoke (`smoke.ts`, `smokeProgramInput.ts`) | 691 | | 691 (rewrite) | | Plus `scripts/*` 569 lines |
| `main/workspace` | 1,497 | | 1,497 | | notify, ignore, grep |
| `main/git` + `worktrees` + `checkpoints` | 3,488 | | 3,488 | | git CLI from Rust |
| `main/terminal` | 764 | | 764 | | portable-pty |
| `main/lsp` | 1,359 | | 1,359 | (TS server binary) | typescript-language-server runs on sidecar Node |
| `main/debug` | 1,434 | | 1,434 | | or keep Node adapter in sidecar |
| `main/tasks`, `settings`, `trust`, `outputPanel`, `updates` | 871 | | 871 | | |
| `main/extensions` without host manager | 2,633 | | 2,633 | | zip, reqwest, plist, custom schemes |
| `main/extensions/extensionHostManager.ts` | 699 | | | 699 | Node IPC `advanced` serialization |
| `main/agents` | 4,288 | | (possible later) | 4,288 | Shares code with `codexrMcp`/`localAgent` |
| `main/agentSessions` | 5,420 | | | 5,420 | ACP SDK, npm installer, core agent-flow |
| `main/analysis`, `codexr`, `core`, `problems`, `python`, `dependencies` | 3,411 | | | 3,411 | Wraps `@codexr/core`; Electron calls become RPCs to Rust |
| `src/extensionHost` | 5,688 | | | 5,688 | Runs VS Code extensions |
| `src/localAgent` | 634 | | | 634 | ACP agent child |
| `src/codexrMcp` | 107 | | | 107 | MCP server child |
| `src/preload` | 364 | 364 (as an invoke wrapper module) | | | `contextBridge` disappears |
| `src/scenePreload` | 19 | 19 (initialization script) | | | |
| **Totals (IDE `src/`)** | **79,690** | **44,977** | **≈14,370** | **≈20,247** | main = 28,218 lines: ≈14.4k to Rust, ≈13.8k stay in the Node sidecar |
| Shared, outside the IDE: `@codexr/core` | 40,602 | | | 40,602 | Must stay shared with the plugin |
| Shared, outside the IDE: `packages/local-models` | 709 | | | 709 | |
| Tests `apps/ide/test` | 16,314 | | (rewrite for ported modules) | | 91 files |

Rough reading: about 56% of the IDE's own code is web and stays; about 18% is main-process Node code that can move to Rust; about 25% (plus the 41k-line shared core) has to keep running on Node.

---

## 7. Risk register (summary)

1. **ADR 0001 explicitly rejected Tauri for WebXR**; a new ADR is required. In-IDE immersive XR on Windows (currently unverified) is lost; Enter XR's simulated user gesture has no Tauri equivalent.
2. **A Node runtime must ship anyway** (extension host, TS language server, ACP agents + npm installer, MCP server, local agent, shared core). Size win is smaller than typical Tauri numbers.
3. **Scene offline libraries** rely on intercepting `https` in the scene session: impossible in WKWebView/WebKitGTK; needs a core/template change behind an IDE-host option.
4. **Linux WebKitGTK WebGL/WebRTC/getDisplayMedia** stability for A-Frame scenes and the virtual screen.
5. **Per-extension-webview origins** cannot be kept with custom schemes on Windows (WebView2 maps to `http://<scheme>.localhost`).
6. **Multi-webview (scene beside the editor) is an `unstable` Tauri 2 feature.**
7. **Permissions, request filtering, screen-capture picking** have no Tauri API; per-OS native code (three implementations).
8. **Native dialogs with > 3 buttons** (extension messages, git remote picker, screen picker, About) and the "only main answers consent" rule.
9. **Data migration**: user-data folder name (`code-xr-ide` vs identifier), renderer `localStorage` (layout, tab sessions), and **`safeStorage` ciphertexts** (API keys, extension secrets) not readable by `keyring`.
10. **Security baseline rewrite**: the README's whole table is Electron's checklist; equivalents are capabilities, isolation pattern, CSP config, navigation handlers. Every unit test in `security.test.ts`, `assetPath.test.ts`, `extensionWebviews.test.ts` needs a Rust/Tauri counterpart.
11. **E2E tooling**: Playwright `_electron` and the in-main smoke go; `tauri-driver` has no macOS support.
12. **Dual implementation drift** for `shared/` pure logic if both Rust and TS need it (settings schema, keybindings, search semantics with JS regex).
