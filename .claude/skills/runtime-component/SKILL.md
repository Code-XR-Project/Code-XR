---
name: runtime-component
description: Add or modify a browser-side runtime under templates/components/ (XR scene runtimes, LivePanel shared components) — injection path, load order, bundling, and the required tests. Use when touching any JS/CSS under templates/components/ or wiring a new component asset.
---

# Working on browser runtimes (`templates/components/`)

These files are injected into user-facing generated pages — treat them like shipping frontend code. TypeScript (extension host) and runtime JS (browser) **never share code**; the contract is injected globals, entity attributes, and JSON data files.

## Before writing code

1. Read `templates/components/COMPONENTS.md` — the authoritative inventory and **recommended load order**. Adding or reordering a runtime without updating it is a bug.
2. Read `.claude/docs/XR_COMPONENTS.md` for the generation pipeline (template → placeholder processing → runtime injection → per-session server).

## Two injection paths — know which one you're on

**XR scenes**: each runtime is a row of `XR_SCENE_ASSETS` in
`src/core/analysis/scene-assets/sceneAssets.ts`; the launch writes it beside the page, which loads it by name.
A new XR runtime needs: the JS under `templates/components/codexr/<component>/`, that row (`singleFile(…)` or `parts(…)`; also in `DOM_SCENE_ASSETS` if the DOM scene loads it), its script tag in `templates/xr/file/xr-visualization.html`, and a row in `COMPONENTS.md` at the right load position.

**LivePanel shared components**: files under `templates/components/livepanel/` are bundled by `LivePanelParser.processTemplateFiles` — shared JS is concatenated **ahead of** the template's own script into `main.js`, shared CSS ahead of the template stylesheet into `style.css`. No row in `sceneAssets.ts` involved. Anything you put there reaches every LivePanel template (file and directory) automatically.

## Constraints

- Generated pages are fully self-contained per analysis session — no new CDN/network dependencies without explicit user consent (project principle).
- Live reload arrives over the `/codexr-live` WebSocket; LivePanel is single-user (it never joins the room), XR collaboration uses the room's own WebSocket. Don't blur the two.
- Optional chaining, ternaries and regexes have been corrupted before by tooling stripping `?` characters (see V1.2.0_STATUS.md) — after bulk edits, sanity-check with `node --check <file>`.

## Tests (required, not optional)

- Every runtime has (or gets) a Node-runner test in `test/analysis/*.test.cjs` that executes the browser JS directly (`vm`-based DOM harness for LivePanel, direct execution for XR runtimes) — follow the pattern in `directoryLivePanelUi.test.cjs` or `codexrCommonRuntime.test.cjs`.
- Table/containment behavior: `npm run test:xr-harness` (Playwright). Project evolution: `npm run test:project-evolution-harness`.
- Finish with the `verify` skill flow (`npm test` + `npm run compile` + F5 when feasible).

## Never

- Edit anything under `dist/` (build output; the runtime reads `templates/` from the package root).
- Ship debugging leftovers — this JS lands in every user's generated scene.
