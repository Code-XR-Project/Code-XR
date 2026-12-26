# K0: the Code-XR core without VS Code (#1101)

Question: can the analysis pipeline run in a plain Node process, with no
`vscode` module and no IDE, and serve the same XR scene?

**Answer: yes.** `spike/headlessSpike.cjs` (2026-12-20, removed once the kit existed; in Git at `d70ea2c36`) drove the compiled core
(`out/`) through a minimal `CodeXRHost` and served the analysis of
`packages/` at `http://localhost:3000` in 2.6 s, with a ready Python
environment. Creating that environment headless took 7.4 s.

## What the core needed from a host

| Need | How the kit meets it |
|---|---|
| `initializeHost(host)` before anything else | `HeadlessHost` (`src/host/headlessHost.ts`) |
| `initializeSettingsAccessors(context)`, or the first analysis throws "Settings accessors not initialized" | `KitRuntime` calls it once per process with a settings object |
| The analysis mode id is `'XR'` (not `'xr'`) | `orchestrateAnalysis(target, 'XR', 'directory', context, deep)` |
| A way to learn the scene URL | `setLaunchNotifier`: the runtime resolves its pending launch from it |
| Server settings without the VS Code settings UI | `ServerSettingsManager` over a JSON file; `setServerBindHost('127.0.0.1')` unless `--lan` |
| Consent prompts (Python environment, downloads) | `notifier.confirm`: yes only after an explicit yes (TTY prompt, `--yes`, or `setup_python: true` from the agent) |

## Findings that shaped the kit

- The core's `host` seam was enough: no core file had to change to run
  headless. The only core additions are the shared action tools (K2) and MCP
  resources support (K5).
- The scene HTML loads A-Frame and BabiaXR from CDNs (aframe.io, unpkg). An
  MCP App cannot (its default CSP allows no network), so the in-chat view is a
  separate, self-contained Canvas2D city rather than the scene itself.
- In this container the tree-sitter parser download failed (TLS through the
  proxy). The analysis still ran: those languages fall back to the pattern
  analyser. Not a kit problem.
