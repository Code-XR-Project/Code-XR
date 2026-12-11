# Dependency graph: architecture smells, manual test guide

Story #624. Design: [ARCHITECTURE_SMELLS.md](ARCHITECTURE_SMELLS.md). About 10 minutes.

## Setup

1. Open Code-XR's own repository in VS Code (it has real cycles and hubs).
2. Run **Code-XR: Analysis > Analyze Project (XR)** and open the scene in the browser.
3. From the analysis selector, open **Dependency graph** and wait for the folders on the table.

## 1. Turn the overlay on

1. In the dependency controller, the action row reads **Reset view | Smells: off | Re-analyze**.
   Hover *Smells*: the status line explains the three smells and says it is local to this device.
2. Click it: the button turns rose and reads *Smells: on*. A dark board appears left of the table:
   *Architecture smells*, a summary such as *2 cycles · 50 hubs · 17 SDP violations · 381 modules*,
   and eight ranked rows with a coloured severity bar (rose high, amber medium, grey low).
3. On the table: steel-blue rings around folders holding hubs (bigger for more dependents), thin
   rose rings under folders holding a cycle, amber edges for unstable dependencies.

## 2. Read and focus

1. Hover a row: the board's footer explains the smell in one line, in its severity colour.
2. Hover a ringed folder on the table: its normal card appears and the footer explains its worst smell.
3. Click a *CYCLE* row (page through with *Page 1/5 >* if needed): the graph opens the folder
   holding the cycle (`core/export` for exportManifest.ts <-> exportModeSelection.ts), only that
   smell stays drawn, as two rose lanes with small pulses travelling around the loop, and the first
   module is marked with the blue reveal cone and its pinned card.
4. Click the same row again, or **Show all**: every smell is drawn again.
5. Click a *HUB* row: the folder of that module opens and the module is pinned.
6. Fly to (#635), desktop only: after each row click the camera also flies to the smell (a cycle's whole loop, both ends of an unstable dependency, the hub) and stops framing it. Press W or drag during the flight: it stops there. In VR nothing moves; the marker and the pinned card show the module. Details: [docs/xr/fly-to.md](../xr/fly-to.md).

## 3. Comfort and budget

1. With the OS setting *reduce motion* on, reload: the cycle edges are drawn but the pulses do not move.
2. Set *Detail: focus* in the controller: fewer overlay edges are drawn on a dense graph.
3. Open a file (drill into its symbols): the board says smells are measured between files.
4. Click **Smells: on** again: board, rings and edges disappear.

## 4. Export and IDE

1. Export the analysis folder and open the copy: the overlay works the same (the report is
   inside `dependency-graph.json`).
2. In the Code-XR IDE, the same scene shows the same list (shared core + shared runtime).
