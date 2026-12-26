# Report: holiday audit (December 2026)

Epic #1249. Five areas audited in rounds until two rounds in a row found nothing important. The dependency graph is the exception: it stopped by decision, see [analysis.md](analysis.md). Everything is in `v1.3.0` (#1534), together with the cleanup (#1247), the people panel (#1234), the VS Code parity (#1235), the voice between people (#1237), the agents by company (#1098, #1099) and `/code-xr` 0.1.0 (#1533).

## Start here

About half an hour. If these go well, the rest of the lists can wait. The numbers are those of the full lists below.

**Try**

- **1.** `/code-xr` in a project: Agent Flow follows an edit, a refusal and a test that fails.
- **6 and 9.** A phone enters over the internet with the code, and both talk without a howl.
- **11.** In VS Code, analyze a project and save a file: the scene follows.
- **16.** Visualize Data with a file of yours.
- **21 and 23.** In the IDE, a chat that edits a file: Keep, Undo, and the chat is still there after closing it. Look at the new home of the agents.

**Decide**

- **16.** Publish a 1.2.2 with the fix of Visualize Data, broken in the published version, or wait for 1.3.0.
- **1.** Count the classes that are 0 today in `.mjs`, `.pyi` and others, although it changes numbers already published.
- **17.** Ask for a key in `codexr --lan`, which today opens the scene to the whole network.
- **3.** Let the side bar work when Python fails.

## Result

| Area | Issues | What mattered most | Details |
|---|---|---|---|
| Sharing, people and voice | 80 | One request could end the process of a scene; any site open in the browser could read it; two hosts at once; a microphone that stayed open | [sharing.md](sharing.md) |
| Agent Flow and the scene | 29 | Buildings that changed place at each update, wrong numbers in a turn, a guest could read pieces of commands | [agent-flow.md](agent-flow.md) |
| Analyses and VS Code | 54 | Wrong comparisons on Windows, VS Code frozen after a save in large projects, metrics that were wrong | [analysis.md](analysis.md) |
| `/code-xr` and the agents | 41 | Commands that spoke of a dead scene, two scenes for one project, chats that Agent Flow did not find | [agents.md](agents.md) |
| IDE | 32 | Undo that deleted a file, accents destroyed on save, chats that came back after being deleted | [ide.md](ide.md) |

One issue often holds several bugs. Each has a test that failed first; the few checked only in a real browser say so in their area's report. No feature was added or taken away.

**Visualize Data does not work in the published 1.2.1.** Its scene opened without the chart, because the folder lacked files that the page loads. It is fixed here (#1454), also for the visualizations already stored.

**Some numbers are not the ones of before.** If the thesis quotes any of these, measure again:

- Cognitive complexity and nesting, where they were wrong. Of 18,355 Python functions, 395 differed from an independent judge and now 11; of 36,042 JavaScript ones, 531 and now 42. Kotlin did not count what follows an arrow: 368 of 20,622 functions go up. Scala 3 without braces lost functions, and Fortran counted classes that are none.
- The dependency graph. Imports, calls and base classes were matched by name, and now follow the rules of each language: a link exists only if the source imports the file, or sees the name that it declares. Django goes from 7,236 imports and 4,695 calls between files to 9,060 and 1,793, and its files in cycles from 347 to 247. Its most used file was `template/backends/django.py`, with 1,780, only for its name. Now in Android goes from 2 imports to 819, and redis has 123 files in cycles instead of 240. Java, Kotlin, Scala, C#, Objective-C, Erlang, Godot and Fortran had nearly empty graphs.
- The scene of one file drew one building for all its functions with the same name: 109 for the 160 of `core.py` in click. Now each has its own.
- Functions of C, C++ and Shell that were missing: with a macro or an attribute around their name, operators in a `.h` of C++, and Shell names with `:` or `.`. `cJSON.c` goes from 40 to 117. Loops made with a macro no longer count as functions.
- Classes of C and C++: each mention of a type counted as one. Telegram Desktop goes from 25,328 to 16,916 and tmux from 1,018 to 311.
- Comments: Fortran in fixed form had almost none (LAPACK, from 654 to 946,588 lines), and the `r"""` docstrings of Python counted as code.
- Complexity of React components (1.5 to 3 % of the functions), of C++ functions with a reference `&&`, and functions of Erlang and Scala that were lost after some texts.
- The lines that a sub-agent changes in Agent Flow: a change of +3 -2 showed +167.
- The averages of a folder in a comparison of two versions: before, the averages of its files were added up.
- The maintainability of a file without functions: before 0, the worst one, and now none.
- The bands of the maintainability index in the README said 50 and 20. The LivePanel has always used 20 and 10, those of Visual Studio, and the README now says the same.
- The metrics exported from Agent Flow: tests left in the background counted as passed, and a turn cut short lasted until the next prompt.

## Speed and size

The changes that a person can notice. How each was measured, and the rest, is in the report of its area.

| What | Data | Before | After |
|---|---|---|---|
| Longest freeze of VS Code after the first save | TypeScript, 70,138 files on disk | 329 s | 0.06 s |
| Analysis | Django, 3,037 files | 20.0 s | 6.8 s |
| Analysis | Kubernetes, 18,487 files | 69.3 s | 22.3 s |
| First save, until the scene has it | TypeScript, 70,138 files on disk | 419 s | 2.4 s |
| Dependency graph | Django | 9.1 s | 3.6 s |
| Memory of Python during an analysis (worse: several processes) | Django | 72 MB | 157 MB |
| Live update of Agent Flow | 5,000 files, 20,000 steps | 729 ms | 293 ms |
| Processor of the server of a room | 60 people moving | 99 % | 28 % |
| First prompt with files outside Git | 400 files of 1 MB | 11.8 s | 0.7 s |
| Left on disk by each `/code-xr` | | 4 MB | 0 |
| Left on disk by each start of the IDE with an analysis | | 4 MB | 0 |
| IDE: Debug Console | 10,000 lines | 32 s, frozen | 0.14 s |
| IDE: search | 20,000 matches | 60.7 s, frozen | 3.0 s |
| IDE: list of chats, each refresh | 300 chats of 1 MB | 1,400 ms | 15 ms |
| IDE: review the changes of a chat | 4,000 files | 5.9 s | 0.4 s |
| IDE: Source Control, each change | 6,000 changes | 661 ms | 74 ms |
| IDE: five file watchers of extensions | 40,000 files | 1,650 ms, 354 MB | 4 ms, 76 MB |

## Tests, all joined

With everything of `v1.3.0` together:

- Automatic tests: 3,249 of the extension, 1,951 of the IDE, 196 of `/code-xr` and 503 of Python, with the metrics of each language. All pass, and also on Linux and Windows in GitHub.
- Browser: the 16 harnesses of scenes, voice, movie and Agent Flow by sections pass. The full run of Agent Flow stops in this container, as it did before the audit, because it draws too few frames for one check.
- The real IDE on Linux: 36 of 38 scenarios on the audited IDE, and 18 again with the agents by company. What failed is not the product: `ide-agent-chat-view` and `ide-tauri-sidecar-services` check things that changed long ago and failed before the audit, and the snooze of `ide-morning-inbox` was run just before midnight and expected the same day. These three checks should be put right.

## To try by hand

One list for everything that waits: the cleanup, the three pull requests of December 24 and this audit. About an hour and a half on Windows, with a phone and, for the last block, a headset. It replaces the separate lists.

**`/code-xr` (Claude Code)**

1. `/code-xr` in a project: the scene opens in Agent Flow. Ask for an edit, reject another one, press Escape once and run a test that fails: the city and the card of the turn tell the same.
2. A second window of Claude Code on the same project: `/code-xr` in both at once. One scene, and both answer.
3. With the scene open, `/clear`, and speak from the scene: the new chat answers. A long answer is read to its end.
4. `/code-xr stop` and close Claude Code: no `node` or `python` process of Code-XR is left.

**People and voice (a phone; for 6 to 8, on mobile data)**

5. The phone enters by Wi-Fi with the link of `/code-xr share`. The people panel shows it. Change the name on both sides.
6. `/code-xr share internet on`: the code appears only in your panel, and the phone enters with it. Close the analysis at the end: the phone is told that the session ended.
7. Remove the phone: it cannot come back with the same link. "Let back in", and it can.
8. Make the phone the administrator, and take the role back.
9. Both microphones open: you hear each other. Put the phone beside the computer, without headphones: at most a short echo, no howl. Take a call on the phone: the sound comes back after it.
10. "Code XR, what changed today": green border, and the prompt reaches Claude. Said from the phone, nothing happens.

**VS Code**

11. (On Windows, with a project in a long path if you can.) Analyze a project and a file: the scene and the LivePanel open, and follow a save. Turn auto-analysis off, save, and turn it on: the scene catches up. With it on, change to a branch with many changed files.
12. Historical comparison of `HEAD` with an unchanged working copy: nothing changed. One with an old commit, and a movie, have all their files.
13. Export an analysis with its graph and some commits. Open it, and look for your user name in its files: it must not be there.
14. Analysis Settings: change a delay, a mapping and the theme, Reset to Defaults, Load Profile. Server Configuration > Configure, beside the certificates.
15. Open Project in Agent Flow with Claude Code in a VS Code terminal, and talk to it from the scene.
16. Visualize Data with a JSON file of your own, with numbers like 3,332,035 if you have one: the chart is drawn. Open also one stored before.
17. Dependency graph of a project you know well, and of one file: the arrows are its imports.
18. DOM visualization of a page of yours: it opens without a freeze, with its parts one below another.
19. Remove the Python environment from the side bar and set it up again: the analyses work after it.

**IDE**

20. Open a folder; terminal, search, rename, and move a file from outside.
21. A chat that edits a file: permission, Keep and Undo, an image pasted, Changes. Close the IDE and open it: the chat is there.
22. An extension with a tree of its own (GitLens, for example): it opens, refreshes and answers.
23. "Agents: Show Home": each agent under its company, with its state and one action. Check all connections. End the process of an agent in the middle of a chat: the chat says that it reconnects, and goes on. In VS Code, AI AGENTS shows the same companies and states.

**Headset**

24. Agent Flow with a chat that launches several sub-agents: the hangar, a legend pinned on a floor, the chat panel with the controller, the replay and Record video.
25. A short press of Y or B opens and closes the microphone. Change name opens a keyboard in the panel. The city is the same size as on the page of the computer (#1472).

## To decide

Nothing here was changed: each one is about how the product should behave.

**Would change what people see now**

1. Classes count as 0 in `.mjs`, `.cjs`, `.pyi`, `.hxx`..., and some comments and blank lines are counted wrong. Correcting it changes numbers already published (ANA-B8, analysis.md).
2. A folder launched with auto-analysis off never follows changes, not even after turning it on (ANA-B11).
3. A Python error blocks the whole side bar, Agent Flow included, which does not need Python.
4. With several folders open, Project Structure shows only the first.
5. Pause at the live end of Agent Flow does not hold: the timeline goes on when the agent does something.
6. A `.css`, `.scss` or `.jsx` file edited with the scene open gets a building without metrics, which goes away with the next analysis. A pull or a change of branch does the same with every style sheet it touches. Measure these files always, or never.
7. The colour thresholds of the LivePanel are not the ones of the analyzer (analysis.md, decision 10).
8. Source code in folders called `log`, `cache`, `build`, `bin`, `env` or `target` is left out without a word: 17 files in Django, 218 in Kubernetes.
9. On a phone, dragging to look around also walks forward.
10. Long pages of a DOM visualization go under the floor: the model hangs from 2 m.
11. Bars, cylinders, maps, bubbles and pies draw one element for each name, the largest file: a project with a `script.js` in each folder shows a single bar. Adding the folder to repeated names would solve it (analysis.md, decision 18).
12. In a VS Code that runs in the browser (code-server) a scene does not open with HTTPS, and with HTTP it has no live updates (analysis.md, decision 19).
13. In Lua, every `local x = {}` counts as a class, since 1.0 (analysis.md, decision 22).
14. Claude Code now records the exact change of the files that a Bash command writes, and Agent Flow does not use it. It would show those lines too, but it is new behaviour (analysis.md, decision 21).
15. The first set-up installs the Python packages without asking. The README said that nothing is downloaded without asking, and now says what is.
16. Publish a 1.2.2 with the fix of Visualize Data, or wait for 1.3.0, which now has it.

**Safety and access**

17. `codexr --lan` serves the whole network without a key; the scene's own link has one.
18. A guest's session lasts 12 hours and is not renewed. Guests may start comparisons (#1177).
19. A `claude -p` run listens to the scene too, so a sentence can go to it.
20. When Claude analyses again, `/code-xr` closes the local network and a headset that was inside is out.

**Keep or clean**

21. The checkpoints of the IDE are never cleaned: they grow, and each is a way back.
22. The developer tools of the IDE can never be opened (IDE-15).
23. A recording that fails half way saves nothing.
24. `/code-xr stop` ends a suspended window after 10 s, and waits for an analysis to end instead of cancelling it.
25. `/code-xr` could ask before replacing a scene that is shared with somebody. A shared LivePanel has no people panel, and shows Cancel to guests.
26. People who come from 1.2.1 keep the Internet link with each analysis: it was the default, and it is saved as if they had chosen it (analysis.md, decision 23).
27. New features that came up: the guests of the internet reading the chat from an IDE scene, Agent Flow for the Gemini CLI, and opening a file from the LivePanel of a folder.

## Not verified

One bug stays open, #1472: after a change of chart, the city is up to 20 cm wider at its edge for who enters later. The fitting of the table should not be touched without a headset.

Nobody has used the result by hand. Windows was tested only by GitHub's automatic jobs, and macOS only in its own job. A headset, real microphones and loudspeakers, a real Cloudflare tunnel, two home networks, and Codex and Gemini with a real account need the maintainer.

## What is in `v1.3.0`, and what is not

`v1.3.0` holds the work of all these pull requests, so they close with #1534: #616, #875, #1087, #1098, #1099, #1147, #1234, #1235, #1237, #1247, #1521 and #1533.

Left out:

- #1085, failure prediction trained on the project, in the IDE: it belongs to Code Forecast, which is paused (#1113).
- #461, a search in the shell lights the files it found: its content was already there, through the shared core.
- One scenario of #616, for `get_analysis_status`: that tool was paused on purpose (#1121).

Nothing was published or tagged, and `master` is as it was.
