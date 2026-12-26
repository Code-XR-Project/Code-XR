# Report: second cleanup (December 2026)

Epic #1239. Before: `c12b9c8a3`. The audits, the list and the rules are in [README.md](README.md); each part has its own report.

## Result

| Lines | Before | After | |
|---|---|---|---|
| Extension and shared core (`apps/vscode-extension/src`) | 105,889 in 621 files | 98,875 in 582 files | -7,014 |
| XR scene (`templates`, JavaScript) | 76,685 | 76,099 | -586 |
| Agent Kit (`apps/agent-kit/src`) | 4,517 | 4,602 | +85 |
| IDE (`apps/ide/src`, TypeScript) | 109,751 | 108,256 | -1,495 |
| Python backend (`backend/src`) | 8,843 | 8,609 | -234 |

- **Nothing was taken away.** Commands, settings, stored keys and message texts are the same, except the texts that a fixed bug corrected. The paused features (Code Forecast, Alternative futures, briefing, file risk, Ask This File) are still there with their tests.
- **One copy instead of several**: `core/common/` has the paths inside a folder, whole-file writes, queues, the `git` command, JSON of somebody else, HTML text and the language tag. The scene's analysis modes share one shell; every scene runtime is one row in `sceneAssets.ts`.
- **Big files by subject**: the IDE's chat service (3,756 to 1,990 lines), its chat view (1,645 to 979) and its message router (624 to 220), the kit's runtime and the scene's common runtime.
- **Bugs**: the ones each part lists, every one with a test that failed first. Those of the extension are in the CHANGELOG.
- **Two browser harnesses that failed before the cleanup pass again**: the Agent Flow director and the briefing tour.

| Part | Report |
|---|---|
| A. Servers and Agent Kit (#1240) | [part-A.md](part-A.md) |
| B. Analysis, sidebar, backend (#1241) | [part-B.md](part-B.md) |
| C. XR scene (#1242) | [part-C.md](part-C.md) |
| D. AI agents and voice (#1243) | [part-D.md](part-D.md) |
| E. IDE (#1244) | [part-E.md](part-E.md) |
| F. Common utilities, guides (#1245) | [part-f.md](part-f.md) |

## Tests, all joined

Extension 2,722 pass. IDE 1,874 pass, 1 skipped. Agent Kit 137 pass, 1 skipped. Types and lint clean. The independent comparison is in [before-after.md](before-after.md): no regression, 30 fixed bugs, 11 differences nobody can notice.

The full Agent Flow harness still fails where it failed before (the UFO's in-between positions, drawn too slowly without a graphics card); its sections pass one by one.

## To try by hand

The automatic tests pass on Windows too. Nobody has used the result by hand there, on macOS or with a headset.

1. **Analysis Settings** (sidebar): change a delay, a mapping and the theme, then Reset to Defaults and Load Profile.
2. **XR scene** of a file and of a folder: it opens, updates when the file is saved, and changes chart.
3. **LivePanel of a folder**, and a **DOM scene** while its page is saved several times.
4. **Export Analysis Folder** with the dependency graph and a few commits.
5. **Server Configuration > Configure**, beside the certificates.
6. **A scene shared by internet**: close the analysis and look at the guest's page.
7. **Agent Flow** on a real session, with a headset if possible: the city, a legend pinned on a floor, Record video, the replay, and talking to the chat.
8. **`/code-xr`**, its share and its stop.
9. **IDE**: open a folder, terminal, search, rename and move a file from outside, a chat that edits a file (permission, Keep and Undo), an image pasted in the chat, Changes.

## To decide

- `codexr --lan` serves the whole network without a key; the scene's own local link has one.
- IDE-15: the developer tools of the IDE can never be opened.
- ANA-B8: classes are counted as 0 in some extensions (`.mjs`, `.cjs`, `.pyi`, `.hxx`...), and comments in `.pyi`, `.pyw` and `.phtml`. Correcting it changes the metrics people already have.
- ANA-B11: a folder launched with auto-analysis off never follows changes, not even after turning it on.
- Opening a file from the LivePanel of a folder in VS Code: the rows never did it; it would be a new feature.
