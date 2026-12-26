# AI Workflows — Task Playbooks

> **Purpose**: How a Claude Code session (or any AI agent) should approach each type of task in this repository. These are process rules, not architecture — for "what the system is", see `ARCHITECTURE.md`.
> **Stability**: Stable — update when the team's process or the test matrix changes.

## Universal session rules

0. **Know the version's scope.** The active version is **1.3.0**; `V1.3.0_STATUS.md` says where its state is recorded.
1. **One unit of work per session** — one feature, one bug, one refactor, or one docs/release task. Finish and validate it before starting anything else. **Exception — a cleanup:** there the unit is the *commit*. One finding = one bisectable commit, with the gate run after each, and a red gate ends the session at the last green commit (`cleanup` skill §1).
2. **Start from `INDEX.md`** and read only the documents mapped to your task type. Do not scan `src/` broadly; `src/core/analysis/` and `src/features/analysis/` together are large.
3. **Distinguish claim levels** in everything you report and write: confirmed (you verified it), self-assessed (a doc claims it), inferred, open question.
4. **Validate before declaring done**: at minimum `npm run test:basic`; plus the narrowest specialized script for the touched area (matrix in `DEVELOPMENT.md`).
5. **End-of-session checklist**:
   - [ ] Relevant tests pass (say which ones ran).
   - [ ] The issue says what landed, what ran and what a person still has to try.
   - [ ] `CHANGELOG.md` `[Unreleased] 1.3.0` updated for changes a person can notice.
   - [ ] Architecture/development docs updated if their subject changed.
   - [ ] Work committed on a `feature/*` branch off `v1.3.0` (never commit directly to `master`).

## Playbook: new feature

1. Read: `ARCHITECTURE.md`, `V1.3.0_STATUS.md`, plus the area doc (`XR_COMPONENTS.md` and/or `PYTHON_ANALYSIS.md`) and any relevant `docs/*.md` feature doc.
2. Check the issue and its epic for scope decisions. The feature must work in every host it makes sense in (extension, IDE, Agent Kit): its logic goes in `src/core`, with a thin adapter per host.
3. Follow the per-feature module convention (`commands/` + `model/` + `runtime|services/` + `views/{items,interactions}`); register commands through the module's registration array consumed by `src/app/commands/registerAllCommands.ts` (IDs must be unique — `assertUniqueCommandIds` enforces this).
4. If the feature adds metrics or chart dimensions, plan the Python schema ↔ TS validator sync first (`PYTHON_ANALYSIS.md` → field-schema contract).
5. Add tests: unit `.test.cjs` in `test/<area>/`; runtime changes under `templates/components/` get a runtime test; consider a manual harness for visual behavior.
6. Validate: narrow test script → `npm run test:basic` → F5 manual flow (`DEVELOPMENT.md`).
7. Update: CHANGELOG `[Unreleased] 1.3.0`, the issue, and the area doc if the mechanism changed.

## Playbook: bug fix

1. Read: `ARCHITECTURE.md` module map to locate the subsystem; the area doc if the bug touches a contract seam.
2. **Reproduce first** — via the narrowest test script or the F5 flow. Write a failing test when feasible (`test/<area>/*.test.cjs` or `test/python/`).
3. Fix at the root cause; do not patch around watchers/session lifecycle without reading `core/analysis/session/analysisSession.ts` + `core/analysis/watchers/` behavior.
4. Validate: the new/affected test + `npm run test:basic`.
5. Update CHANGELOG (Fixed) and, if the bug revealed wrong documentation, correct the doc in the same session.

## Playbook: cleanup / optimization

Full procedure lives in the **`cleanup` skill** — invoke it. Summary:

1. Read `docs/cleanup/2026-12/README.md` (the last audit, what was left and why, the protocol). **One finding = one commit**; never fold two items together or add opportunistic extras (they destroy bisectability, which is the safety net of a cleanup branch). A characterization test and the reshaping it protects are two commits, test first.
2. **Prove deadness, never assume it — four checks**: zero importers · no name/path-string reference in `src/ templates/ test/ scripts/ webpack.config.js package.json` · registers no command · **no test reads the file as text** (about half the unit tests regex the source of `src/` and `templates/`). Grep `v1.2.1/AUDIT.md` for the file first: every area ends with a "looks dead but is ALIVE" list. Two known traps: a file can look dead and still register a command (`debugThemeProblem.ts` was one, removed in v1.2.1 W2-49), and `src/active_servers/views/` vs `src/views/active_servers/` is deliberate historical duplication (see §refactor rule 4).
3. Reshaping a file → characterize first. Before touching file F, `grep -rn "<basename>" test/ scripts/` and classify each pin (**G** permanent guard: keep, retarget the haystack if F is split · **S** shape pin: a behavioural characterization lands in a prior commit · **L** log-literal: the text survives verbatim). Two standards prove nothing was lost: **H1** (unreachable file deleted, or types-only change) = `dist/extension.js` sha256 identical on the production build; **H2** (dead declaration in a live file) = reviewed dist shrink. Precedent: `httpServer.ts` 2,102 → 487 lines with a byte-identical characterization diff.
4. Behaviour-neutral unless the CHANGELOG says otherwise. A bug found on the way is its own `fix:` commit, with a test that failed first.
5. Off-limits in a cleanup session: git history rewrites (the 1.03 GiB pack is *propose only* — it breaks every clone), removing 1.1.0 upgrade migrations or published `Legacy*` command aliases, deleting docs or rewriting their history sections (a line-level drift fix travels with the commit that causes it), a blanket `eslint --fix` or any Python formatter (tests pin import lines and quote styles), the XR field-schema contract.
6. Verify per the `verify` skill. Lint-config changes: land config + fallout together, never leave the gate red. Asset/`files` changes: `npm run package:vsix` and inspect the zip.
7. Record the number. `npm run guardrails:update` regenerates `test/tooling/guardrail-baseline.json` in the same commit — that diff is the item's before/after. Write it in the report of the cleanup. A cleanup with no measurement is a claim, not a result.

## Playbook: refactor

1. Confirm scope with the user first if the refactor crosses module boundaries or touches a contract seam (field schema, chart registry, command registration, component injection, SSE keying).
2. Read: `ARCHITECTURE.md` (esp. "cross-module contracts") + the area doc.
3. Refactors must be behavior-neutral: run the full relevant matrix before *and* after (`test:basic`, plus `test:python`/`test:analysis` if analysis is touched, harnesses if runtimes are touched).
4. Respect known duplication that is historical, not accidental — don't "clean up" aggregation wiring without tracing imports.
5. Update `ARCHITECTURE.md` if module responsibilities or seams moved.

## Playbook: documentation update

1. Read `INDEX.md` + the target doc. Check `V1.2.1_STATUS.md` → "Carried-over debt from 1.2.0" and the historical `V1.2.0_STATUS.md` → "Documentation debt" — your task may already be catalogued there.
2. Rules: never delete existing docs; record inconsistencies instead of silently rewriting history; keep `docs/*` (user-facing, mixed ES/EN) separate in tone from `.claude/docs/*` (internal, English).
3. Neither `docs/**` (since 1.2.1; the README links it on GitHub) nor `.claude/**` ships in the VSIX.
4. An inconsistency you do not fix gets an issue. The status docs of closed versions are historical records.

## Playbook: release preparation

1. Read: `V1.3.0_STATUS.md` and `DEVELOPMENT.md` (packaging).
2. Resolve every open issue of the version that asks for a manual test.
3. Reconcile docs: README "What's New" → the release's content; CHANGELOG `[Unreleased] 1.3.0` → its real release date; roadmap statuses; language-count claim fixed against `src/core/analysis/languages/languageMetadata.ts`; rename leftovers.
4. Quality gate: `npm run test:all` + `npm run test:analysis` + harnesses for touched runtimes; F5 smoke of the three analysis modes.
5. Package: `npm run package:vsix`; **inspect the VSIX contents** against the package.json `files` allowlist (no `.vscodeignore` exists — the allowlist is the only control). Verify no unintended files ship and nothing required is missing.
6. Respect the pre-release sequence a feature release used (1.2.0: `1.2.0-alpha.1` → … → `rc.1` → stable) — do not jump to stable.
7. Roadmap exit criteria are hard requirements: no analysis-flow regressions vs 1.1.0, server-validated admin ops, collaboration works without avatar download, no downloads without consent.

## Context-efficiency rules (cost control)

- Never list/scan: `node_modules/`, `dist/`, `out/`, `output/`, `artifacts/`, `.vscode-test/`, `tsconfig.tsbuildinfo`, `package-lock.json`.
- Prefer targeted `Grep`/`Glob` over directory listings; prefer the module map in `ARCHITECTURE.md` over exploration.
- `package.json` is ~1,000+ lines (70 commands) — grep for the section you need instead of reading it whole.
- Large existing docs (`README.md` ~674 lines, `docs/features/DEPENDENCY_GRAPH_XR.md` ~477 lines) are summarized in `.claude/docs/` — read the originals only when the summary is insufficient for your task.

## How future agents should use this document

Pick the playbook matching your task, follow it top to bottom, and treat the universal rules + end-of-session checklist as non-negotiable. If a playbook step proves wrong or incomplete, fix the playbook in the same session.
