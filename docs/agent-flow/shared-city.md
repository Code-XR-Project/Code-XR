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
- A folder keeps its colours on both sides of a comparison and from one commit of the movie to the next. In the movie each commit has its own scale of numbers, as before.

## Where it is

- `templates/components/codexr/city/codexrCityRuntime/`: see `COMPONENTS.md`.
- `src/core/charts/cityDimensions.ts`: the five dimensions, shared with Babia Boats.
- `src/core/charts/chartPresentation.ts`: the `city` profile, with the fit `self`.

Settings saved before 1.3.0 always named a chart, also when nobody chose one. Babia Boats was that default, so it is read as the city once. Choosing Babia Boats again keeps it.

Tests: `test/analysis/codeCity.test.cjs` and `test/manual/collaboration-e2e/shared-interactions.cjs` (`charts`).
