# IDE on Tauri (epic #477): manual test guide

The Code-XR IDE now runs on Tauri 2 (a Rust core and one Node sidecar) instead of Electron. CI runs the smoke probes, the Code-XR extension from its `.vsix`, the compatibility probe and the installed builds on Linux and Windows (`ide-tauri.yml`) and on macOS after each merge (`macos.yml`), and the benchmark against the last Electron build (`ide-bench.yml`). What CI cannot judge is how the app feels on a real machine, your real profile and your own accounts. Each row names the story it closes; when all rows of a story pass, move its card to **Done**. The numbers are in `tauri-migration.md`, section 19.

## Before you start

1. Close any Code-XR IDE you have open.
2. Install the new build: the Windows installer is in the `code-xr-ide-Windows` artifact of the latest "IDE on Tauri" run on the branch (on Linux the `.deb`; on macOS the `.dmg`, from the "macOS" run). Do not uninstall the Electron build first: test 1.2 checks that your data moves over.
3. Use a small project of your own that is a git repository.

## 1. Install and first start

| # | Story | Steps | Expected |
|---|---|---|---|
| 1.1 | #490 | Run the installer. | It is about 35 MB on Windows (the Electron one was 129 MB). It installs without asking for Node or WebView2 (WebView2 is part of Windows 10/11). A Start menu entry "Code-XR IDE" appears. |
| 1.2 | #488 | Start the IDE for the first time. | Your theme, settings, keybindings, recent folders, extensions, agents and saved agent keys are there; the layout and the last folder's open tabs come back. Only if a saved key cannot be read (another machine, a refused keyring) one message lists the keys to enter again. The zoom level is not carried over. |
| 1.3 | #480 | Start it a second time while it is open, from the Start menu. | No second app: the existing window comes to the front. |
| 1.4 | #487 | Help > About. | Shows the version, Tauri's version and the system webview's version; the dialog's buttons work. |

## 2. Workbench

| # | Story | Steps | Expected |
|---|---|---|---|
| 2.1 | #485 | Open your project. Create, rename and delete a file in the explorer; change a file outside the IDE. | The explorer follows every change at once; a deleted file goes to the Recycle Bin. |
| 2.2 | #485 | Ctrl+Shift+F, search a word; Ctrl+P, type part of a file name. | Results appear quickly and skip ignored folders (`node_modules`, `.git`). |
| 2.3 | #482 | Open a TypeScript or Python file; hover a symbol, go to its definition, break the syntax. | Hover, go to definition and red squiggles work, as before. |
| 2.4 | #485 | Open a terminal (Ctrl+`), type a command, resize the panel, open a second terminal. | Typing appears instantly and in order; colours and resizing are right; each terminal is independent. |
| 2.5 | #486 | Source Control: stage a change, commit, look at the diff; start a debug session on a small script. | Same behaviour as the Electron build. |
| 2.6 | #487 | Change the theme from dark to light and back; use the menus (File, Edit, View...) and a dialog with several buttons (close an unsaved file). | The whole window, menus included, follows the theme; Markdown preview follows it too. The dialog shows every button and does what each says. |
| 2.7 | #487 | Copy text from the editor to another app and back; open a PDF and an image. | Clipboard works both ways; PDF and image viewers show the file. |

## 3. Code-XR, agents and extensions

| # | Story | Steps | Expected |
|---|---|---|---|
| 3.1 | #483 | Run a Code-XR analysis of your project and open its scene in the right column. | The XR scene renders and is interactive; **Enter XR** opens it in a browser or headset (immersive mode inside the window is not offered any more). |
| 3.2 | #482 | Open a Claude Code chat and ask something small about the project. | The agent answers and edits as before; the same session is visible from Claude Code. |
| 3.3 | #484 | Install an extension from a `.vsix` (Extensions view) that has a webview, for example the Code-XR extension. | It installs, activates and its panel shows. |
| 3.4 | #489 | Leave the IDE open and idle for a few minutes with a terminal open. | No fan or CPU activity from it (Task Manager: a few % at most). |
| 3.5 | #631 | In a Git project with some history, open the Code-XR view, pick **Code forecast** in the scene's Analysis list; then Dependency graph (turn on Smells in its panel), then Project evolution; in the scene press `/` and type `show the code forecast`. | The forecast city with its weather and panel appears; the smells overlay marks cycles and hubs; the evolution timeline shows anomaly markers; the typed box (no microphone in the IDE's webview) switches back to the forecast. See `docs/ide/night-features-parity.md`. |
| 3.6 | #641 | In the same project, open a file the analysis flags (a module in a dependency cycle, for example), with the scene on **Code forecast**. Click the lens on line 1; pick **Show in XR**; click the lens again and pick **Ask agent about this risk**. Then in a chat ask "Before editing that file, ask Code-XR for its risk". | Line 1 shows `… risk · <weather> · … · why?`; the quick input lists the reasons, the precautions, Show in XR and Ask agent; Show in XR focuses the file in the forecast city; Ask agent leaves the briefing in the chat composer, unsent; the agent calls `get_file_risk` (Code-XR MCP tools now include `get_forecast`, `get_architecture_smells`, `get_evolution_anomalies`, `get_file_risk`). See `docs/editor/risk-lens.md` and `docs/agents/code-xr-mcp.md` ("The IDE"). |
| 3.7 | #633 | In a Git project with some history, open a chat, ask the agent to edit one of the files the Code forecast flags as a storm, then press **Watch in XR** in the chat. | Agent Flow opens with clouds and rain over the flagged buildings; on the edit step lightning strikes the file, a **Risky edit** card shows over it and the controller's Forecast line counts the storm file written; with the Director on (`C`) the edit is a close-up. See `docs/agent-flow/forecast-weather.md`. |
| 3.8 | #640 | In the same project, with the scene on **Code forecast**, press **Layer → Knowledge** on its panel; hover a building; then in a chat ask "Who knows this code? Ask Code-XR". | The city turns to owner colours with a legend in initials, grey ghosts for orphaned files and a truck-factor banner; the hover card lists owners and shares; the agent calls `get_knowledge` (truck factor, owners, orphaned files, no e-mails). See `docs/forecast/README.md` (Knowledge layer). |
| 3.9 | #646 | In the same project, with the scene's Dependency graph and Code forecast opened once, run **Code-XR: Project Briefing** from the command palette. On the first item press **Show in XR**, then **Ask agent**; switch the Color Theme and come back to the tab. | A tab shows "N things need attention today", the source cards and the ranked items; Show in XR moves the scene to the file (status: "Showing … in the XR scene."); Ask agent leaves the item in a chat composer, unsent; the page follows the IDE's colours in both themes. See `docs/ide/project-briefing.md`. |
| 3.10 | #635 | In the same project, open a file and run **Code-XR: Reveal Active File in XR Scene** with the scene on the classic analysis, then on the Dependency graph; with the scene on the graph, click the risk lens on line 1 of a flagged file and pick **Show in XR**; press `W` or drag in the scene during a flight. | The scene's camera flies smoothly to the file's element / node and stops framing it (with the reveal cone); Show in XR switches to the Code forecast and, once the city is drawn, flies to the building; a key or a drag takes the camera back at once, without a jump. In a headset nothing flies (the mark alone stays). See `docs/xr/fly-to.md` ("The IDE"). |
| 3.11 | #646 #651 | In the same project, with the scene on **Code forecast** and the Dependency graph opened once, run **Code-XR: Project Briefing**. On the "Dependency cycle" card press **Show in XR**; then on the first file card press **Show in XR**; in the scene open the forecast's **Knowledge** layer, use "reset view" (voice) or walk back, and click a few buildings. | The cycle card switches the scene pane to the Dependency graph and the camera flies to the cycle's first file (status: "Showing … in the XR scene."); the file card switches back to the Code forecast; in Knowledge the pinned file card sits beside the "Truck factor" banner, never over it, also right after a fly, very close to the city (where, with no clear spot in sight, the banner's text steps back instead). See `docs/ide/project-briefing.md`. |
| 3.12 | #646 #654 | Set **Display Language** to Español and reload. In the same project, open the scene's **Code forecast** once, then run **Informe del proyecto** and press **Recorrido en XR**; afterwards switch the scene to the project evolution. | The tab is titled "Informe del proyecto" and the page is in Spanish; Recorrido en XR shows "Empieza el recorrido del informe en la escena XR." and the scene pane flies from stop to stop with a caption card (in the pane's page language, English on an English system); the forecast panel shows the Health card; the evolution HUD shows the health strip. See `docs/ide/project-briefing.md`. |

## 4. Close

| # | Story | Steps | Expected |
|---|---|---|---|
| 4.1 | #490 | Close the IDE, open it again. | It comes back with the same folder, tabs and layout. |
| 4.2 | #491 | Settings > Apps: look for an "Electron" entry or process while the IDE runs (Task Manager, details). | No Electron anywhere; the processes are `codexr-ide`, `node` and `msedgewebview2`. |
| 4.3 | #490 | Uninstall from Settings > Apps. | It uninstalls cleanly; your data stays in your profile for a later install. |
