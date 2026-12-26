# CLAUDE.md — Code-XR Operating Guide

## What this project is

**CodeXR** (`code-xr`, published by `aMonteSl`, GPL-3.0) is a VS Code extension that analyzes source code and visualizes the metrics in extended reality. The pipeline: a **Python backend** (its own code-metrics analyzer since 1.2.1, which replaced Lizard; 28 languages; run in a venv the extension manages) produces JSON → **BabiaXR/A-Frame templates** turn it into an XR scene → **local HTTP/HTTPS servers with a WebSocket live channel** serve it to a browser or headset. Three analysis modes share the pipeline: XR scene, LivePanel (2D webview), and DOM visualization. It also offers collaborative XR sessions and opt-in cross-network sharing via Cloudflare tunnels.

Current work: **v1.3.0** (unreleased): the extension, the Code-XR IDE and the Agent Kit (`/code-xr`), three hosts of one shared core (`apps/vscode-extension/src/core`). Every feature works in all the hosts it makes sense in, with its logic once in the core and a thin adapter per host. What is done and what is next lives in the GitHub issues of the organization's board and in the CHANGELOG's `[Unreleased] 1.3.0`; `.claude/docs/V1.3.0_STATUS.md` says where each thing is recorded. 1.2.1 shipped on 2026-11-27: `V1.2.1_STATUS.md` and `v1.2.1/` are historical records.

**Branches (since 2026-12-21, #1117):** `v1.3.0` is the base of all current work: the extension, the shared core, the Code-XR IDE (`apps/ide`) and the Agent Kit (`apps/agent-kit`) live there together. Each feature gets its own branch off `v1.3.0` and goes back into it by PR: `feature/agent-kit` (the Claude Code `/code-xr` kit), `feature/ide` (the IDE), `feature/agent-flow` (the Agent Flow analysis); a new feature gets a new `feature/<name>`. The `experimental/*` branches are retired. `master` only receives a release, and only when Adrián says so.

## Repository layout (monorepo) — read before using any path below

Since 2026-11-25 this is an **npm-workspaces monorepo** (details: `docs/monorepo.md`):

| Path | Content |
|---|---|
| `apps/vscode-extension/` | The extension (workspace `code-xr`): `src/`, `test/`, `templates/`, `examples/`, `resources/`, `scripts/`, `docs/` (not shipped since 1.2.1), `package.json`, README/CHANGELOG |
| `backend/src/`, `backend/tests/` | The Python backend (was `src/code_analysis/python/`) and its suites (was `test/python/`), with their fixtures (`backend/tests/fixtures/`) |
| `backend/manual_test/`, `backend/scripts/` | The per-language analysis corpus for `npm run test:analysis` (was `manual_test/`) and the backend's tools (the `test:python` / `test:analysis` / `lint:python` runners, `report-manual-metrics.py`) |
| `apps/ide/` | Code-XR IDE (Tauri 2 + a Node sidecar + Monaco; Rust core in `apps/ide/src-tauri`), workspace `code-xr-ide`, epic #11 — read `apps/ide/README.md` before touching it (process split, security baseline, IPC contract) |
| `apps/agent-kit/` | Code-XR Agent Kit (workspace `code-xr-agent-kit`, epic #1100): the `codexr` command, its MCP server with the in-chat city, and the Claude Code plugin — the core without VS Code or the IDE; read `apps/agent-kit/README.md` |
| `packages/` | Small shared packages both apps use without the core: `connectors`, `experiment-mode`, `local-models`, `mcp-config`, `user-preferences` (see `packages/README.md`) |
| root | `package.json` (workspaces + mirrored scripts), the only `package-lock.json`, `media/`, `pages/`, `.github/`, `.claude/`, `.vscode/`, `docs/` |

**Path convention for everything in `.claude/` written before the move:** `src/…`, `test/…`, `templates/…`, `scripts/…`, `docs/…` mean `apps/vscode-extension/<same>`; `src/code_analysis/python/…` means `backend/src/…`; `test/python/…` means `backend/tests/…`; `manual_test/…` means `backend/manual_test/…` and `test/fixtures/dependency-languages/` means `backend/tests/fixtures/dependency-languages/` (both moved in 1.2.1). Run `npm ci` and the commands below from the repository root; each script delegates to the extension workspace.

## Context system — read this first

**Start every session at `.claude/docs/INDEX.md`** and read only the documents mapped to your task type. The knowledge base:

| Doc | Content |
|---|---|
| `.claude/docs/INDEX.md` | Task → reading-list navigation; folders to avoid |
| `.claude/docs/ARCHITECTURE.md` | Pipeline, activation flow, module map, cross-module contracts |
| `.claude/docs/DEVELOPMENT.md` | Scripts, launch configs, test layers, packaging |
| `.claude/docs/PYTHON_ANALYSIS.md` | Python backend + field-schema contract |
| `.claude/docs/XR_COMPONENTS.md` | Scene generation, browser runtimes, chart system |
| `.claude/docs/V1.3.0_STATUS.md` | Where the state of 1.3.0 is recorded, and the second cleanup (`docs/cleanup/2026-12/`) |
| `.claude/docs/V1.2.1_STATUS.md` | Historical record of the closed 1.2.1 cycle |
| `.claude/docs/v1.2.1/ROADMAP.md` | The closed v1.2.1 cleanup programme: decisions, per-commit protocol, commit-by-commit tables per wave. Siblings: `AUDIT.md` (220 findings — grep it, never read it whole), `DESIGN_GUARDRAILS.md`, `DESIGN_STRUCTURAL.md`, `CRITIC_REVIEW.md` |
| `.claude/docs/V1.2.0_STATUS.md` | Historical record of the closed 1.2.0 cycle; source of carried-over debt |
| `.claude/docs/AI_WORKFLOWS.md` | Playbooks: feature, bug fix, refactor, docs, release prep |

## Development commands

| Command | Purpose |
|---|---|
| `npm run compile` / `npm run watch` | webpack build → `dist/` (also copies the Python backend; `templates/` and `examples/` ship from the package root, not from `dist/`) |
| `npm run typecheck` / `npm run lint` | tsc --noEmit / ESLint over `src/`, `test/`, `scripts/`, the standalone `templates/` runtimes and the config files |
| `npm test` | **Default gate**: typecheck + lint + compile-tests + unit tests of the extension, then the legacy-shell gate + typecheck + lint + unit tests of the IDE |
| `npm run ide:dev` / `ide:smoke` | IDE rebuilt and restarted on every change / build the IDE (bundles + Rust core, needs the Rust toolchain) and launch it hidden to check the security baseline from inside the real window |
| `npm run test:unit` | Node native runner over `test/**/*.test.cjs` (not Mocha) |
| `npm run test:python` (= `test:backend`) / `test:analysis` / `test:all` | Python suites in `backend/tests` / per-language end-to-end metrics / everything |
| `npm run lint:python` | `ruff check` over `backend/` (config `backend/ruff.toml`, ruff pinned in `backend/requirements-dev.txt`); lint only, never a formatter |
| `npm run package:vsix` | Build the installable `.vsix` |
| F5 "Run CodeXR Extension" | Isolated Extension Development Host (staged under `.vscode-test/dev-extension`) |

Full matrix and manual-validation flow: `.claude/docs/DEVELOPMENT.md`.

## Project skills (`.claude/skills/`)

| Skill | Use when |
|---|---|
| `verify` | Before declaring any change done — routes to the narrowest test script, then the `npm test` gate, then the F5 flow |
| `session-close` | Ending a session — status doc + CHANGELOG + doc sync + commit hygiene checklist |
| `runtime-component` | Touching JS/CSS under `templates/components/` — injection paths, load order, required tests |
| `add-language` | Language-support changes — Python contract ↔ TS metadata sync, fixtures, test matrix |
| `capture-media` | Producing README/website screenshots — drives a real running analysis with Playwright and reviews every shot (list in `media/SHOTLIST.md`) |
| `cleanup` | Any cleanup, dead-code removal, file split, lint tightening or size optimization — proof-before-delete rules and the measurement ritual |

## AI workflow rules

1. **One feature, bug, or refactor per session.** Finish and validate before starting the next. In a cleanup the unit is the **commit**: one finding = one bisectable commit, gate after each.
2. Run `npm test` (plus the narrowest specialized script for the touched area) before declaring anything done. Never claim behavior works without a test run or the F5 flow. `lint` inside that gate fails on any error and on warnings over the recorded `--max-warnings` budget.
3. Work on a `feature/*` branch off `v1.3.0` (or `v1.3.0` itself for cross-cutting fixes); never commit directly to `master`.
4. Label claims: confirmed / self-assessed (docs claim it) / inferred / open question. Docs' status labels ("Implementado") are self-assessments, not verified facts.
5. When a change lands that a person can notice, add it to the CHANGELOG's `[Unreleased] 1.3.0` in the same session. Architecture changed → `ARCHITECTURE.md`; tooling changed → `DEVELOPMENT.md`; doc added → `INDEX.md`.
6. **A cleanup is behaviour-neutral**; a bug found on the way is its own `fix:` commit, with a test that failed first. Deadness is proved by grep, never assumed from a filename. Code Forecast, Alternative Futures and what hangs from them are **paused, not dead** (`core/analysis/launch/pausedFeatures.ts`, #1113).
7. **Look for a shared helper before writing one**: paths inside a folder, whole-file writes, queues, the `git` command, JSON of somebody else, HTML text and the language tag are in `core/common/`.

## Safety rules

- **Never edit**: `dist/`, `out/`, `output/`, `artifacts/`, `.vscode-test/`, `node_modules/`, `tsconfig.tsbuildinfo`. (`dist/` contains a copy of the Python backend — the source is `backend/src/`.)
- **`templates/**`, `examples/**` ship inside the VSIX** (`docs/**` stopped shipping in 1.2.1) (package.json `files` allowlist; there is no `.vscodeignore`). `.claude/**` does not ship. Think before adding files to shipped folders.
- Command IDs must be unique — `assertUniqueCommandIds` (`src/platform/commands/commandRegistry.ts`, called by `src/app/commands/registerAllCommands.ts`) throws on duplicates.
- JS under `templates/components/` is injected into user-facing generated scenes; treat changes there like shipping frontend code (and respect the load order in `templates/components/COMPONENTS.md`).
- Project principles (roadmap exit criteria): no telemetry, no network calls or downloads without explicit user consent, server-validated admin operations.
- Don't delete or rewrite existing docs; open an issue for an inconsistency instead.

## Context management

- Never scan `node_modules/`, `dist/`, `out/`, `output/`, `artifacts/`, `.vscode-test/`, `package-lock.json`.
- `src/core/analysis/` + `src/features/analysis/` are large and `package.json` is ~1,000 lines — navigate via the module map in `ARCHITECTURE.md` and targeted Grep, never wholesale reads.
- Long-form knowledge lives in `.claude/docs/`, decisions live in the repo (status doc, CHANGELOG) — not in chat history. If you learn something durable, write it into the right doc before the session ends.
