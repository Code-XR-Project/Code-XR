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

## Numbers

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
- `activeAnalyses.*` and `activeServers.*` commands from the palette, without an item selected, only say that nothing is selected or fail.

## Decisions for the maintainer

1. ANA-B8 and ANA-B11, from the cleanup, are still as they were.
2. Blank lines inside comments are subtracted twice from the lines of code (1.2 % of them in Django). Fixing it changes published numbers.
3. `//` inside a template string counts as a comment line, and a C++ `enum class` counts as two classes. Same reason.
4. Saving a style sheet or a `.jsx` file brings it into a live folder analysis, and a new analysis does not include it. A test keeps it so as a decision of 1.3.0.
5. With several folders open, Project Structure and Files by Language show only the first.
6. A Python error blocks the whole side bar, Agent Flow included, which does not need Python.

## Not verified

- Windows and macOS: nothing ran there. Their fixes were tested by simulation: long command lines, renames over open files, line endings, drive letters.
- A disk that is really full, Git in another language, and a slow network during the set-up.
- Scenes with a headset.

## Manual tests that are worth it

1. Windows: open a project, switch auto-analysis on, change branch with many files changed. The scene follows.
2. Windows: historical comparison of `HEAD` with an unchanged working copy says that nothing changed.
3. Windows: export an analysis and open it. No folder of the user appears in its files.
4. Remove the Python environment of Code-XR and let it be set up again.
