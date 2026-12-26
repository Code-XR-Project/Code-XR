# Before and after: is anything lost?

Independent comparison of the second cleanup (epic #1239). The reports of the six parts were treated as claims to check, not as evidence.

- **Before**: `c12b9c8a3`. **After**: `251e15421` (branch `claude/project-thread-7njuie`).
- Both versions were built and packaged (VSIX, plugin for Claude Code, Codex and Gemini, release build of the IDE) and used side by side on Linux, 23 and 24 December 2026.

## Result

**No regression was found.** Every difference is either a bug that the cleanup fixed or something that a person cannot notice.

| Differences | Count |
|---|---|
| Fixed bugs | 30, listed below |
| Harmless | 11 |
| Regressions | 0 |

Section [Notes](#notes) has three small remarks; none was caused by the cleanup's product code.

## What was compared, and what came out

| Area | How | Outcome |
|---|---|---|
| What the extension offers | Manifest, activation, every command, view, tree row and click, run on both VSIX with a recorder in place of VS Code | 122 commands, 30 settings, views, menus and AI tools are the same. The only differences are fixed bugs |
| What `/code-xr` offers | Both packaged plugins: every command, every setting with several values, sharing, the terminal program, every MCP tool with none, all and wrong arguments | Same answers, apart from process numbers and random keys. One fixed bug |
| What the IDE offers | List of its channels, events, settings, defaults, shortcuts and translations | Same |
| Python analysis | 295 runs over the language corpus, 590 result files | 0 files differ |
| What is written to disk | Every file generated for the same project by each kind of analysis | Same number and content, apart from the scene's own JavaScript and CSS, which were rewritten |
| What is served | 975 requests and the posts of the scene | Same |
| Scenes in a browser | Project, folder, file, DOM and Agent Flow: elements, about 40 clicks each, saving the file while it is open, screenshots | Same elements, same reactions, 0 different pixels in the still scenes |
| Analysis modes with two people | Dependency graph, historical comparison, project evolution (with its movie) and drill-down, one person acting and the other following | Same |
| LivePanel, file and folder | Browser, screenshots | Same pixels; the folder's file names are no longer dead links (fixed bug) |
| Sharing | A second computer on the network and an internet guest: pairing page, wrong and right code, shared changes, chat, removing a guest, closing | Same, and guests now get the goodbye page however the server stops (fixed bug) |
| The functions themselves | The same random and hand-picked arguments to every exported function: 1,206 of the core (175,600 calls) and 776 of the IDE (93,000 calls) | No unexplained difference |
| Old tests on the new code | The tests of the before, run against the after | See below |
| New tests on the old code | The tests named after a fixed bug, run against the before | They fail there: the bugs were real |
| IDE and Agent Flow acceptance | The 74 scenarios on both release builds | 52 pass whole in both, 22 have a failing check in both |

## Every difference found

### Fixed bugs

"Seen" means that the difference was seen by using both versions. "Test" means that the new test fails on the before and passes on the after.

| Id | Before | After | Checked |
|---|---|---|---|
| SRV-5 | Guests of a shared scene were cut off when its server stopped | They get the goodbye page first; stopping a shared server takes about a quarter of a second more | Test; seen in the plugin |
| SRV-8 | **Configure**, for the certificates, said "updated" and changed nothing | It asks and saves | Seen, test |
| SRV-11 | The link of a server whose own certificate failed said "own certificate" | It says that it is a generated one | Test |
| SRV-15 | Answering `y` to `codexr setup` counted as no | The environment is created | Seen in a real terminal |
| AI-1, AI-24 | Two settings changed at once could lose one; a damaged scene record was not safe to read | Both are safe | Test; the half-written record, read in the code |
| AI-2 to AI-5 | `claude.cmd` in a folder with a space; letters broken between two reads; review guidelines and accents; empty `CLAUDE_CONFIG_DIR` | All work | Test |
| ANA-B2, B3, B4, B10 | Analysis settings: a delay turned auto-analysis on, the first click after a reset did nothing, a reset missed the secondary sort, 0 ms waited 3 s | All work | Test; B4 also seen |
| No number | A setting that could not be saved said nothing; a reset that failed said it twice | One message | Test |
| ANA-B5, B7, B12 | Failures hidden behind "exit code 1", reported twice or as a success | The reason, once | Test |
| ANA-B6 | Refresh Examples did not refresh | It does | Seen |
| ANA-B9 | Two folder scenes launched at once shared one temporary folder | Each has its own | Read in the code: the new test cannot load on the before |
| ANA-B13, B14 | Names with `$` changed; pip warnings listed as packages | Both right | Test |
| XR-B1 | File names in the folder LivePanel looked like links and opened nothing | Plain text | Seen |
| XR-B2 | Each save of a DOM scene left two more copies on the page (19, 21, 23 elements) | None (17, 17, 17) | Seen, test |
| XR-B3 | "Open in Browser" failed after a preview that did not load | It works | Test |
| XR-B4 | Leaving the video call kept its greeting listener | It is released | Test |
| IDE-B1, B2 | Configuration files of the IDE: a comma lost inside a text, a comment after the last comma not accepted | Both read well | Seen in the calls to each function |
| IDE-B3 | Some errors started with "Error invoking remote method ..." | Only the reason | Seen in the calls to each function |

### Harmless

| Difference | Why it does not matter |
|---|---|
| Files inside the VSIX and the plugins: several files became folders of parts, two style sheets became one, Python coordinators joined `main.py` | Same content served and run; the VSIX is 5 KB smaller |
| The extension's manifest has `node-pty` as a development dependency | It is not shipped |
| The folder LivePanel page is 1.3 KB smaller | Its script moved to a file |
| A `git` command that takes too long says after how many seconds | Clearer text, same moment |
| The page for a wrong invitation also escapes `'` | Shown the same |
| Members of `window` nobody used are gone (`pausedModes`, `removeMode`, `getSharedScreenState`) | No caller in the scene, the extension, the plugin or the IDE |
| Active Analyses no longer has names for seven kinds of analysis from old versions | Nothing creates them |
| Two functions raise another error if the folder is not a text | No caller can do it |
| Functions and exports nobody used are gone; the IDE's Node versions of terminal, search and file watching are gone | The Rust core already did that work, and its tests took their cases (145 to 158) |
| Agent Flow: tiny differences of timing in animations | Also between two runs of the same version |
| The IDE's "timing tests" scenario no longer names the watcher | Its tests moved to Rust |

### Regressions

None found.

## Tests across versions

| Run | Result |
|---|---|
| Extension's own tests, after | 2,722 pass |
| IDE's own tests, after | 1,874 pass, 1 skipped |
| Agent Kit's own tests, after | 135 pass, 3 skipped (they need a browser path or a Python environment that this run did not give; the same things were tried by hand) |
| Before's extension tests on the after's code | 2,314 pass, 192 fail |
| Before's IDE tests on the after's code | 1,585 pass, 44 fail |

The failures were read in full. They are tests that load a file or call an internal function that moved or was removed, that look for a line of source in the file where it used to be, or that check a list of shipped files. The ones that looked like behaviour were followed one by one:

- **Live refresh of a scene** (5 tests): the old test page does not load the scene's common code, which now does the refresh. The real pages refresh the same, and the new version of the tests passes.
- **Links for the network** (3): the internal call takes its addresses in another form.
- **Stop and Stop all** (2): the share is ended by the server itself, no longer by the menu (SRV-5).
- **Active Analyses and session records** (4): names of kinds, and two fields nobody read.
- **Deadlines of a launch** (9) and one of remote access: they also fail on the before with the same command, because they need the project's own runner.

## Paused features

Code Forecast, Alternative futures, briefing, file risk and Ask This File are still in the code. The switch that pauses them is identical and all their test files are unchanged and pass. Only the two small files that loaded the scenes of Forecast and Futures are gone: each is now a row in `sceneAssets.ts`.

## Acceptance scenarios

The 74 scenarios (11 of Agent Flow, 63 of the IDE) ran on the two release builds with a clean profile each.

- **The same 22 IDE scenarios have a failing check in both versions**, with the same checks passing and failing: `accented-text`, `agent-chat-attention`, `agent-chat-view`, `agent-context`, `ai-ide-trends`, `alternative-futures`, `alternative-futures-xr`, `ask-file`, `briefing-modes`, `briefing-tour`, `city-climate`, `flow-forecast`, `fly-to`, `morning-chat-sync`, `night-features`, `project-briefing`, `tauri-probes`, `tauri-sidecar-services`, `tauri-startup`, `tauri-workspace`, `team-ghosts`, `workbench-preferences`. Most ask for a paused feature; others need the Claude program or an old Electron build.
- Three gave another result the first time and were repeated on both:
  - `agent-chat-review`: failed once on the before, and passes on both.
  - `fly-to`, one check of the camera: passes and fails on both, one time in three (drawing is slow here).
  - `overnight-scene-freshness`: depends on which copy of the IDE gets port 3000, not on the version. See the notes.
- One check changed with the cleanup: the list of timing tests of `overnight-ci` no longer has the file watcher, whose tests are in Rust now.

The browser harnesses ran on both too. Pass on both: Alternative futures, project evolution, mode cycle, immersive, panel placement, containment, chart bounds, briefing, voice, video call, and Forecast's team and headset tours. Forecast's complete harness was cut at 280 seconds in both, with the same 44 lines of results until then. Forecast's tour fails on the before and passes on the after, because its test asked for a voice command that no longer exists.

## Notes

1. **IDE, already in the before**: closing a scene and analysing the project again at the same address never shows "Loading the scene…". The panel remembers that the address had loaded (#1246; `initialSceneLoad` in `sceneHeaderModel.ts`, `reportedLoad` in `scenePanel.ts`). It only shows when the new scene gets another port.
2. **Chart bounds harness, only the test**: it now writes "Settings accessors not initialized" for every scene and measures with the default look, because `requireOut` loads the settings module twice. The product is right: a palette and colours other than the default reach the scene in both packaged versions. Fixed after this comparison.
3. **Two IDE scenarios at once** on one computer can give another result, because the second one gets another port (note 1). Compare versions one after the other.

## What could not be tried here

- Windows, macOS, a headset and a microphone.
- A real Cloudflare tunnel (a stand-in that behaves like it was used), Codex and Gemini themselves (their packages were compared file by file).
- A real VS Code window: the packaged extension ran under a recorder that answers like VS Code. The list of manual tests in [REPORT.md](REPORT.md) covers it.
