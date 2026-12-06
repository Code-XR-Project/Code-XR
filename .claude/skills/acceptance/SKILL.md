---
name: acceptance
description: Verify a feature or fix the way a person would (demo project, real analysis, Agent Flow scene, real IDE window) with the acceptance environment, publish the evidence on its issue and close it only on clear evidence. Use before asking Adrián for a manual test, when a story is merged and waits for verification, or when adding a scenario for new work.
---

# Acceptance: verify like a person, with evidence

Full guide: `docs/testing/acceptance-environment.md`. Epic #561.

## 1. Is there a scenario?

```bash
node acceptance/run.mjs --list            # scenarios and the issues they cover
```

No scenario for the issue → write one in the same PR as the work (`acceptance/scenarios/<layer>/<what>.scenario.mjs`, template in the guide). Layer choice:

- `agent-flow`: anything in the Agent Flow scene or its dataset (core/agent-flow, templates/components/codexr/agent-flow, the IDE's chat feed). Replay a session fixture (`fixtures/sessions/`), read the scene graph with `SceneDriver`.
- `ide`: anything in the IDE window. `IdeDriver` (WebDriver into the real Tauri build, Linux): `exec`, `waitFor`, `click`, `keys`, `screenshot`/`screenshotScreen`.

Rules that keep closures honest:
- Every part of the issue the scenario does not prove goes in `manual` / `evidence.needsHuman` (headset, accounts, motion, Windows/macOS, taste).
- Expectations come from real inputs, not from what the code produced.
- For a bug fix: check out the commit before the fix, run the scenario, see it fail.

## 2. Run it and LOOK at the evidence

```bash
node acceptance/run.mjs --issue <N>                    # output/acceptance/<run>/
```

Open every PNG under the run folder with the Read tool. A screenshot that does not show what its caption claims is not evidence: fix the framing or the check. Read `issues/<N>.md`.

IDE layer prerequisites (cloud container): `apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev webkit2gtk-driver xvfb dbus-x11 imagemagick`, `cargo install tauri-driver --locked`, `npm run compile && npm run ide:build`.

## 3. Publish (follow the protocol)

```bash
node acceptance/publish.mjs output/acceptance/<run> --issue <N> --dry-run
node acceptance/publish.mjs output/acceptance/<run> --issue <N> --apply
```

- `pass` → comment + `verified: automated` + closed.
- `needs-human` / `fail` → comment + `needs: human review`, left open. A failure that is a real defect gets its own bug issue (tfm + user-story + stream/area, sub-issue of its epic).

No Claude attribution in comments (project rule). Screenshots live on the orphan branch `acceptance-evidence`; never merge it.

## 4. Tell Adrián only what is left

In Spanish, numbered: the issues closed, then for each issue left for him the needs-human items from its comment.
