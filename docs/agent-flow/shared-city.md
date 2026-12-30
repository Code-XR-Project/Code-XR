# One city for every analysis

Issue #1567. The city that Agent Flow draws is a component of its own, and it is the default chart of the classic analysis, the drill-down, the historical comparison and the project evolution. Babia Boats can still be chosen.

## What it shows

| What you see | What it means |
|---|---|
| Ground a building takes | The **area** metric, proportional to it |
| Height | The **height** metric, proportional to it |
| Colour | The **colour** metric: green for the low numbers, then yellow, orange and red for the high ones. A text field gets one colour per value. Grey: no value |
| Lit windows | The **windows** metric, one window per unit. Without that metric the windows are decoration |
| Light of the building | The **glow** metric |
| Terraces, their colours and names | The folders, as in [districts.md](districts.md) |

- The colours start at the number a quarter of the buildings do not pass, and end at the one that 95 of every 100 do not pass. Everything below is green and everything above is red. With the maximum instead, one huge file would leave all the others green; with the minimum, a few files with nothing to measure (0) would leave the best of the others yellow (#1570).
- Window style, plan and rooftops come from the path of the file and mean nothing, as in [buildings.md](buildings.md).
- Click a building or a folder to keep its card. Everybody in the room sees it.

## Scales

- A city fills the zone of its table and is never stretched, so a height always reads the same in one scene.
- Both sides of a comparison share one scale (#1562): the same number has the same ground, height and colour on both.
- Each side of a comparison takes its whole half of the table (#1578). Its folders are packed for the shape of that half instead of following the spiral, which left more than half of it empty on some projects.
- When one version is much smaller than the other, its terraces take the whole half and its streets are wider: the size of a terrace is not compared between the sides, the size of a building is.
- A folder keeps its colours on both sides of a comparison and from one commit of the movie to the next. In the movie each commit has its own scale of numbers, as before.

## When the data changes

A saved file, another commit of the movie, another metric in a dimension: the city goes from what is on the screen to the new one in two seconds (#1574).

1. The buildings whose own numbers changed light up, unless they are more than three and more than 15 of every 100: then it would say nothing.
2. What was deleted sinks into the ground.
3. Everything slides to its new place at the same time, terraces and buildings together, so a building never leaves its folder. One that travels further than its own size goes low on the way, not through the others.
4. Heights settle, and what is new rises.

- Every moment is a point between two plans that fit the table, without overshoot: nothing leaves it or bounces.
- A change in the middle of another starts from what is on the screen.
- With "Reduce motion", and on a table of another size, the new city stands at once.
- `transitionAt(from, to, t, ground)` in `CodeXRCityRuntime` is that movement alone, for whoever draws a city of their own.

## Where it is

- `templates/components/codexr/city/codexrCityRuntime/`: see `COMPONENTS.md`.
- `src/core/charts/cityDimensions.ts`: the five dimensions, shared with Babia Boats.
- `src/core/charts/chartPresentation.ts`: the `city` profile, with the fit `self`.

Settings saved before 1.3.0 always named a chart, also when nobody chose one. Babia Boats was that default, so it is read as the city once. Choosing Babia Boats again keeps it.

Tests: `test/analysis/codeCity.test.cjs` and `test/manual/collaboration-e2e/shared-interactions.cjs` (`charts`).
