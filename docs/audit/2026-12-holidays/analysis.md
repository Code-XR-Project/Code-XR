# Analyses and the VS Code extension

Story: #1252. Each bug has a test that failed before its fix; the commit of each one is in its issue.

## Round 1

| Issue | Area | Bugs |
|---|---|---|
| #1316 | Speed and size of the analyses | 6 |
| #1317 | Metrics, encodings, heat | 9 |
| #1318 | Dependency graph | 12 |
| #1319 | Auto-analysis | 13 |
| #1320 | Historical comparison and evolution | 9 |
| #1321 | Export | 6 |
| #1322 | Drill-down, function metrics, branch comparison, DOM | 10 |
| #1323 | Set-up of the Python environment | 8 |
| #1324 | JSON visualizer | 5 |
| #1325 | Commands, settings, project tree | 9 |

Two reviewers who had not seen the work read the joined diff and found six more, one of them a regression of the round (an almost blank file of 583,723 lines stopped the dependency graph of the TypeScript repository). All are fixed.

The ones that matter most:

- With Windows line endings, the historical comparison showed almost every file as modified (116 of 123 in `django/db`).
- The first save in a very large project froze VS Code for 100 s.
- Auto-analysis stopped following a folder that a checkout deletes and creates again, and on Windows did nothing after a checkout of hundreds of files.
- A project with a file called `venv.py` or `json.py` had it executed by the Python set-up, which then failed.
- An export made on Windows contained the name of the user.

## Round 2

Three fresh auditors: real pages in Chromium, a whole working day in a real VS Code, and the metrics of the 28 languages against independent parsers. A reviewer then compared the versions over 26,000 real files.

| Issue | Area | Fixes |
|---|---|---|
| #1404 | Functions and classes of modern code | 10 |
| #1405 | LivePanel | 7 |
| #1406 | Charts, exports, Open in editor | 5 |
| #1407 | A working day in VS Code | 7 |

- **The published numbers of functions and classes change**, because they were wrong in ordinary modern code. Examples from open source projects, before and after:

| Language | Before | After |
|---|---|---|
| Erlang (13,591 functions) | 1,630 missing | 0 |
| C# (7,400) | 601 missing, 276 invented | 0 |
| Dart (2,186) | 295 missing | 1 |
| TypeScript (5,344) | 212 missing, 185 invented, 106 with a wrong end | 14, 1, 1 |
| Ruby (19,015) | 281 invented, 363 with a wrong end | 0, 2 |
| Types of C# / Java / Swift | 268 of 934 / 808 of 2,258 / 986 of 2,914 missing | 1 / 0 / 9 |

  Python, the functions of C, and Go were right or nearly. The speed is the one before the round, within about 10 %, and 50 KB of nested calls take less than a second (10 to 17 s before).
- Comparing in the LivePanel always ended in "HTTP 404", and one changed function marked all those of its file.
- Reloading VS Code during an analysis left Python running on several cores.
- With two windows, a server setting changed in one brought back the old ones of the other.
- Memory after five rounds of opening and closing 11 analyses: 53 to 58 MB of heap, no process, server or watcher left.

## Round 3

The metric rules against independent judges, and quick changes between the analyses of the scene.

| Issue | Area | Fixes |
|---|---|---|
| #1432 | Complexity, nesting and averages | 18 |
| #1433 | Moving between the analyses of the scene | 10 |

- **Complexity numbers change where they were wrong.** Functions whose value differs from the judge, before and after:

| Metric | Before | After |
|---|---|---|
| Cognitive, Python (18,355 functions) | 395 | 11 |
| Cognitive, JavaScript (36,042) | 531 | 42 |
| Cognitive, TypeScript | 97 | 17 |
| Nesting, JavaScript | 102 | 4 |

- The comparison of two versions of a folder added up the averages of its files. It now averages them by their functions.
- A file without functions had a maintainability of 0, the worst one. It now says that there are no functions to measure.
- In the scene, a slow old answer could replace newer data, a movie could show one commit under the title of another, and with bars or cylinders only the first folder of a drill-down drew its chart.
- A reviewer who had not seen the work compared 17,031 real files before and after: the lists of functions are the same. It found ten errors or gaps in the fixes, now closed; the worst made a C# class with 4,000 nullable properties take 5.6 s instead of 0.15 s.
- 27 rounds through the five analyses: no growth in nodes, listeners, geometries or timers.

## Round 4

Restarts, the Python set-up, cancelled work, the history of whole repositories, and the dependency graph against independent judges.

| Issue | Area | Fixes |
|---|---|---|
| #1443 | Dependency graph | 21 |
| #1444 | History, Python set-up, killed workers | 5 |

- **Imports in the dependency graph were matched by the end of their name.** They now follow the rules of each language. Imports between files, before and after:

| Repository (files in the graph) | Missing | Invented | Time |
|---|---|---|---|
| Django (3,037) | 3,539 → 0 of 9,053 | 2,748 → 0 | 4.2 → 3.8 s |
| Kubernetes (5,000) | 4 → 0 of 10,649 | 0 → 0 | 13.0 → 10.1 s |
| TypeScript (5,000) | 1 → 0 of 610 | none seen | 5.1 → 4.4 s |
| Excalidraw | 1,245 → 0 of 4,384 | 1,024 → 0 | |
| Vue | 481 → 0 of 1,854 | 43 → 37, inside test strings | |
| Redis, C includes | | 874 of 2,143 → 0 | |

- Calls only reach files that the source can use. Files in cycles: Django 396 → 247, Excalidraw 468 → 306.
- Two reviewers, one after the other, compared about 45 more repositories. They found ten regressions of the first version, two of them hangs, all closed here.
- The movie of a file younger than its project had few frames: 4 of 24 for `src/bitroar.c` in Redis.
- A Python process killed by the system stopped a movie for two minutes. Now it is replaced at once (122 s → 6.5 s).

## Round 5

Every command of a real VS Code with a clean profile, three ordinary projects in Chromium, exports, and Visualize Data. A reviewer then attacked the fixes.

| Issue | Area | Fixes |
|---|---|---|
| #1454 | Visualize Data, metrics that are zero | 9 |
| #1455 | The views of one file | 6 |

- **Visualize Data never drew a chart, and 1.2.1, the published version, has the same error.** The folder of the visualization lacked the runtimes. The 16 visualizations stored by 1.2.0 and 1.2.1 that were tried open now with their chart.
- **The scene of one file missed functions**: 109 buildings for the 160 functions of `core.py` in click, because functions with the same name shared one.
- The dependency graph of one file was an empty table (a regression of 1.3.0, never published).
- The numbers of click, express and gson on screen are the ones of their code, and the comparisons agree with `git diff`.
- An upgrade from 1.2.1 keeps charts, mappings, theme, profiles and stored visualizations.

## Rounds 6 to 8

Every menu clicked one by one, the same analyses from the three hosts, a long session, six new projects checked number by number, the first hour of a new person, Windows by simulation, slow browsers, and every setting.

| Issue | Area | Fixes |
|---|---|---|
| #1466 | Kotlin, C#, Java and Scala; metrics | 4 |
| #1467 | Windows history, Git lock, drill-down, big projects | 8 |

- **Windows: the comparisons, movies and exports of a revision missed most files**, because Python opens no path of 260 characters or more by default. With gson, 1 file of 193 in a comparison. Reproduced by simulation; the computers of GitHub have long paths on.
- **Imports of a whole package or namespace** were taken for outside packages. Imports between files: ktor 296 → 9,013, Newtonsoft.Json 12 → 2,577, eShop 3 → 377, mall 869 → 1,052.
- The complexity of Kotlin did not count what follows an arrow (`when`, `if`): 368 of 20,622 functions go up.
- After each save, the heat held the lock of Git, and a `git checkout` could fail (4 of 120). In a partial clone it downloaded files without asking.
- Two quick jumps in a drill-down could leave the table empty for everybody.
- A save in Kubernetes stopped the window of VS Code for 0.3 to 0.5 s. Now nothing passes 0.06 s.
- VS Code, the IDE and `/code-xr` give the same numbers over the same folder. After 132 analyses, 888 saves and 96 changes of branch, memory is the one of the start and nothing is left running.

## Rounds 9 to 12

Real projects of the languages that had less attention, twelve real web pages, 25 stories of use from start to end in VS Code and Chromium, and two reviews of the fixes since round 8.

| Issue | Area | Fixes |
|---|---|---|
| #1480 | Scala 3, Objective-C, Erlang, Godot, Fortran, Dart | 16 |
| #1481 | DOM visualization | 6 |
| #1482 | Files, messages and texts | 11 |

- **The DOM visualization froze the browser**: a page of 200 elements blocked it for 34 s, and one of 400 gave no answer. The longest pause is now about 1 s. The header, the main part and the footer were drawn on top of each other.
- Dependency graph: AFNetworking 0 → 130 imports, SDWebImage 1 → 684, cowboy 6 → 264, base classes of godot-open-rpg 17 → 193.
- Scala 3 without braces (scalachess): functions with a wrong end 304 → 6, missing 111 → 1. Classes of Fortran stdlib: 316 → 130.
- Analyze Project (XR) without Deep, on a project with its code in `src/`, opened an empty room. It now says why.
- A folder that is moved keeps its warnings, in VS Code and in the IDE, and a checkout of thousands of files stays cheap (Kubernetes: 0.8 s of processor).
- The stories: 25 of 25 end well. The four errors they found are fixed.
- Reading what each file declares (Java, Kotlin, Scala, C#) costs time: the graph of ktor (2,840 files) goes from 4.0 to 5.3 s. Kubernetes, in Go, does not change.

## Rounds 13 and 14

A driver that plays random actions in a real VS Code (94 series, 1,383 actions, 62 minutes), eight projects looked at by eye, about 700 checks of each chart against its data, the step from the published 1.2.1, and repositories with several languages.

| Issue | Area | Fixes |
|---|---|---|
| #1494 | Charts on the table | 8 |

- **Bars and cylinders of a file stopped at a function called `constructor`**, and bubbles left the table empty. In a service of an Angular project, 2 of 16 bars were drawn.
- **Bars picked right after the city kept every row**, and not the largest ones of the list: 71 bars for a list of 20.
- In an opened folder or file, each change of chart showed every row for 3 to 6 s. Now it is right from the start, in 0.6 s. In a comparison of Django the same cause stopped the page for about 36 s. Now it is about 6 s.
- After those fixes, no wrong count, size, colour or position in the eight charts, in the normal view, an opened file, a comparison and a movie, with five languages.
- From 1.2.1 to this version, in a real VS Code: settings, mappings and the Python environment stay, and no old number is shown.
- A repository with 8 languages gives the same numbers at its root and in each subfolder.
- Round 14 found no important bug.

## Rounds 15 and 16

Exports served as GitHub Pages does, processes killed and computers asleep in the middle, the size of everything against the start of the audit, and one question for every surface: is it right some seconds after a save, with no other save?

| Issue | Area | Fixes |
|---|---|---|
| #1498 | Data that stays old | 8 |

- **A folder opened from the scene was one save behind** in projects of about a hundred files or more: gson, 0 of 6 saves right before and 6 of 6 now.
- **Agent Flow showed 0 lines of change** for what an agent wrote until the scene went back to the classic view. The last frame of a movie and an export had the numbers from before the saves when another view was on show. One cause: only the classic refresh writes `data.json`.
- A file saved during the first comparison with the working copy was missing from it (Django: a window of 9 s).
- After the fixes: 106 series and 414 random saves over eight combinations of project and host, with the computer idle and busy. No surface ends different from a clean analysis.
- A process killed, a port taken, a folder renamed and 68 s asleep: everything comes back alone or with the next try.

Start of the audit against now, 4 cores:

| | Analysis | First save | Dependency graph | Memory of Python (analysis) |
|---|---|---|---|---|
| Django | 20.0 → 6.8 s | 1.1 → 0.8 s | 9.1 → 3.6 s | 72 → 157 MB |
| TypeScript | 51.0 → 10.6 s | 419 → 2.4 s | 23.1 → 4.3 s | 183 → 909 MB |
| Kubernetes | 69.3 → 22.3 s | 147 → 1.3 s | 24.1 → 9.6 s | 116 → 270 MB |

- The first save froze VS Code for 329 s in TypeScript and 101 s in Kubernetes. Now for 0.06 s.
- Python uses several processes for some seconds, hence the memory. The 909 MB come from one file of 4 MB.
- Later saves in Django take 0.67 s instead of 0.55 s: the saved file asks Git for its heat again, which it lost before.

## Round 17

The same question for what stays open: pages left in the browser, analyses that are paused, several analyses of the same files, and settings changed in the middle. 61 random series with 9 pages of 4 kinds.

| Issue | Area | Fixes |
|---|---|---|
| #1499 | What was left open catches up | 5 |

- **A tab left open from an earlier analysis** joined the next one that took its address: it showed the name of one folder over the numbers of another, and said "open" without following the saves. It now loads the analysis that its address serves.
- **Auto-analysis off, work, and on again** left every open analysis with the old numbers until the next save.
- An export waits for the saves of the last moment and for the dependency graph.
- Agent Flow with an agent that writes without a pause stops Django for up to 1.5 s at a time (1.2 s before). The whole dataset is made again for each batch.

## Round 18

A review of round 17, VS Code with several windows and Reload Window with the tabs open, 276 reopenings of pages on a busy computer, and every file that one part writes and another reads.

| Issue | Area | Fixes |
|---|---|---|
| #1501 | Export, windows, whole files | 4 |

- No important bug. An export no longer waits for good for a dependency graph that hangs: 10 minutes, 5 in `/code-xr`, and in VS Code it can be cancelled.
- With two windows of VS Code on one folder, switching auto-analysis on again in one of them reaches the other.
- An open page loads again only when its address serves another analysis, never after a cut. In a headset too, by test.
- A guest over the internet whose host opens another analysis stays on the old scene, "reconnecting", and needs the new link. There is no loop.

## Round 19

The commands and settings that no round had used, in a real VS Code, and the main path from start to end on six projects not used before.

| Issue | Area | Fixes |
|---|---|---|
| #1502 | C++ headers, Project Evolution, menus, export | 4 |

- **A `.h` of C++ was measured as C**, where operators are not functions: yaml-cpp 2,118 → 2,351 functions in its headers, and one of them 5 → 31. C headers (redis, OpenSSL, Linux) do not change.
- **Project Evolution opened soon after an analysis waited for good**, because the movie that is made in the background held its place. That one now gives way.
- "Analyze File" was missing from the menus of Rust, Dart, Shell, PowerShell and R.

Files and lines are exact in the six. So are the comparison, the movie, three saves and the export:

| Project | Files / lines | Functions, ours / judge |
|---|---|---|
| Slim (PHP) | 125 / 17,071 | 684 / lizard 675 |
| rich (Python) | 212 / 51,670 | 1,824 / 1,824 |
| commons-csv (Java) | 65 / 23,093 | 1,228 / 1,228 |
| CsvHelper (C#) | 204 / 60,504 | 3,154 / lizard 2,914 |
| bulletproof-react (TypeScript) | 435 / 23,164 | 1,293 / compiler 1,300 |
| yaml-cpp (C++) | 308 / 131,340 | 8,759 / lizard 8,571 |

In the files compared by hand, three of Slim and CsvHelper, ours were right.

## Round 20

22 ordinary projects in ten languages against the parser of each language, this time also in the files that the parser reads with errors. The earlier rounds left those out, and they are the ones full of macros.

| Issue | Area | Fixes |
|---|---|---|
| #1504 | C and Shell | 6 |
| #1503 | Agent Flow, guide | 2 |

- **C functions with a macro or an attribute around their name were missing**: `cJSON.c` 40 → 117, APR 2,625 → 4,006. So were those that return a `struct` or an enum (225 of 12,846 in Git), an error of round 2 that is not in 1.2.1.
- **A loop made with a macro** (`list_for_each_entry(...) {`) counted as a function and took the complexity of the real one: 226 invented functions in Git.
- **Shell functions with a `:` or a `.` in the name** were missing: 197 of 885 in Kubernetes.
- **A file that a sub-agent creates** showed as edited in Agent Flow.
- After the fixes: Git has 10 functions missing and 12 invented of 12,179, and Shell none of 1,041. Go, Rust, Ruby, Kotlin, Swift, JavaScript, Vue, Lua and Objective-C had no systematic loss.
- Team ghosts, team replay and the newcomer tour belong to the paused features, and were not tried.

## Round 21

The same comparison in every language: 69 projects not used before, some 400,000 functions against tree-sitter, with the files that it reads with errors. And Agent Flow against Git, each feature in the first seconds and after ten minutes, and the LivePanel against an independent count.

| Issue | Area | Fixes |
|---|---|---|
| #1508 | Metrics of the languages | 20 |
| #1507 | Agent Flow | 1 |

- **React**: the text between tags ("Don't", "if", "for") was read as code. The complexity was wrong in 1.5 to 3 % of the functions.
- **C++**: a reference `&&` (`auto&& x`) counted as a condition: 1,584 of 97,219 functions.
- **Erlang**: the functions after a text in triple quotes were lost (1,366 of 66,282). The same happened in Scala and Kotlin with a `\` before the closing quotes, and in C with old-style parameters.
- **Sub-agents in Agent Flow**: a change of +3 -2 showed +167. The lines now equal those of Git.
- No difference that matters is left in PHP, Python, Java, Go, C#, Ruby, Lua, Dart, TypeScript, GDScript and Solidity. Where a number still differs, the files looked at by hand were errors of the other parser.
- 91,080 functions of nine languages that were already right do not change. The time is the same within 5 %. A generated file with 20,000 initializers took 61 s and takes 1 s.
- LivePanel: totals, averages, bands, orders and searches equal an independent count over 288 files, odd ones included.
- Each feature works right after the analysis opens and after ten minutes without use. Closing in the middle leaves nothing running.

## Round 22

The numbers that are not functions (lines, comments, classes, nesting, cognitive complexity) against scc and the parser of each language, a working day of a person in a real VS Code, the same steps from the three hosts, and projects at the limit of 5,000 files.

| Issue | Area | Fixes |
|---|---|---|
| #1509 | Files away for a moment | 5 |
| #1510 | Comments, classes, functions | 10 |

- **A save and, seconds later, a rebase or a checkout there and back** left the file with its old numbers, or out of the dependency graph (412 of 438 files), or without its warnings, until each file was saved. Now 8 of 8 rebases and 28 of 28 checkouts end right.
- **JavaScript and TypeScript**: a quote in a pattern inside a template hid the functions after it.
- **Comments**: fixed-form Fortran had almost none (LAPACK 654 → 946,588 lines), and the `r"""` docstrings of Python counted as code. A route such as `'src/**/*.ts'` no longer begins a comment.
- **Classes of C and C++**: each mention of a type counted as one: Telegram Desktop 25,328 → 16,916, tmux 1,018 → 311. The `typedef struct {` of C now counts.
- Total lines equal those of scc in 2,848 files. Nesting and cognitive complexity equal an independent count in 15,500 functions, apart from forms that mix `&&` and `||`.
- VS Code, `/code-xr` and the core of the IDE give the same after each of eleven steps. A project of 5,000 files opens in 6 s, and one of 5,010 says that it leaves files out, always the same ones.

## Round 23, metrics

A review of the metrics of round 22 on 74,940 files of 41 repositories, Halstead and maintainability against an independent count, encodings, and the same files through each mode.

- No important bug, and five small ones (#1510): a `/` after a value in a template, a few C++ types, the `#` comments of PHP, a name between backticks in Scala, and files that were read twice.
- 256 files of every kind have the same numbers in the scene, the LivePanel, alone, after a save and in a revision. 1,231 files give the same in UTF-8, UTF-16 and any line end.
- Halstead: the median ratio to the independent count is 0.97 to 1.00 in Python, JavaScript, TypeScript, C, C++, Go and Ruby. It is 0.86 in Java and C# and 0.79 in PHP, where the count starts at the name of the function and leaves out its modifiers.

The time of the analysis before round 19 and now (processor, best of three): redis 10.1 → 10.7 s, git 12.2 → 12.0 s. Memory stays between 81 and 127 MB.

## Round 23, changes of files

A driver that plays random series of saves, renames, moves, checkouts, stashes and rebases, with pauses from 0 to 3 s, and compares every surface with a clean analysis at the end. And the way in which Windows and macOS tell the changes, replayed on Linux.

- **A save and, at once, a checkout there and back or a `git stash` and `pop`** left the scene and the graph with the numbers of the other version until the next save. Round 22 had fixed only the files that were away.
- Before the fixes 3 of 36 series ended wrong. With them, none of 247 in the core (94 on the final code), 60 in VS Code and 30 of the DOM visualization.
- With a folder in the network whose clock runs ahead, one save measured a file without end. It came in round 22 and was never published.
- Switching to a branch without 1,000 of 10,000 files stopped VS Code for 2 s. Now for 0.1 s.
- `codexr` no longer ends when a file takes the place of an opened folder, and a rename of only capitals does not show each warning twice on Windows and macOS.
- A file that a program writes without a pause is measured without a pause, about 500 times a minute with the delay in real time. It was so before, and it stops with the writing. With a delay it is measured once at the end.

## Round 24

A review of round 23, and the promises of the README and the guide, one by one, in a real VS Code with projects of 37, 666 and 4,218 files.

| Issue | Area | Fixes |
|---|---|---|
| #1512 | Views, warnings, README | 6 |

- **Files of another branch stayed in the scene** and in the comparison when they came and went with a change of view in the middle.
- Files, lines, functions, classes, imports, comparisons and movies are exact in the three projects.
- Seven sentences of the README were false: they named filters, settings and clicks that do not exist, and other limits for the maintainability index. They say now what there is.
- With 4,218 files a save took 16 s to be seen in the scene, and now 6 s, on a busy computer without a graphics card.
- 110 random series of changes on two more repositories end equal to a clean analysis.

## Round 25

A review of round 24, and the question of whether several views over one data file can disagree. No important bug.

| Issue | Area | Fixes |
|---|---|---|
| #1513 | Files and folders that come and go during a refresh | 3 |

- 1,500 random orders of changes, views, failures and closings, with the real coordinator, watchers and git and a fake Python, end right on the final code. Without the fix of round 24, at least 7 of 700 end wrong: the model does see this kind of bug.
- One comparison of that model lacked a row once and never again in 240 replays. It has no explanation yet.
- 100 series with the real Python on chi and fastify: 0 wrong, leaving out the heat (see "Seen and not fixed").
- The 8 charts keep their place on the table in 48 checks.

## Round 26

A person's first week in a real VS Code, with listmonk (Go and Vue, 255 files) and paperless-ngx (Python and Angular, 925 files, 12,716 commits).

| Issue | Area | Fixes |
|---|---|---|
| #1515 | Dependency graph, LivePanel, metrics, settings | 6 |

- **The base classes of an Angular or NestJS project were external packages.** paperless-ngx had none of its 130 or so internal inheritances, and 24 of 190 external packages did not exist. The class was looked for by the name of the file, and now by its import. The same happened in Dart, and in C++ with names_with_underscores.
- The first analysis, save, commit, pull, change of branch, rename, delete and undo, opened folders, comparisons, the movie and the export end equal to a clean analysis, except for style sheets (decision 4).
- Functions against another parser: Go 1,179 of 1,179, Python 5,932 of 5,932, TypeScript 6,314 of 6,324. Lines are equal in every file.
- Kubernetes at the limit of 5,000 files: a save is seen in 2.0 to 2.2 s, as before round 25.

## Rounds 27 and 28

Round 27 judged the dependency graph of ordinary projects against a judge of its own for each language. Round 28 walked what no round had walked in the extension.

| Issue | Area | Fixes |
|---|---|---|
| #1516 | Dependency graph | 3 |
| #1517 | Opened folders, lenses and warnings | 3 |

- **Inheritance was missing in several languages**: only the first base on the first line was read, and its file was looked for by name.

| Language | True | Found before | Found now |
|---|---|---|---|
| C# | 747 | 690 | 746 |
| Kotlin | 807 | 282 | 804 |
| Swift | 72 | 25 | 72 |
| PHP | 796 | 764 | 796 |
| Dart | 230 | 18 | 230 |
| Scala | 118 | 28 | 113 |
| Java | 77 | 77 | 77 |

- **Calls went to any file with the name of the method**, so there were false centres and false cycles. Calls whose file never names the target: ktor 1,563 to 37, redis 635 to 3, BookStack 521 to 3, Mastodon 518 to 187. Files in cycles: redis 211 to 8, SFML 130 to 2.
- Imports were right: about 78,000 links in 8 languages, 7 of them different (another choice of index file).
- **A folder opened from the scene added style sheets and `.jsx` files**: `src/Web` of CleanArchitecture had 61 files and 3,113 lines, and its own analysis has 42 and 1,538.
- The analysis of a second folder no longer takes away the lenses and the warnings of the first one.
- Right in a real VS Code: paths with accents and spaces, submodules, a workspace opened by a symbolic link, two workspace folders, no git, no Python and then installed, a broken environment, ports in use, keyboard only, a panel of 340 px, the upgrade from 1.2.1.
- 2,772 functions of four repositories against tree-sitter: none missing, none invented.

## Rounds 29 and 30

Round 29 reviewed the graph of round 27 on 26 more repositories. Round 30 compared every two ways to reach the same numbers.

| Issue | Area | Fixes |
|---|---|---|
| #1518 | Dependency graph | 4 |
| #1519 | Agent Flow | 1 |
| #1520 | Folders opened from the scene | 2 |

- **FFmpeg had no dependency graph**: a C table of 32,768 numbers filled the stack of Python. Now it takes 27 s, with 13,709 calls between files.
- **Calls between files were missing in C, Ruby, Kotlin and Swift**, some since always and some since round 27. A call follows now the rules of its language.

| Project | Calls drawn, before round 27 | After round 27 | Now | True |
|---|---|---|---|---|
| curl, C files | 39 | not measured | 3,173 | 3,180 |
| forem (Ruby) | 1,335 | 3,572 | 5,449 | 6,046 |
| jekyll (Ruby) | 78 | 143 | 224 | 230 |
| koin (Kotlin) | 7 | 4 | 373 | 393 |
| vapor (Swift) | 34 | 8 | 85 | 94 |

- **In a chat that wrote more than 40 files, Agent Flow kept old floors** in the files after the 40th.
- Going up from a file to a big folder takes about what its own analysis takes. Kubernetes stops now at 5,000 files, as the direct analysis does, and says it.

| Project | Direct | Opened from a file, before | Now |
|---|---|---|---|
| 252 files | 0.7 s | 2.1 s | 0.7 s |
| Django, 3,037 files | 5.4 s | 29.8 s | 7.9 s |
| Kubernetes `vendor`, 4,401 files | 12.0 s | 62.6 s | 17.0 s |

- Folder, subfolder, file, LivePanel, scene, lenses, comparison, last frame of the movie, tools for agents and Agent Kit give the same numbers in every field (uptime-kuma, BookStack, Django), except the heat, which has the scale of each view. The window of the IDE was not opened: it uses the same core.
- 158 random series of changes end with the graph equal to one made from zero.

## Rounds 31 to 37

Rounds 31, 33, 34 and 36 went on with the dependency graph, on about 170 more repositories. Rounds 32, 35 and 37 used the extension as a person does, in a real VS Code.

| Issue | Area | Fixes |
|---|---|---|
| #1522 | Dependency graph: C# and calls of a returned value, logo | 5 |
| #1523 | Dependency graph: Rails, Swift, JavaScript, Lua | 4 |
| #1524 | Agent Flow | 1 |
| #1525, #1527, #1529 | Visualize Data | 7 |
| #1526 | Dependency graph: common names, locked files, speed of Spree | 13 |
| #1528 | Dependency graph: one rule | 4 |
| #1530 | Side bar, paused commands, page without internet | 3 |

- **The dependency graph follows one rule now.** A call or a base class reaches a file only if the source imports it, or if the file declares the name and the language lets the source see it. Before, a file could be reached because it was called like a class of the language, of Rails or of SwiftUI. The rule and what each language has is in `.claude/docs/PYTHON_ANALYSIS.md`.
- Against the version before round 26, on 56 repositories: 68,274 links and now 66,968; files in cycles, 2,695 and now 2,510. Round 36, with the rule, found no important bug.
- Refresh against a graph made from zero: 723 random series in these rounds. The final code has no difference.
- **Agent Flow** left the last file that the agent wrote with old floors.
- **Visualize Data** dropped or misread numbers with separators ("3,332,035", "3.332.035", "43 002"), and one "N/A" or a field called `children` broke Boats.
- The title of ACTIVE SERVERS kept an old count, also in 1.2.1. It is the only stale number that round 37 found.
- The analyses of code had no wrong number in the working sessions of rounds 32, 35 and 37: umami (29 minutes, 176 checks), monica (13,876 files), petclinic, handson-ml3, healthchecks and FluentValidation. Memory, handles and watchers go back to where they were when the analyses close.

## Round 38, the last one

A review of the rule of round 36 on 50 more repositories.

| Issue | Area | Fixes |
|---|---|---|
| #1531 | Dependency graph | 8 |

- The rule had lost true links in four cases: C# with `using` inside of the namespace, a Ruby constant that is another one, Objective-C with a prefix header, and `extends` of Perl.
- False centres that went away: `bootstrap/app.php` of Firefly III (521), `Config.php` of Pixelfed (645). Files in cycles: PrismLauncher 561 to 2, libgit2 317 to 38.
- The graph of Mumble takes 1.8 s, and took 27 s: its Qt translations end in `.ts` and were read as TypeScript.
- 65 random series end equal to a graph made from zero.
- Not looked at in this round: the graph drawn in the scene and in the LivePanel.

**The audit stops here by decision of the maintainer, and not because the graph had two rounds without an important bug.** The analyses, the sessions and the views did reach that point, with the count of a side bar title aside. For the graph, more cases like these are likely in languages and frameworks that are used less.

### The dependency graph against the published 1.2.1

Links between files of the project, measured with both versions on the same copy.

| Project | 1.2.1 | Now | Files in cycles, 1.2.1 | Now |
|---|---|---|---|---|
| Django | 7,236 imports, 4,695 calls | 9,060 imports, 1,793 calls | 347 | 247 |
| redis | 2,146 includes, 1,206 calls | 1,970 includes, 2,196 calls | 240 | 123 |
| Now in Android | 2 imports, 16 base classes, 337 calls | 819 imports, 45 base classes, 466 calls | 4 | 0 |
| Spring PetClinic | 0 imports, 8 base classes, 43 calls | 24 imports, 8 base classes, 40 calls | 0 | 0 |

The most used file of Django was `template/backends/django.py` with 1,780, only for its name. It is now `test/__init__.py` with 797. In redis it was a test of hiredis with 136, and now `src/server.h` and `src/zmalloc.c` with 81.

## Numbers of round 1

4 shared cores, Linux. Repositories: Django (3,037 source files), Kubernetes (18,487), TypeScript (70,138 files on disk).

| What | Before | After |
|---|---|---|
| Analysis of Django | 23.5 s | 9.6 s |
| Analysis of the TypeScript repository | 51 s | 27.7 s |
| Dependency graph of Django | 10.7 s | 3.8 s |
| Dependency graph of Kubernetes (5,000 files) | 40.8 s | 13.9 s |
| Dependency graph of the TypeScript repository | 28 s | 5.3 s |
| A 387 KB minified line | 11.6 s | 1.2 s |
| 1.9 MB of short comments | 36.7 s | 2 s |
| First save, Django / Kubernetes | 1.9 s / 142 s | 0.9 s / 2.2 s |
| Longest freeze of the editor in that save, Kubernetes | 100 s | 0.09 s |
| 1,500 files changed at once, Kubernetes | 39.6 s, freeze of 20.9 s | 18.4 s, freeze of 0.05 s |
| Scan of the project tree, TypeScript | 1.6 s | 0.9 s |
| Folder reads after five saves, Django | 13,084 | 0 |

Same results: the output of the analyses and of the dependency graphs is byte for byte the same before and after each change made for speed. Over 7,801 files of 28 languages (501 damaged on purpose) the whole round changes only the lines of the classes, which were wrong, and two files in an unusual encoding.

LivePanel with 5,000 files in Chromium: 2.4 s to load, 0.3 s or less to search. Nothing was changed there.

To repeat a measurement: `python backend/src/main.py --mode xr --type directory --deep --target <repo>`; the tests of `backend/tests/large_projects` keep the time of a file proportional to its size.

## Seen and not fixed

- Working copy against a revision: files that a revision skips (over 8 MB, submodules, dead links) appear as added. The warning travels with the result.
- Two names that differ only in case (`DSCP.h`, `dscp.h`) count as one file in the comparisons.
- One file that crashes the export worker leaves out every revision that has it (seen by reading).
- Heat of the files that did not change is not refreshed after a commit, and re-analysis has no time limit.
- A build that writes sources without a pause delays the update.
- Two windows that set Python up at once: a computer that sleeps in the middle may let the second one start before the first ends.
- A tool that rewrites a file every few tenths of a second holds back the function metrics of the others.
- Functions inside a template literal of JavaScript are not counted (the specification makes the template one token).
- A chart in cylinders disappears if its metric becomes zero in every file while it is open. It comes back with the values.
- An analysis whose target was deleted shows two raw error messages.
- With a damaged settings file the log repeats the same error until a setting is saved.
- `activeAnalyses.*` and `activeServers.*` commands from the palette, without an item selected, only say that nothing is selected or fail.
- Conditions inside `${}` or an f-string do not add complexity (4.6 % of the functions of TypeScript have one).
- Small: the `else` of a Swift `guard`, a `do` without braces, a Python function that ends in a nested one, and a regular expression with `&&`.
- Whoever moves the movie sees the title change only when the chart stops moving. After a frame that fails, the panel can name that frame until the next move.
- A drill-down whose data file fails to load leaves the table empty until the next jump.
- Dependency graph: Rust `mod x;` gives no edge, browser scripts without imports no longer reach each other by name, and `./Button` does not find `Button.ios.tsx`. In Vue and Excalidraw some calls are still not the ones the compiler sees.
- On Linux, a file with a backslash in its name is missing from the working copy of a comparison.
- Two functions with the same name and number of parameters: inserting another one above can mark the others as modified.
- Bars, cylinders and pie keep one element per name (by design); the labels are huge with one or two bars, and negative heights are drawn upwards (BabiaXR).
- Visualize Data: a field name with `;` is only drawn by Boats, and it does not read CSV.
- A comparison calls a file unchanged if its edit leaves every metric and its size equal (20 of 295 in mall, reworded comments).
- On Windows, an old commit with a file name that Windows forbids would make that revision fail (seen by reading).
- The README describes the menus of 1.2.1.
- `excludedFolders` ignores a path or a pattern without telling. The settings of the paused features do nothing and do not say it.
- DOM visualization: linked style sheets and images are not loaded, and a page of more than about 670 px goes under the floor.
- An export opened with a double click, without a server, stays at "still rebuilding its geometry". Its README says that it needs a server.
- Scala: a second list of parameters on its own line hides the function, and macros confuse the reader. C#: `global using` gives no edges.
- Closing an analysis in the middle of a comparison can leave some megabytes until the next start.
- The note about the largest rows is one for the two charts of a comparison, and counts the first one that is cut.
- A chart type picked while a comparison is still opening changes the hidden normal chart.
- BabiaXR writes errors of `removeChild` and of a `NaN` radius to the console, without a visible effect.
- Generated files that a `.gitignore` leaves out are analysed.
- C++: a function with a macro between its parameters and its body is not counted.
- C: definitions in the K&R style and functions that return a pointer to a function are not found (52 of 8,049 in OpenSSL). Go: types declared in a group. Kotlin: a name declared for several platforms links to one of them.
- Reset All Visualizations with one of them open leaves its server running, and its page says "File Not Found" when it is loaded again.
- Without a Python environment, what is saved meanwhile shows after the next save.
- Rare forms in several languages: shell functions without braces, `operator const char*()` and a function that is one `try` in C++, `extension` blocks of C# 14. Classes written inside a long text are counted in Swift, Kotlin, Dart and Python.
- Agent Flow: `rm -f` of a file that does not exist counts as deleted, and `git checkout -- file` is not shown.
- The comparison picked in the first half second goes back to the normal view with a message. The second click works.
- The search of the LivePanel also looks at numbers that are not on screen.
- Over 5,000 files, only the notification at the start says that some are left out: not the scene, its guests or the exports. Saving one of them brings it in.
- The page for the headset tells to press the VR button also for a LivePanel, which has none.
- Inheritance of Python, Ruby, Solidity, Rust and Go never appears in the dependency graph. It would be new.
- A base class nested in a type of another file (`Filter.Listener`) gives no arrow, nor do the anonymous objects of Kotlin.
- Calls are best effort: C# usings relative to a namespace, PHP functions outside a class, C++ `Type::method(`, functions made by C macros and variables of Ruby whose class is guessed can be missing or go to the nearest file.
- The warnings of a closed analysis stay in Problems until the window closes.
- Visualize Data: a list inside of an object (GeoJSON, `{results: [...]}`) offers only the outer fields. Texts with % or a currency are not numbers. "912.345.678" is read as a number, also when it is a telephone. Pie, donut and cylinders leave out negative rows without saying so. An open scene does not follow a save of the file.
- Visualizations that are stored keep the scene code of the version that made them.
- "Analyze File (XR)" on an HTML file points to LivePanel and not to Visualize DOM. LivePanel opens it, and a `.md`, as language "Unknown" with zeros.
- The Python set-up without internet shows the raw text of pip.
- Agent Flow shows 0 lines for an edit of a notebook.
- DOM visualization: white text on the dark background of its parent appears as a white blank.
- C# files with two namespaces, constructors with their full name (`new A.B.Cart(`) and `<Using>` of a `.props` file imported by its path give no link.
- Kotlin extensions called without a dot from their own package, and Ruby constants reached through a base class, can give no link. In libgit2, 143 calls that are macros on Unix go to `posix_w32.c`.
- Perl with a table of 30,000 elements takes 35 s to parse.
- The own types of TypeScript (`Omit`, `Record`) appear as external packages.
- When the Python environment breaks with VS Code open, the message gives no next step. Verify in the side bar repairs it.
- "Analyze File" without an open folder says its message twice.
- Hotspots and "Measure Again" use the scene of the first folder without saying which one it is.
- All the third-party packages of Go that live in GitHub are one node, "github". A test keeps it so.
- The time in the header of the LivePanel of a file is the date of the file, and it does not say so.
- "Files by Language" also counts the files that are not supported.
- For a file outside every scene, the message says that no folder scene is running, also when another folder has one.
- A folder of more than 5,000 files cannot be compared by revision. The message says it.
- A file that changes and goes back to the same content within half a second can keep its old row until the next change (seen by reading).

## Decisions for the maintainer

1. ANA-B8 and ANA-B11, from the cleanup, are still as they were.
2. Blank lines inside comments are subtracted twice from the lines of code (1.2 % of them in Django). Fixing it changes published numbers.
3. `//` inside a template string counts as a comment line, and a C++ `enum class` counts as two classes. Same reason.
4. Saving a style sheet or a `.jsx` file brings it into a live folder analysis, and a new analysis does not include it. A test keeps it so as a decision of 1.3.0. A pull or a change of branch does the same with every style sheet it touches: listmonk goes from 255 to 259 files and from 52,204 to 55,064 lines (5 %) until the next new analysis. petclinic goes from 4,339 to 13,881 lines, for one generated CSS file.
5. With several folders open, Project Structure and Files by Language show only the first.
6. A Python error blocks the whole side bar, Agent Flow included, which does not need Python.
7. The theme chosen in the LivePanel is lost when the page is loaded again: the configured one wins.
8. The clock of the LivePanel is the date of the newest file, without a label. It reads like the time of the analysis.
9. Go counts `type X struct` twice, Swift and Kotlin getters are not functions, and `.jsx` is not analysed. All are definitions, not errors.
10. The LivePanel colours complexity from 5, 10 and 20, and the analyzer calls it high over 10 and critical over 25.
11. The changes of a turn in the IDE use the average of the files, not of the functions.
12. A closure of Go is a function of its own, and the specification says so only for JavaScript, TypeScript and R.
13. A Shell script shows 0 classes instead of "not supported".
14. Visualize Data does not work in the published 1.2.1. Waiting for 1.3.0 or publishing a 1.2.2 with that fix is a choice.
15. **Source code in folders called `log`, `cache`, `build`, `bin`, `env` or `target` is left out, and nothing says so.** Django has 17 such files (`core/cache`), Kubernetes 218. Asking Git which files are tracked would tell them from generated ones, but it is new behaviour.
16. The model of a page hangs from 2 m, so long pages go under the floor. Raising it, or making it smaller, changes how it looks.
17. `class_name` with `extends` of Godot counts as two classes, and the structs and enums of Solidity as none.
18. **Bars, cylinders, maps, bubbles and pies draw one element per name, the largest file.** A project with one folder per page, each with its `script.js`, shows a single bar, and nothing says why. The city shows them all. Adding the folder to repeated names would solve it. It is a rule since 1.2.0, held by two tests.
19. In a VS Code that runs in the browser (code-server), a scene does not open with HTTPS, and with HTTP it has no live updates, because the pages do not know the prefix of its proxy. The desktop VS Code with a remote folder looks right, by reading only.
20. The lens of the risk, the project briefing and the MCP server read the data of the classic view, which rests while the scene shows another one. Only the MCP server says so. Keeping it always fresh costs a measurement per save.
21. Claude Code now records the exact change of the files that a Bash command writes (`bashEditDiff`). Agent Flow does not use it: it would give those lines, but it is new behaviour.
22. In Lua, every `local x = {}` counts as a class since 1.0 (277 in Penlight).
23. Who comes from 1.2.1 keeps `remoteAccess.enabled: true`. It was the default of 1.2.1 and not a choice, so each analysis still offers the Internet link that #1226 turned off for new people.

## Not verified

- macOS: nothing ran there. Windows: only the test suites, on GitHub. Long command lines, renames over open files and drive letters were tested by simulation.
- A disk that is really full, Git in another language, and a slow network during the set-up.
- Scenes with a headset.

## Manual tests that are worth it

1. Windows: a comparison and a movie of a project with a long path have all its files.
2. Windows: open a project, switch auto-analysis on, change branch with many files changed. The scene follows.
3. Windows: historical comparison of `HEAD` with an unchanged working copy says that nothing changed.
4. Windows: export an analysis and open it. No folder of the user appears in its files.
5. Remove the Python environment of Code-XR and let it be set up again.
6. Visualize Data with a JSON file of your own: the chart is drawn.
7. Dependency graph of a project you know well: the arrows are the imports of its files.
8. DOM visualization of a page of yours: it opens without a freeze, with its parts one below another.
