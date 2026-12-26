---
name: session-close
description: End-of-session ritual for CodeXR — update the CHANGELOG and the issue, sync area docs, confirm tests ran, and commit on the correct branch. Use when finishing a feature, bug fix, refactor, or docs task, or when the user says "wrap up", "commit this", or "we're done".
---

# Close a CodeXR session

The repo, not chat history, is the memory between sessions. Before ending, walk this checklist top to bottom.

## 1. Tests actually ran

`npm test` green (plus the narrowest area script — see the `verify` skill). If anything was skipped, record it as an open item in the issue instead of staying silent.

## 2. Update the volatile state — same session, not later

- **The GitHub issue** of the work (`.claude/docs/V1.3.0_STATUS.md` says where things are recorded): what landed, tests with counts, what is left for a person to try.
- **`apps/vscode-extension/CHANGELOG.md`** `[Unreleased] 1.3.0`: changes a person can notice, in the right subsection.

## 3. Sync any doc whose subject changed

| Changed | Update |
|---|---|
| Module responsibilities, contracts, seams | `.claude/docs/ARCHITECTURE.md` |
| npm scripts, launch configs, test layers | `.claude/docs/DEVELOPMENT.md` |
| Python CLI, field schema, venv | `.claude/docs/PYTHON_ANALYSIS.md` |
| Scene generation, runtimes, chart system | `.claude/docs/XR_COMPONENTS.md` + `templates/components/COMPONENTS.md` (load order!) |
| Doc added/removed/repurposed | `.claude/docs/INDEX.md` |

## 4. Commit hygiene

- Branch: a `feature/*` branch off `v1.3.0`, or `v1.3.0` for a cross-cutting fix — **never commit directly to `master`**.
- Expect CRLF noise in `git status` on this machine; stage deliberately, don't `git add -A` blindly across the ~250-file working tree.
- One unit of work per commit series; don't bundle unrelated working-tree drift into your commit.
- `.claude/**` and `docs/**` never ship in the VSIX; `templates/**`, `examples/**` do (package.json `files` allowlist) — double-check nothing internal landed in a shipped folder.

## 5. Report

State what ran, what changed, what's confirmed vs inferred, and any open questions you left on the issue.
