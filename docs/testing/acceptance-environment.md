# Acceptance environment

Epic [#561](https://github.com/Code-XR-Project/Code-XR/issues/561). The place where a feature is checked **the way a person checks it** (open a project, run the analysis, watch an agent session in the XR scene, use the IDE window) and where that check leaves **evidence**: screenshots, the assertions that passed or failed, and a report per issue.

It exists so that merged work does not wait weeks for a manual test, and so that the manual tests that remain are the ones only a person can do. It is permanent: every new feature or fix adds its scenario here, next to its unit tests.

## What it runs

```
acceptance/
  run.mjs                    the runner: scenarios -> evidence -> reports
  publish.mjs                evidence to the `acceptance-evidence` branch, comment + labels on the issues
  lib/
    evidence.mjs             checks (pass / fail), needs-human items, screenshots, result.json
    report.mjs               per-issue roll-up: summary.md, issues/<n>.md
    project.mjs              DemoProject: the demo lab + the real Python backend (classic XR data, functions mode)
    agentFlowReplay.mjs      an agent session replayed through the shipped IDE + core code into an Agent Flow dataset
    scenePage.mjs            SceneDriver: the real Agent Flow runtime in headless Chromium, scene-graph reads
    ideDriver.mjs            IdeDriver: the real Tauri IDE window through WebDriver (Linux)
  fixtures/
    createDemoLab.mjs        the deterministic demo project (also a CLI)
    extendDemoHistory.mjs    ~300 more deterministic commits on a demo lab, for the analyses that learn from history (also a CLI)
    sessions/acpWire.mjs     builders for the ACP updates Claude Code's adapter sends
    sessions/demoPromptSession.mjs   the 16-step live demo used in the manual tests (6-dic-2026)
  scenarios/
    agent-flow/*.scenario.mjs
    ide/*.scenario.mjs
```

Three layers, from cheapest to most complete:

| Layer | What is real | What is stubbed | Runs on |
|---|---|---|---|
| `agent-flow` | The demo lab, the Python backend's analysis and functions mode, the IDE's ACP mapping (`acpMapping.ts`) and chat feed (`agentFlowFeed.ts`), core's Agent Flow service and builder, the shipped scene runtime (`templates/components/codexr/agent-flow`) with A-Frame | The room protocol between server and scene (the harness page answers `agent-flow-open` with the dataset the replay built) | Any OS with Python and Playwright Chromium |
| `ide` | The Tauri IDE binary, its sidecar, its analysis server, the scene it serves | Nothing in the app; accounts (Claude Code sign-in, API keys) are absent | Linux (WebKitWebDriver) |
| `backend` | (reserved) the Python backend alone through `DemoProject.runBackend` | | Any OS |

### The agent-flow pipeline

```
fixture (ACP session/update notifications, as Claude Code's adapter sends them)
  -> apps/ide  acpMapping.mapSessionUpdate      (what the IDE's chat receives)
  -> apps/ide  AgentFlowFeed.onEvent            (one live trace source per chat)
  -> core      AcpSessionEventMapper            (tool calls -> trace steps)
  -> core      AgentFlowService                 (the scene's session list, open, rebuild)
  -> core      buildAgentFlowDataset            (city from data.json, floors from --mode functions)
  -> templates agentFlowRuntime                 (the XR scene, headless Chromium)
```

The fixture's tool answers are computed from the real files when the scenario runs (the grep output is a real `grep -rn`, a Read returns the file), and the scenario applies the agent's edits, `git mv` and `git rm` to the demo lab, then re-runs the analysis, as a live session does.

**It catches the real bugs.** With the sources from before commit aedd65d1 checked out, the agent-flow scenarios fail on exactly the four points that failed in the manual test of 6-dic-2026 (#457 shell grep without beacons, #323 Grep tool without hits, #544 label without "monitoring", #557 deleted chat still listed) and pass on the rest. Repeat that check when you write a scenario for a bug fix: run it on the commit before the fix and see it fail.

## Set-up

Once per machine (the cloud sessions and CI do this already):

```bash
npm ci
python3 --version                      # 3.10+; the classic analysis needs no package (the dependency graph needs backend/requirements.txt)
# The IDE layer (Linux only):
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
    webkit2gtk-driver xvfb dbus-x11 imagemagick xdotool   # xdotool: native dialogs and window ids
cargo install tauri-driver --locked
npm run ide:build                      # the Rust core and the bundles (~4 min cold)
```

Playwright's Chromium must be installed (`npx playwright install chromium`) unless one is preinstalled (`PLAYWRIGHT_BROWSERS_PATH`, picked up automatically).

Unit-test checks spawn `node --test --test-reporter=tap` and read its `# pass` / `# fail` lines; keep the reporter flag on any new one, since Node 23+ prints the spec reporter by default.

## Running

```bash
npm run acceptance -- --list                     # scenarios and the issues they cover
npm run acceptance -- --issue 457 --issue 412    # what covers these issues
npm run acceptance -- --layer agent-flow         # one layer
npm run acceptance -- --scenario ide-open-project-scene
npm run acceptance                               # everything
```

The run goes to `output/acceptance/<timestamp>/` (or `--out <dir>`):

- `<scenario>/result.json` and its PNGs,
- `issues/<n>.md`: the report of one issue, ready to be a comment,
- `summary.md` / `summary.json`: the verdict per issue.

Exit code 1 when a check failed. A `needs-human` verdict does not fail the run.

Environment variables: `CODEXR_ACCEPTANCE_PYTHON` (the Python to use), `CODEXR_IDE_BINARY`, `TAURI_DRIVER`, `CODEXR_ACCEPTANCE_XVFB=1` (start an Xvfb even when `DISPLAY` is set), `CODEXR_ACCEPTANCE_CHROMIUM` (a Chromium binary).

The demo project alone: `node acceptance/fixtures/createDemoLab.mjs <folder>` (same commit ids on every run and OS).

## Verdicts and the closing protocol

Each check is tied to one or more issues. Per issue:

| Verdict | When | What happens to the issue |
|---|---|---|
| `pass` | Every check for it passed and nothing about it is listed for a person | Comment with the evidence, label `verified: automated`, **closed** |
| `needs-human` | The checks passed but something cannot be judged by automation (a headset, an account, motion, taste), or no check covers it | Comment with the evidence and a checklist of what to look at, label `needs: human review`, left open |
| `fail` | A check failed | Comment with the failure, label `needs: human review`, left open; open a bug issue if it is a real defect |

**The rule: close only when the evidence clearly shows the feature works.** A scenario must therefore list in `manual` (or with `evidence.needsHuman`) every part of the issue it does not prove. A scenario that checks half an issue and says nothing about the other half would close it wrongly. When in doubt, add a needs-human item.

Publishing (`gh` signed in with push rights):

```bash
node acceptance/publish.mjs output/acceptance/<run> --dry-run          # what it would do
node acceptance/publish.mjs output/acceptance/<run> --issue 457        # comment only
node acceptance/publish.mjs output/acceptance/<run> --apply            # comment + labels + close on pass
```

Screenshots go to the orphan branch `acceptance-evidence` (`runs/<run>/...`), which is never merged; the comments embed them from there.

## Writing a scenario

Every feature or fix that a person would otherwise test by hand gets a scenario, in the same pull request. One file per behaviour, named `<what>.scenario.mjs`, in the folder of its layer:

```js
import assert from 'node:assert/strict';
import { demoSession } from './demoSession.mjs';

export default {
    id: 'agent-flow-search-beacons',            // unique, kebab-case
    title: 'Agent Flow: searches mark the files they found',
    layer: 'agent-flow',                         // agent-flow | ide | backend
    issues: [457, 323],                          // the issues it gives evidence for
    manual: [                                    // what it does NOT prove (keeps the issue open)
        { name: 'Beacons pulse smoothly', why: 'motion is judged by eye' },
    ],
    async run({ evidence, ...context }) {
        const { scene, fixture } = await demoSession(context);     // shared, built once per run
        const step = scene.stepOf('bash-grep');                   // a fixture tool id
        await scene.stepInto(step.seq);
        const graph = await scene.graph();
        await evidence.check('one beacon per hit', () => {
            assert.equal(graph.workers[0].beacons, fixture.expected['bash-grep'].length);
        }, { issues: [457] });                                    // optional: only some of the issues
        await evidence.shot(scene.page, 'beacons', 'Beacons on the hits', { issues: [457] });
    },
};
```

Guidelines:

- **Assert on behaviour a person would see**, read from the scene graph or the DOM, not on internals that could change without the person noticing. Name checks as the person would describe them.
- **Compute expectations from the real input** (the fixture's `expected`, `DemoProject` files), never hard-code a number the code itself produced.
- **One screenshot per claim** the issue makes, framed on the thing (use `lookAtFile`, `lookAtLocal`, `camera`). Look at them before publishing: a screenshot that does not show the claim is not evidence.
- **Share expensive set-ups** through `context.shared(key, create)` (`demoSession`, `ideOnDemoLab`); a value with `close()` is closed at the end of the run.
- **Sessions**: add the tools you need to `fixtures/sessions/acpWire.mjs` in the shape the adapter sends, and a session module next to `demoPromptSession.mjs`. When you have a real recording of an IDE chat that showed a bug, turn it into a fixture with the root path replaced, so the scenario replays what really happened.
- **IDE scenarios** start with `const why = ideLayerUnavailable(); if (why) { evidence.needsHuman('IDE layer', why); return; }`, so they degrade to needs-human where the IDE cannot run (Windows, macOS, no build).
- **Mutation check for fixes**: run the scenario on the commit before the fix; it must fail.

## For agents (Claude threads)

Before asking Adrián to test something by hand:

1. Write or extend the scenario for it (above), run it, and **look at every screenshot**.
2. If all checks pass and nothing is left for a person, publish with `--apply` (closes the issue).
3. Otherwise publish with `--apply` (labels `needs: human review`) and tell Adrián only the needs-human items, numbered.

The skill `.claude/skills/acceptance/SKILL.md` has the same steps.

## CI

`.github/workflows/acceptance.yml` runs the `agent-flow` layer on pull requests that touch Agent Flow, the IDE's chat feed or `acceptance/`, and on demand (`workflow_dispatch`, which can also run the IDE layer). The evidence is kept as a workflow artifact for 30 days. CI never comments on or closes issues: publishing is a deliberate step.

## Limits

- No real headset: WebXR, controllers, hand tracking and comfort stay for a person.
- No accounts: real Claude Code / Codex sign-in, claude.ai sharing, Marketplace, Cloudflare tunnels.
- In the IDE layer the scene pane is a native child webview that Xvfb captures black; the scenario opens the same scene from the IDE's server in Chromium instead (`ide-open-project-scene`). Where the engine matters (no speech recognition in WebKitGTK), `ide-night-features` opens the scene in WebKitGTK's MiniBrowser through WebKitWebDriver (`CODEXR_ACCEPTANCE_MINIBROWSER` overrides its path).
- The Code-XR MCP server is checked as an agent sees it: `acceptance/lib/mcpClient.mjs` (`McpStdioClient`) starts `apps/ide/out/codexrMcp/index.cjs` with the command the IDE hands every chat (`--root`, `--analysis`, `--state` from `<profile>/agent-sessions/mcp-state/`) and lists and calls its tools over stdio (`ide-agent-context`, #641). That scenario also drives Monaco's risk lens in the IDE window itself: the editor is part of the main webview, which the screen capture shows.
- Pages the IDE shows in a sandboxed `srcdoc` frame (the Project Briefing, `ide-project-briefing`, #646) are driven inside the frame: WebDriver switches into it (`POST /frame`) to read the page and click its buttons, then back (`/frame/parent`). Under Xvfb a live Color Theme switch does not reach the webview, so that scenario opens a second window started in the light theme.
- The IDE's scene pane and a scene opened in Chromium on the same machine share one camera (#352 `self-view`), so a fly-to from the IDE flies both and the browser often follows the pane (`followed`, `ide-fly-to`): that scenario checks a followed view's final pose against the target, and the exact framing on flights the browser itself leads (voice).
- Windows/macOS specifics (WebView2, installers, SmartScreen, single-instance on Windows) are not covered; the IDE layer is Linux only.
- Animations are checked at their settled state per step (`settleView`), not frame by frame.

## Agent chats without an account: the mock model

There is no Claude Code or Codex account in the acceptance environment, but the IDE can chat with any local OpenAI-compatible server ("Add local model", `packages/local-models`, the IDE's local agent in `apps/ide/src/localAgent`). `acceptance/fixtures/mockModel.mjs` is such a server (Node `http`, `127.0.0.1`, a free port) whose answers are a **script**, so a scenario drives a real agent chat: the agent loop, its tools (`read_file`, `list_directory`, `find_files`, `search_text`, `write_file`, `edit_file`, `run_command`), the permission prompts, the Changes review and the transcript are all the IDE's own.

```js
import { startMockModel, lastToolResult } from '../../fixtures/mockModel.mjs';

const mock = await startMockModel({ model: 'mock-coder', script: [
    { text: 'Let me look.', toolCalls: [{ name: 'read_file', arguments: { path: 'backend/utils/dates.py' } }] },
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'backend/utils/dates.py', old_string: 'a', new_string: 'b' } }] },
    (body) => ({ text: `The tool said: ${lastToolResult(body)?.content}` }),
] });
mock.url;          // http://127.0.0.1:<port>/v1, the address typed in the form
mock.requests;     // every request received ({ method, path, body, at, aborted })
mock.chats();      // the POST /v1/chat/completions bodies, to assert on prompts, tools and tool results
mock.push(turn);   // more turns while the scenario runs
await mock.close();
```

It serves `GET /v1/models` and `POST /v1/chat/completions`, streamed (SSE deltas, tool calls fragmented as real servers send them) or not. Each completion request consumes the next turn: `{ text }`, `{ toolCalls: [{ name, arguments }], text? }`, `{ error: { status, message } }`, `{ hangUntilAbort: true }` (a turn that only ends when the person stops it), or a function of the request; `delayMs` / `chunkDelayMs` slow a turn down. After the script it answers a fixed fallback text. `node acceptance/fixtures/mockModel.mjs` starts one by hand.

`acceptance/lib/agentchatHelpers.mjs` has the person's steps on top of it: `ideWithMockModel(context, { key })` (an IDE window on the demo lab with the mock added through the form, shared per run), `addLocalModel`, `newChat`, `sendPrompt`, `answerPermission`, `waitForAssistant`, `transcript`. `ide-agent-chat-mock-model` is the reference scenario: it adds the model, sends a prompt and sees the scripted reply, the edit on disk and the command output.
