# Drill-down: manual test guide

Epic #333. Design and pipeline: `apps/vscode-extension/docs/features/DRILL_DOWN_XR.md`.
Each step says what to do and what you should see. About 10 minutes.

## Setup

1. Open a real project in VS Code (Code-XR's own repository works well).
2. Run **Code-XR: Analysis > Analyze Project (XR, deep)** and open the scene in the browser.
3. Wait for the city on the table. Under the table's front edge there is a dark bar: `<`, `>`, `Home`, one crumb with the project name, and the line *Select a building or a district and choose Analyze to drill into it.*

## 1. Jump into a folder

1. Rest the pointer on a building for a moment: a preview card appears over it with *File: <name>*, its path, its three metrics (height, area, colour) and the hint *Click to pin*. It has no buttons. BabiaXR's white legend does not appear.
2. Move the pointer off the building: the preview disappears at once (no lingering). Slide the pointer along several buildings: the preview follows from one to the next, never more than one at a time. Sweeping quickly across the city opens nothing.
3. Click a building: its card is pinned, now with X, **Analyze file**, **Analyze folder** and **Open in editor**. Click two more buildings: three cards stay open side by side, each joined to its building by a thin blue line. Hovering another building still shows its preview, in front of the pinned cards.
4. Click one of the pinned buildings again: its card closes. Press X on another: only that one closes. (Up to six can be pinned; a seventh replaces the oldest.)
5. Walk around the table (or move the camera): every card keeps turning to face you. With a second person in the room, each sees the cards they opened facing them.
6. Look at the controller at the table's corner: above its title a purple plate names the project folder (what the controller is driving).
7. Click a district (a green plate) of the city: its card is pinned above the city: *Folder: <name>*, its path, and **Analyze folder**.
8. Press **Analyze folder**. Expected (every open card closes):
   - The table switches in place to the city of that folder only (no page reload; in VR the session stays open). The table changes to a deeper blue.
   - The bar shows `project > ... > folder` and a line such as *53 files: all up to date, nothing analysed.* Every file of a project analysis is reused, so this jump is instant.
   - The controller at the table's corner is still the analysis controller (chart type and metrics), and its purple plate now names that folder.
9. In the controller, pick another chart (Bar Chart) or another metric: the drilled city redraws with it, still showing only that folder. Pick Babia Boats again to go on.

## 2. Jump into a sub-folder, then a file

1. Click a district of the drilled city, then **Analyze folder** on its card: the table shows that sub-folder.
2. Click a building, then **Analyze file**: the table shows the functions of that file (file analysis). The line says *N functions: freshly analysed.* The controller's plate turns green with the file name, and the controller switches to the fields of a file analysis (lines, complexity, parameters...). No yellow note: pick another metric or another chart and the functions redraw with it. Resting the pointer on a function previews its card; a click pins it.
   - Back to a folder: the plate turns purple again and the controller has the folder metrics you had chosen.
3. **Open in editor** on the card opens the file in VS Code (local scene only).

## 3. Go back up

1. `<` (Back) returns to the previous target; `>` (Forward) goes forward again.
2. Any crumb jumps to that folder; the `...` crumb jumps to the deepest hidden folder.
3. **Home** returns to the classic analysis of the project. Back from Home returns to where you were.
4. Choosing **Classic analysis** from the Analyses menu also counts as Home.

## 4. Only what changed is analysed

1. Drill into a file (step 2). Go Back, then Forward to the same file: *up to date, nothing analysed* (from the cache).
2. Stay drilled into that file, edit one of its functions (or add one) and save. Within a few seconds (the auto-analysis delay of the settings) the functions redraw with the change, and you stay on the file.
3. Go up to its folder, edit another file of that folder and save: the folder's city redraws (that building changes height), still on the folder. Press **Home**: the classic city has the change too.
   - Click a few buildings before saving: after the redraw no grey BabiaXR legend appears, only our cards.
4. Drill into a folder that is **outside** the analysed folder but inside the workspace (analyse `src/` only, then press the project crumb): the first time a loading card appears over the table (*Analyzing folder ...*, with the elapsed time) and the line says *X reused, Y analysed*. Jump there again: nothing is analysed. Edit a file of that outside folder and save: it redraws too.

## 5. Shared room

1. Open the same scene in a second browser tab (or join from a headset).
2. Drill in one tab: the other follows (same table, same bar).
3. A tab opened later joins on the drilled view.

## 6. In the movie and the comparison

1. Analyses > **Project evolution**, and generate the movie. The bar appears under the table's front edge, below the name of the commit.
2. Click a building: its card has **Analyze file** and **Analyze folder**. Press **Analyze folder**: the same frame shows that folder only, and Play goes on from there.
3. Click a building and press **Analyze file**: the functions of that file, as they were in that commit. Play it from the start: the functions appear and grow. In the commits before the file existed, a sign says *<file> is not in this version*.
4. `<`, `>`, the crumbs and **Home** work as in the classic analysis. Home gives the whole movie back, on the same frame.
5. Analyses > **Historical comparison**, and compare two commits. Click a building on either side and press **Analyze file**: both sides show its functions, each in its version.
6. Pick another chart in the controller, go to the classic analysis and come back: the comparison is still on the file, with that chart, and the classic city is as it was.
7. With a second person in the room, both see every jump and every pinned card.

## 7. From the editor

1. With the scene running, right-click a folder or a file in the Explorer (or in an editor) and choose **Code-XR: Analyze in XR Scene**.
2. The scene switches to it. With no running scene that holds the path, VS Code says so.

## 8. Refusals

1. In a scene exported to a folder (offline copy), pressing Analyze shows *Drill-down needs the live Code-XR session* on the bar.
2. A target outside the workspace is greyed out on the card (*Outside <project>*).

## Known limits

- The cards need a chart that marks its elements (boats, the default). With a flat chart the drilled data still draws, but hover and clicks open no card.
- Open in editor only reaches files inside the analysed folder.

## Screenshots

`/mnt/project-files/xr-drilldown/screenshots/` (real analysis of Code-XR's own `src/`, 351 files): home, folder card, drilled `src/core/server`, sub-folder `server/analysis`, file card, drilled `httpServer.ts` (57 functions), Back. Round 4 (hover preview, several pinned cards): `screenshots/round4/`.
