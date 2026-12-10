# Project Evolution anomalies: manual test guide

Issue #622. Design, statistics and runtime API: `apps/vscode-extension/docs/features/PROJECT_EVOLUTION_XR.md`, section *Anomaly markers (#622)*.
Each step says what to do and what you should see. About 10 minutes.

## Setup

1. Open a project with a real Git history in VS Code (Code-XR's own repository works well: it has large restructurings).
2. Open an XR analysis scene, switch to **Project evolution** from the Analyses menu, pick **Auto** and press **Generate movie**.
3. Wait for *Project evolution ready.* The anomalies are computed on the host while the movie is written; nothing is computed in the browser.

## 1. Markers on the timeline

1. Under the speed buttons the timeline bar now carries small diamonds above some ticks. One diamond per frame with at least one anomaly; its colour is the strongest anomaly of that frame:
   - orange: churn burst
   - red: complexity spike
   - yellow: file growth
   - green: files added
   - purple: mass delete
   - blue: mass rename
2. The diamond of the current frame is drawn larger.
3. Open **Field mapping**: the companion panel's bar shows the same diamonds at the same positions.
4. A project whose history is calm shows no diamonds, no anomaly section and no anomaly buttons. That is expected, not a bug.

## 2. The anomaly list

1. Below the *Files per frame* chart: a header *Anomalies (N)*, two buttons `< Anomaly` / `Anomaly >`, and up to five rows.
2. Each row is one frame, strongest frames first: a colour chip, `F<frame>`, the kind, `(+N more)` when the frame has several anomalies, and a one-line explanation (for example *+211 new files (99 -> 224 in total), 52.8x the usual frame*).
3. Click a row. Expected:
   - playback stops and the movie jumps to that frame;
   - the row is highlighted and the header adds *here: <kind>*;
   - the status line shows the explanation;
   - on a desktop screen, once the frame is drawn, the camera flies to the responsible buildings and stops framing all of them (#635, [docs/xr/fly-to.md](../xr/fly-to.md)). Press W or drag during the flight: it stops at once and the camera is yours. In VR the camera does not move; the highlight alone shows the buildings.

## 3. Jump between anomalies

1. Press `Anomaly >`: the movie jumps to the next frame that has an anomaly, skipping calm frames. `< Anomaly` goes back.
2. On the first anomalous frame, `< Anomaly` reports *No earlier anomaly.*; on the last, `Anomaly >` reports *No later anomaly.* The frame does not change.
3. In the companion panel, the same two buttons sit under the transport. Below them, one coloured line describes the anomaly of the current frame. The line is empty on calm frames.

## 4. Responsible buildings

1. On an anomalous frame, look at the city. The files behind the anomaly have:
   - a coloured outline;
   - a light tint;
   - a downward triangle floating above them, in the colour of the kind.
   At most 8 files per anomaly.
2. Hover or click a highlighted building: the usual card or preview opens. The beacons never catch the pointer.
3. Step to a calm frame (Next, Prev, Play, or a tick): every outline and beacon disappears at once. Step back and they return.
4. Change the chart or a metric in Field mapping while paused on an anomalous frame. After the redraw, the highlight comes back on the new buildings.
5. A *mass delete* anomaly lights no buildings, because those files no longer exist on that frame. The list and the overlay still describe it.

## 5. Overlay during playback

1. Press **Play**. On every frame with an anomaly, the floating overlay above the table shows a third line in the colour of the kind, with the explanation. On calm frames the line is empty.

## 6. Automated checks

From `apps/vscode-extension`, with Node 24:

- `node --test test/analysis/evolutionAnomalies.test.cjs`: detector unit tests. They check planted spikes, flat series, determinism, robust statistics, and that the anomalies are shipped in the result and the manifest.
- `node --test test/analysis/projectEvolutionRuntime.test.cjs`: the runtime holds no statistics and drops invalid anomalies.
- `node test/runners/run-project-evolution-harness.cjs`: browser harness. It plants a spike in frame 5, then checks the jumps, the highlight and the clear on seek, and writes `output/project-evolution-harness/screenshots/anomaly-frame.png`.
- Real showcase: `node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <path-to-a-full-clone>`, then `node test/manual/run-evolution-anomaly-showcase.cjs`. The screenshots go to `output/evolution-anomaly-showcase/screenshots/`.

Fly to (#635): `run-project-evolution-harness.cjs` clicks the first row (`CodeXRProjectEvolutionRuntime.focusAnomaly(0)`, the row's own handler, when the page has no controller panel) and checks that the camera lands on the framing pose looking at the centre of the responsible buildings' boxes, that `getAnomalyState().lastFlight` reports every building, and that W mid-flight hands the camera back. Stills: `anomaly-fly-before.png`, `anomaly-fly-after.png`.
