# Agent Flow: manual test guide

Agent Flow is the fifth analysis type of Code-XR (epic #319). It puts an AI
coding agent's session on the XR table: the project is a city (districts are
folders, buildings are files, height is code lines), and a probe walks the
city as the agent reads, searches, edits and runs commands. This guide checks
it end to end in the VS Code extension and in the Code-XR IDE. It takes about
20 minutes.

The design and the related work are in [research.md](research.md).

## What you need

- A project folder you can analyse with Code-XR (the extension's own
  `apps/vscode-extension` works well: it has about 900 files).
- At least one agent session about that folder. Any of these will do:
  - a Claude Code session started in the folder (its transcript is in
    `~/.claude/projects/<folder with every non-alphanumeric character replaced by "-">/`);
  - a Codex CLI session started in the folder (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`);
  - a chat in the Code-XR IDE with the folder open.
- A browser for the XR scene (Chrome or Edge on the desktop is enough; a
  headset is optional).

Nothing here sends anything over the network: the transcripts are read
locally, and the scene is served by the local Code-XR server.

## 1. VS Code extension: open a past session

1. Open the project folder in VS Code with the extension installed.
2. In the Code-XR sidebar, expand **AI Agents**. The section now reads
   "Agent Flow" and lists **Watch an agent in XR** plus up to five recent
   agent sessions of this folder, newest first, each with its agent and age.
   With no sessions, it says so instead.
3. Click a session.
   - Expected: if no XR scene of the folder is open, Code-XR starts the project
     XR analysis first (the usual progress notification), then opens the scene
     in the browser on the **Agent flow** mode.
   - Expected: the table shows the city. Folders are coloured districts,
     files are buildings. The status line of the controller says which session
     is loaded.
4. The command palette entry **Code-XR: Watch an Agent in XR (Agent Flow)**
   does the same through a quick pick.

## 2. Reading the scene

Every agent is a small robot worker with a name tag: the main agent in
emerald, each sub-agent in its own colour. Check each action while it plays:

| What the agent did | What you should see |
|---|---|
| Handed a task to a sub-agent (Claude Code's Agent/Task tool) | The main UFO flies to the top of the control tower (front-left corner) and puts on its control outfit (headset and radar dish) with a radar ring round the cab. The hangar beside the tower opens and the sub-agent waits in its bay. On its first step it taxis to its pad, lifts off and works in parallel, joined to the tower by a dashed radio link; when its work ends it flies back, lands and rolls into its bay, and the doors close once nobody is out. See [hangar.md](hangar.md) |
| Read a file | The worker stands on the roof and sweeps a cyan scanning cone down the facade; the roof stays tinted cyan |
| Searched (grep, glob, find) | A violet radar ripple on the table, and beacons popping up on the matched buildings. A `grep -rn` / `rg` / `find` the agent runs in the terminal counts too: its output names the matched files (#457) |
| Edited a file | Scaffolding and a small crane on the building, orange floors stacking up by the added lines (a red slice drops off for removed lines) |
| Created a file | A foundation slab and the building rising from the ground inside the scaffold |
| Deleted a file | The building leans and sinks with a dust puff |
| Ran a command | The worker walks to the test tower (front-left corner): its lights chase, then a green check, or a red siren with red tape on the files written in that turn |
| Waited for your permission (IDE chats) | The worker stops with a pulsing amber "!" sign; red if you rejected it |
| Edited a file nobody read first | Yellow and black hazard stripes round the building's base |
| Touched a file outside the analysis | It appears in the strip on the right of the table |

The city is Code-XR's own chart, modeled on babia-boats: folders are plates
that rise one level per nesting depth, and the biggest files sit in the
middle of the spiral. The timeline at the front has one lane per worker.

## 3. The controller (Agent flow view)

The controller panel shows the session list, the transport, the toggles and
the session metrics.

1. **Agents**: one chip per worker with its colour and step count; a chip is
   bright while that worker is busy.
2. **Transport**: Play / pause, Back and Next (one step), Prev turn and Next
   turn (jump between the person's prompts). The timeline along the table edge
   has one tick per step, coloured by verb, and one band per turn.
3. **Speed** = timing x multiplier. **Real time** (on by default) replays at
   the pace the session ran: each step waits the real gap since the previous
   one, so thinking pauses, permission waits and bursts of quick tool calls
   look as they did live (the gap between two turns is the person's time,
   capped at 2.5 s). Turned off, every step takes the same 0.9 s. The
   multiplier **0.5x / 1x / 2x / 4x** (1x by default) scales either: 2x with
   Real time on is twice as fast as the session ran.
4. **Toggles**:
   - Trail: the path of the probe.
   - Wake: the turns in the air (see below).
   - Heat: buildings coloured by how often the agent touched them.
   - Blast radius: for each edited file, the files that import it; the
     dependents the agent never read get pulsing amber tape and the rest of
     the city is dimmed (this needs the dependency
     graph of the analysis, so open it once from the dependency mode if the
     toggle shows nothing).
   - Turn rings: one ring per turn around the files it touched.
   - See-through (on by default): the buildings that stand between you and
     the one an agent is working on fade to a light outline, so the work stays
     visible in the middle of the city. Walk round the table: the faded set
     follows your point of view, and a building fades back in once it no
     longer hides the work. Details in `see-through.md`.
5. **Metrics**: turns, reads, writes, searches, runs, read/write ratio,
   revisit rate, blind writes (edits to a file never read first), unverified
   edits (edits with no command run after them), unread dependents, failures,
   and the code-line and complexity deltas.
6. **Refresh** reloads the session list; **Close** leaves the session.

Expected: stepping back and forward is exact (the same step always shows the
same scene), and nothing in the browser console is red.

## 4. Live: follow an agent while it works

1. With the scene open on Agent flow, start a new Claude Code or Codex session
   in the folder and give it a small task ("add a test for X").
2. Press **Refresh** in the controller. The session appears at the top with a
   red **LIVE** badge. Open it.
3. Press **Follow live**. Expected: each new step reaches the table within
   about a second of the agent doing it, and the probe follows it.
4. When the agent saves files, the project re-analysis runs as usual and the
   buildings it changed take their new heights and complexity.

## 5. Code-XR IDE

1. Open the project folder in the IDE and open its XR analysis (the right-hand
   pane, then "Open in browser" if you want the full scene).
2. Start a chat with any agent and give it a task.
3. Press **Watch in XR** in the chat header.
   - Expected: the status bar says Agent Flow is following the chat, and the
     scene switches to the Agent flow mode with this chat loaded, live.
   - With no scene open, the status bar asks you to open the XR analysis first.
4. Chats that run in a separate worktree are drawn on the project's buildings
   (the worktree paths are mapped back onto the project).
5. Other chats of the folder also appear in the scene's session list.

## 6. Collaboration

Open the scene's invitation link in a second browser (or a headset). Expected:
the guest sees the same session and playback, but cannot open or close a
session: only the person running Code-XR can choose what is shown.

## What to report

For anything wrong, note the agent (Claude Code, Codex, IDE chat), the step
in this guide, and a screenshot of the scene with the controller visible. The
browser console (F12) usually names the cause.

## Automated coverage

- `apps/vscode-extension/test/analysis/agentFlowCore.test.cjs`: transcript
  parsers, shell classification, the city layout, the dataset builder, the
  service and the room bridge.
- `apps/vscode-extension/test/analysis/agentFlowRuntime.test.cjs`: the browser
  runtime (playback, timeline, overlays) against a scripted session.
- `apps/ide/test/agentFlowFeed.test.ts`: the IDE feed and Watch in XR.
- `apps/vscode-extension/test/analysis/agentFlowDirector.test.cjs`: the
  Director camera's shot planner (step -> shot, hold, hysteresis, interrupts,
  idle) and its poses.
- `apps/vscode-extension/test/manual/agent-flow-harness.html`: the scene alone,
  on the scripted session, for screenshots. Its runner's `--director` section
  checks the Director camera in the real scene, and `--live` small sessions
  that grow while they are watched.
- `apps/vscode-extension/test/analysis/agentFlowRobustness.test.cjs`: sessions
  as people have them (big projects, rejected calls, long shell lines).
- `apps/vscode-extension/test/runners/run-agent-flow-update-bench.cjs`: what one
  live update costs, by size of the session.

## Function floors (one floor per function)

Design and data flow: [floors.md](floors.md).

1. Open a folder analysis, switch to Agent Flow and open a Claude Code session in which the agent edited code.
2. Wait a few seconds after opening: the functions are read once in the background, then the buildings split into floors (two tones of grey per pair of floors). Files without functions (Markdown, JSON) stay one block.
3. Step to a **Read** with an offset (a partial read): only the floors of the functions in that window light up cyan, with a white outline.
4. Step to an **Edit** inside an existing function: exactly that floor lights orange; the rest of the building keeps its soft tint.
5. Step to an **Edit** that adds a new function: its floor is not there before the step; when the step plays it grows in green between its neighbours.
6. Seek backwards past that step: the new floor disappears again. Seek forwards: it is back.
7. Rest the pointer on a floor: two cards float above the city, the building card and, beside it on the right, the floor card (function name, floor n of N, lines, reads/writes). See "Legends" below.
8. Heat and Blast radius toggles: floors only two-tone the building's colour (no per-floor tint) while a view owns the colour.
9. Live: let the agent add a function while you follow live. After the save is analysed, the new floor is built on the building.
10. Code-XR IDE: the same with a chat agent ("Watch in XR"). Steps whose tool reports a line light the floor at that line.

## Legends above the city (hover, click to pin)

Design: [legends.md](legends.md). Story #419.

1. Open a session with function floors. Rest the pointer on a building: its card appears **above the tallest building of the city**, never among the roofs, with a thin line down to the roof.
2. Rest the pointer on a floor: a second card (the function) stands beside the building card, to its right, not on top of it, and the line goes down to that floor.
3. Click the building (or a floor): the card stays ("Pinned" before the folder path). Move the pointer to other buildings: their cards appear as before, beside the pinned one when they are close, and the pinned card does not move.
4. Play or seek: the pinned card stays and its numbers follow the playhead. Seek to before the agent edited the file: Writes 0, Delta none and the LOC of the file before the session; seek forward and they grow.
5. Click the pinned building again: the pin is removed (the hover card takes over while the pointer stays on it). Clicking another building moves the pin there.
6. The current-step label (file and verb) also floats in that band, with its own line down to the building.
7. See-through on: hover or pin a building hidden behind others; the buildings in front fade to ghosts while its card is open, and come back when you move away or unpin.
8. XR headset: the same with the controller ray and trigger.
9. Code-XR IDE: the same in the scene pane.

## Agents as UFOs

Design: [ufo.md](ufo.md).

1. Open a Claude Code session with subagents in Agent Flow and press Play.
2. Every agent is a flying saucer in its colour, above the tallest building and below the legends. No agent is hidden behind a building from any side of the table.
3. When an agent moves to another file it glides at its altitude (no jumps); the trail draws the path in the sky.
4. Once it stops over a building, a beam lights down onto the roof with a halo ring; on a read the beam is cyan. During a write the building grows inside the beam.
5. A run sends the UFO over the test tower, beaming on its deck. A rejected permission backs it off with the beam off.
6. Subagents take off from the hangar beside the control tower, fly a little lower and land back in their bay when they finish (see "Sub-agent hangar" below).
7. Function floors still light the floor the agent works on.
8. With reduced motion on, saucers do not spin or bob and the beam is static.
9. Code-XR IDE: the same with a chat agent ("Watch in XR").
10. Skins: step through a session and check the UFO's outfit per action (cyan + glasses on a read, violet + magnifier on a search, orange hard hat on an edit and green on a new file, green beacon on a run and red if it fails, orbs while thinking, hourglass while waiting, antennas on a delegate). The rim ring changes with the action; the name tag's stripe keeps the agent's colour. Each leg of the trail has the colour of the action at its end.
11. Smooth flight on battery: unplug the laptop (or open the scene on a slow machine) and play a session for a minute. The UFO glides between buildings and never jumps from one to the next.

## Sub-agent hangar and the control tower

Design: [hangar.md](hangar.md).

1. Open a Claude Code session where the agent delegates to sub-agents (Agent/Task tool) and step to the delegate.
2. The main UFO flies to the top of the control tower and wears the control outfit (headset, turning radar dish); a radar ring pulses round the cab.
3. The hangar doors slide open; each sub-agent waits in its own bay, its bay light amber, no name tag. Saucers never pile up on the main UFO.
4. Step on: on its first step a sub-agent taxis to its pad, lifts off vertically and flies to its building; its name tag appears and its bay light turns blue.
5. While it is out, a dashed line in its colour joins it to the tower; each of its steps sends a small ball home along the line.
6. If the main agent works on its own meanwhile (background sub-agents), it leaves the tower and flies to its work in its action outfit, and it keeps monitoring: a mast with a turning radar dish on the back of its saucer and a radar ring sweeping out from under it; the lines and balls follow its UFO, and the tower card reads "Monitoring N sub-agents on the fly". The kit goes when the last sub-agent is back.
7. When a sub-agent finishes it flies back, lands on its pad and rolls into its bay; a failed last step leaves the bay light red. The doors close when nobody is out.
8. Point the hangar: its card lists each sub-agent (in bay, out with its step count, back, failed). Point the tower: runs, last run and how many sub-agents it controls. Click pins either card like a building's.
9. Rewind and replay over the delegation: at every step the tower, the bays, the doors and the saucers are where they were, whether you jump there or play into it.
10. With reduced motion, saucers are placed without flying, the doors snap and no balls travel the lines.
11. In the headset, the hangar and the tower are on the front-left corner of the table, within reach of the controller ray. Code-XR IDE: the same with a chat agent ("Watch in XR").

## Timeline: the city as it was at every step

Design: [timeline.md](timeline.md). The sample session's last turn tidies up:
it removes `renderBudgetNotice` from `datasetProjection.js`, `git mv`s the
new test to `dependencyGraphFanTooltip.test.cjs` and `git rm`s
`livepanel/charts.js`.

1. Open the sample (or a real session where the agent created, moved or
   deleted files) and seek to the start: files the session created are not
   there, files it deleted stand.
2. Press Play. Each change happens in its own step:
   - a created file rises from a foundation;
   - a moved file comes down at its old path and rises at the new one;
   - a deleted file crumbles;
   - a new function's floor grows;
   - a deleted function's floor shrinks away.
3. Seek back to any point: the city is exactly as it was there. Press Next
   and Previous around a change, and it comes and goes the same way.
4. In a real Claude Code or Codex session, ask the agent to run `rm`,
   `git mv` or `cp` on a file, and check that the building follows.

## Refreshes while you watch (#465)

1. Open a live session (Claude Code in the IDE, or a session that is still
   running) and leave the playhead at its end. Let the agent edit a few
   files: after every save the scene refreshes. The UFO must stay in the sky
   the whole time, and the buildings keep their two-tone floors.
2. Seek to the start and press Play while the agent keeps working: the
   replay keeps advancing step by step, the UFO never vanishes and never
   freezes mid-flight.
3. Ask the agent to add a function at the top of a file that already has
   several: only the new floor grows. The floors below it do not rebuild.
4. Switch Rings and Heat on: the turn rings and the red/blue caps show, from
   any angle.
5. Open a second session while the first one is still loading: its
   buildings get their floors too.

## Floor accordion (the worked building pulled out)

Design and the exploration behind it: [accordion.md](accordion.md).

1. Open the sample (or any session) and wait for the floors.
2. Step to a **Read** or **Edit** on one file with functions: within about half a second its floors rise above the neighbouring roofs and spread apart. Four thin lines tie the stack to its plot.
3. Check the labels: the worked floor's name is orange, its neighbours' names white. In a small file every floor is named.
4. The agent's UFO rises above the opened stack and beams down onto its top; the legends band moves up with it, so cards never cover the stack.
5. Step to a **command** (test tower) or a multi-file search: the stack folds back into the building.
6. Step between two different files: the first closes at once and the second opens.
7. Seek backwards and forwards over an edit: the stack appears already open, without animation.
8. Reduced motion (or a slow headset): opening and folding snap.
9. Files without functions (Markdown, JSON) never open.
10. Pin (click) a floor of the opened building: the card's leader line ends on that lifted floor, not down where the folded building stands, and it follows the floor while the stack folds (step to a command) and opens again (#1137).
11. Code-XR IDE: the same with a chat agent ("Watch in XR").


## Build, demolish and read animations (#594)

Design: [animations.md](animations.md).

1. Open the sample and play into step 31 (the agent deletes `livepanel/charts.js`): the building turns red, breaks into slabs from the top that tip off and fall outward, dust rolls out at its foot, and the dashed outline of the old building fades in after. No scaffold and no crane stand on it at any moment.
2. Play into step 30 (two test files): on the new file the scaffold grows up from the ground, then the green floors are lowered from above one after another, each landing with a small ring. When the step ends the scaffold folds down instead of vanishing.
3. Play into a **Read** of a file with functions (step 13, `datasetProjection.js`): the stack opens and a bright band sweeps down it with a soft cyan wake above (the part already read). The sweep keeps looping while the read lasts.
4. Play the same steps at 4x and at 0.5x: the floors and the sweep keep their order and finish within the step.
5. Seek straight to steps 30 and 31: the end state matches the played one (no slabs, no scaffold, outline present).
6. Reduced motion: no animation, same end state.
7. Code-XR IDE: the same with a chat agent ("Watch in XR").

## MCP servers as planets (#601)

Design: [mcp-planets.md](mcp-planets.md).

1. Open a Claude Code session that used MCP tools (any chat with connectors or MCP servers configured): one planet per loaded server stands behind the city, above the legend cards, each with an "MCP SERVER" name plate on top.
2. Check the models: Jupiter, Saturn (rings), Mars, Neptune, Venus, Uranus (vertical rings), Mercury and the Moon; never the Earth. They turn slowly.
3. Step to an MCP call of the main agent: the UFO turns magenta, grows a satellite dish, flies under the planet and opens the link: rings climb to the planet, small cubes fall back, the planet pulses.
4. Step to an MCP call of a sub-agent: the same from its UFO.
5. Hover a planet, then click it: the card names the server, the calls so far, the tools used and the last one.
6. A server loaded mid-session: its planet appears at that step and disappears when you seek before it.
7. Seek straight onto an MCP step and play into it: same planets, same link.
8. Reduced motion: no turning planets, no moving waves; the link and the skin still show.
9. Code-XR IDE: the same with a Claude Code chat that calls an MCP tool ("Watch in XR").

## From an agent chat: `/code-xr` follows the chat (#1124, #1125, #1126)

Design: [from-agent-chats.md](from-agent-chats.md). Install the Agent Kit
plugin first (`apps/agent-kit/README.md`).

1. Claude Code, in a Git repository: type `/code-xr`. The browser opens the
   scene directly in Agent Flow, and the chat's answer has an `Agent Flow:`
   line naming this chat's session, "live".
2. Ask the agent to read and edit a file: the UFO moves to it in the scene
   while the chat works.
3. Open the scene's URL in a second tab a minute later: it also starts in
   Agent Flow on the same session.
4. `/code-xr stop` (type it whole, with the space; the prompt shows it as
   `/code-xr:code-xr stop`): no "Unknown command", no permission prompt, one
   line says the scene is stopped; the tabs lose the server. Quit Claude Code
   with a scene running: `codexr status` in a terminal says no scene runs.
4b. `/code-xr clean-chats`: Claude says how many old chats of this repository
   it would delete and that it keeps this chat and the live ones, and asks.
   Answer yes (and allow the tool): the old chats disappear from the scene's
   session picker; `claude --resume` no longer lists them. `codexr
   clean-chats` in a terminal asks y/N the same way (#1139).
5. Codex CLI (`$code-xr`): the scene follows the newest live Codex
   session of the project. Gemini CLI (`/code-xr`): the scene opens in its
   default view and the answer says Agent Flow does not support Gemini yet.

Automated: `test/analysis/agentFlowFollow.test.cjs`,
`test/ai_agents/agentActions.test.cjs` and, in the kit,
`test/lifecycle.test.cjs`, `test/sceneStop.test.cjs`,
`test/plugin.test.cjs`, `test/manifests.test.cjs`, `test/cleanChats.test.cjs`;
in the extension `test/analysis/claudeCodeChats.test.cjs`.

## Director camera (#620)

Design: [director.md](director.md). Desktop only.

1. Open the sample in a desktop browser. The camera does not move on its own (the Director is off by default).
2. Press `C` (or the `Director (C)` button in the Agent flow controller, which turns green): the camera flies to a wide shot of the whole city and a badge at the bottom reads `Director · Establishing shot → the whole city`.
3. Press Play: the camera follows the action with smooth moves: the main UFO while it reads, the hangar when sub-agents take off, a close-up of the building being written, the control tower on a run (a failed run cuts in quickly), the planet on an MCP call (MCP sample). The badge names every shot.
4. Play at 4x: the camera never cuts more often than about every 1-3 s and never jitters between two subjects.
5. Pause and wait 7 s: it goes back to the wide shot.
6. Scroll the wheel, drag the scene, or press W: the Director turns off at once, the camera stays where it is, the badge says `Director off · you have the camera (C to resume)`. `C` turns it back on.
7. Click a controller button with the Director on: it stays on (a click is not a camera move).
8. Enter VR (or AR) with the Director on: it turns off; `C` does nothing inside the headset.
9. Reduced motion (OS setting): every new shot is a cut, nothing glides or drifts.
10. Code-XR IDE: the same in the scene pane with a chat agent ("Watch in XR").

## Code Forecast weather (#633)

Design: [forecast-weather.md](forecast-weather.md).

1. Open a Git project folder (with some history) in Agent Flow and open an agent session. The city appears at once; within seconds (the forecast reads the Git history in the background) clouds appear over some buildings: dark storm clouds with heavy rain, grey rain clouds, pale clouds. The controller line under the current step reads `Forecast: Reading the Git history...` first, then `Forecast: N storms`.
2. The clouds float between the UFOs and the legend cards: no cloud covers a UFO, a card or a planet.
3. Play the session. When the agent writes into a storm building, lightning strikes it, the roof flashes, and a yellow-framed card shows over it: the file name, `Risky edit: NN% bug-fix risk, N recent fixes`, then the risks, the fix rank, the storms touched this turn and three reasons. The card goes away on the next step.
4. The controller line says `This turn touched N storm files (M written)` and turns amber once the turn wrote into one; a new turn starts again from zero.
5. Seek straight onto a risky edit, and step into it from the step before: same card, same line.
6. Toggle **Forecast** off: weather, card and line go ("Forecast hidden"); on again: back.
7. Turn the Director on (`C`) and play: a risky edit cuts to a close-up of that building quickly, captioned `Risky edit → ... (NN% bug-fix risk)`.
8. Reduced motion: still clouds and rain; a steady bolt over a risky edit, no flashing.
9. A folder that is not a Git repository: no weather, the line says `Forecast unavailable: ...`, the Forecast toggle is drawn disabled. Agent Flow works as before.
10. Shared room: a guest sees the same weather; a guest cannot start a forecast (only the host opens sessions).
11. Code-XR IDE: the same with a chat agent ("Watch in XR").

## Label placer spread over frames (#675)

The overlap check of the labels (legends, step label, UFO name tags, planet
plates) now runs at most ~2 ms per frame and finishes over a few frames.

1. Replay a session with the camera close to the city, and orbit while it
   plays (or turn the Director on with `C`).
2. Expect labels to step aside from what covers them as before, a few frames
   later at most; no label is left on top of another once the camera stops.
3. On a headset, the replay should no longer drop a frame every ~150 ms
   while labels are on screen.

Automated: `test/analysis/labelPlacementSlicing.test.cjs` (same placement
sliced or not, restarts, starvation guard) and the `placerMs*` rows of
`npm run bench:xr`. Numbers: `docs/perf/label-placer-slicing.md`.

## Director camera: way home, clear shot, on-screen controls (#679, #680, #681)

1. Open a session in Agent flow, note where you stand, press **C**. The badge and a control bar appear at the top centre.
2. Use the bar: Play / Pause, Next, a speed, Heat. The replay follows and the Director keeps the camera (no "you have the camera").
3. Walk round so the Agent flow panel would stand between you and the city, then press **C** again and let the Director pick shots: the panel disappears while it would block the shot (and cannot be clicked), and comes back when you turn the Director off.
4. Press **C** (or Exit Director on the bar): the camera flies back to where you were in step 1, at your height.
5. Turn it on again and take the camera with the wheel or a drag: it stays where you took it. Hold **Q** to come down and **E** to go up (PageDown / PageUp work too); you never go below the floor.

## Refactor with your hands (#1015)

Drag a function floor to another building; the agent does the move after you
press Send. Details: `hands-refactor.md`.

1. Open a past session in Agent flow (IDE scene view, or VS Code with the scene
   in a browser on this machine) and go to the last step so the floors stand.
2. Click a floor briefly: its legend pins as before, nothing is picked up.
3. Press and hold a floor (about half a second) without moving: the status
   line says "Carrying name()"; the camera stops turning; the floor gets a
   dashed outline.
4. Move over another building of the same language: a translucent ghost
   stands next to it, the building is framed in blue and a yellow bar shows
   between which floors it would land. Over a building of another language or
   the same building nothing is framed.
5. Release: a card over the target says "Move name()", where it goes, the
   lines, the callers and any warning (same name already there, a very long
   function). Nothing has been sent yet.
6. Escape or Cancel: the card closes, "Nothing was sent".
7. Repeat and press **Send to agent**. IDE: the active chat receives the
   request (queued if a turn is running; in a new chat it is only drafted);
   approve or reject the edit in the agent's permission prompt; the turn's
   checkpoint undoes it. VS Code: a notification offers **Copy as Prompt**
   (clipboard + untitled Markdown) and **Discard**.
8. While it waits, the target has a dashed amber frame and the source floor a
   dashed outline; they go once it is sent, copied or discarded.
9. Edit the source file so the function moves, then drop it again: the card
   says the file changed since the scene was drawn and offers no Send.
10. A guest over the LAN or a tunnel: nothing can be picked up (no Send).
11. Headset, controllers: point at a floor and squeeze the grip: it is picked
    up at once; release the grip over another building. B or Y cancels.
12. Headset, hands: pinch at a floor (fingertips within a few cm), move the
    hand, open the pinch at another building.

Automated: `test/agent_prompts/handsRefactor.test.cjs`,
`test/analysis/agentFlowHandsRefactor.test.cjs`,
`apps/ide/test/sceneRefactor.test.ts` and the acceptance scenario
`agent-flow-hands-refactor` (steps 2-8 with the real mouse in Chromium)
and `agent-flow-hands-refactor-edges` (Escape, a drop on nothing, another
language, a changed file, a pinch emitted as hand-tracking-controls does).

## Turn summary card (#1127)

When a turn of the agent ends, a card over the table says what it left
behind: files created / edited / moved / deleted, functions added / removed /
changed, lines, the tests it ran and their verdict, failures and duration.
Details: [turn-summary.md](turn-summary.md).

1. Open the sample (or any past session with edits and a test run), pause and
   seek a few steps before the end of a turn that edits files. No card shows
   after a seek.
2. Press **Next** until the playhead reaches the turn's last step: the card
   rises behind the city at the back of the table, titled "Turn N summary"
   with the prompt under it. The files, lines, functions and tests lines
   match what you watched (tests green when the last run passed, red when it
   failed, grey "none run" otherwise). It never covers the buildings.
3. Click a file row: the camera flies to that building and its legend is
   pinned. In a headset the camera stays, the legend is still pinned.
4. Press **Next** again: the card goes. Wait 12 s on a turn's last step with
   **Play**: it also goes by itself.
5. Click a turn label (T1, T2...) under the timeline strip: that turn's card
   opens and the playhead does not move. Click it again, or the card's **X**:
   it closes. With **Turn rings** on, a click on a ring does the same.
   The labels are drawn as chips: on a desktop the pointer turns into a hand
   and the chip's border lights up over one (in a headset, the controller ray
   does the same), and the chip of the open card is green. The first time,
   "Click a turn (T1, T2...) to see its summary" shows at the right of the
   legend row under the strip; after the first click on a turn it never
   comes back on that computer.
6. Controller panel, under the metrics: **Last turn** shows two lines for
   the latest turn finished at the playhead (never one still ahead), and
   **Turn card** opens it.
7. Live (VS Code with Claude Code, or a chat in the Code-XR IDE): follow
   live while the agent works; when its turn ends, the card opens by itself.

Automated: `test/analysis/agentFlowTurnSummary.test.cjs` and
`node test/runners/run-agent-flow-harness.cjs --turn-summary`.

## Process metrics export (#1129)

The agent's process as tables for the TFM study: steps, turns and session
(durations, permission waits, time to first write, idle time, test results,
sub-agents, MCP calls). Definitions: [process-metrics.md](process-metrics.md).

1. Open a past session in Agent flow (VS Code: scene in the browser; IDE: the
   scene pane). Before opening one, press **Export metrics** (pager row of the
   controller, right): the status line says to open a session first.
2. With the session open, press **Export metrics**. Browser: a file
   `agent-flow-metrics-<date>-<key>.zip` downloads. IDE: a save dialog offers
   that name; cancel writes nothing, Save writes it. The status line says
   "Exported agent-flow-metrics-... (N steps, M turns)", the same counts as the timeline.
3. Unzip it: one folder with `steps.csv`, `turns.csv`, `session.json`,
   `agent-flow-report.json` and `codebook.md`. Open `steps.csv` in a
   spreadsheet: one row per step, relative paths only, test runs marked
   `is_test` 1 with `pass`/`fail`. Search the files for a word of your
   prompt, your home folder or a command you ran: none is there.
4. Experiment mode: with the session still open, start the experiment
   panel and press **Export**. The export folder also holds
   `agent-flow-<key>-steps.csv`, `-turns.csv`, `-session.json`,
   `-report.json` and `-codebook.md`. Close the session and export again: those files are gone.
5. A guest of a shared room (LAN or tunnel) presses Export metrics: the
   status line refuses it; nothing is sent.

Automated: `test/analysis/agentFlowReport.test.cjs`, the Export metrics test
in `test/analysis/agentFlowRuntime.test.cjs`, the attachments test in
`test/experiment_mode/experimentModePackage.test.cjs` and
`apps/ide/test/sceneSaveFile.test.ts`.

## Record and share a replay (#1128)

Design: [record-and-share.md](record-and-share.md). Desktop screen.

1. Open a past session in Agent flow (a browser, or the IDE's scene view).
   At the top right: a green `Record video` and a `Share` button. `Share`
   opens a small menu (Video options, Export replay with `Hide prompts and
   paths`, Open replay, Export metrics); `Escape` or a click outside closes
   it. With the keyboard: `Tab` to `Share`, `Enter`, `Tab` through it.
2. Press `Record video` with the defaults: the playhead goes to the start,
   the Director turns on, the button turns into a red `Stop` next to
   `REC 0:01`; after a moment the replay plays. At its end the recording stops
   by itself, the button reads `Saving...`, then the status line says
   `Video saved to your downloads (m:ss, N MB): agent-flow-<folder>-<date>.webm`
   (IDE: a save dialog), and the camera comes back to where you were. The
   video shows its length in a player and the scene only, without the
   page's buttons.
3. Record again right away and press `Stop` halfway: a second, shorter file.
   Start one more and pick another session meanwhile: it stops and saves.
4. `Share > Export replay` with `Hide prompts and paths` ticked: a
   `.codexr-replay.json` is saved and the status line names it. Open it in an
   editor: every `prompt` is empty, the session label reads `<agent> session`,
   and no `/home/...`, `C:\Users\...` or `\\server\...` path is left
   (also inside a turn's test commands).
5. `Share > Open replay...` and pick that file: its city is drawn, a chip says
   `Replay: <file> (this screen only)` and the status line gives its steps
   and turns (the same as the session it came from). In a second browser in
   the same room nothing changes. `Close replay` goes back to the shared
   session; picking a session in the panel does the same.
6. Open any other `.json` (or a 60 MB one): a red status line names the file
   and the reason, and the scene stays as it was.
7. Narrow the window to a phone's width and press `C`: the Share place sits
   under the Director's bar, never over it.
8. A guest over the LAN or a tunnel sees no `Open replay` and no `Export
   metrics`. Entering VR hides the Share place (and stops a running
   recording, which is saved).

## Running sessions, titles and deleting a chat (#1138, #1139)

How a Claude Code session is told running from ended, how sessions are
titled, and the picker's Delete: [sessions.md](sessions.md).

1. End a Claude Code chat with `/exit`, start a new `claude` in the same
   folder and press **Refresh** in the Agent flow panel. Expected: only the
   new chat is LIVE.
2. A chat started with `/code-xr` and then a typed prompt is titled with
   that prompt.
3. On an ended Claude Code chat press **Delete**, then **Yes**. Expected: the
   row disappears and the status says "Chat deleted.".

## Districts per folder (#1545)

Design: [districts.md](districts.md).

1. Open Agent Flow and look at the ground: parent folders are at the base and
   each subfolder stands one step above, with its name along the front edge.
   A folder and its subfolders have related colours.
2. Rest the pointer on the ground of a district. Expected: its boundary lights
   up and its card opens with the name, the path, the level and the counts.
3. Click: the card stays when the pointer leaves. Click the same ground again:
   it closes. Drag to look round: nothing is pinned.
4. Point at a building: its own card opens, not the one of the district.
5. Step back in the timeline with a district pinned: reads and writes go down.
6. With two browsers in the room, a card pinned in one shows in the other.
7. In a headset, do 2 and 3 with the controller's ray.

## Turns in the air: the wake (#1547)

Design: [wake.md](wake.md).

1. Open a session with four turns or more and go to the third. **Wake** is
   already on in the panel. Expected: a line with coloured beads behind the UFO, and the two
   turns before it above, fainter, each with its name at the left.
2. Press **Play**. The line follows the UFO and what is done rises. When a
   turn ends, its line goes up and the oldest one fades out.
3. Step back and jump along the timeline: each step always looks the same.
4. The step label is above the turn being played, below the planets, and the card of a turn is at the right.
5. View > Metro map: the wake is gone. Back to City: it is there again.
6. Switch **Blast radius** on: the wake goes, and comes back when it is off.
7. With two browsers in the room, the switch in one changes the other.
8. In a headset, look at the turns standing up and walk round the table.

## The variables of the city (#1573)

Design: [city-variables.md](city-variables.md).

1. Open a session and press **City data** in the panel. Expected: a second
   panel at its side, away from the table, with Area, Height and Color.
2. Press **Complexity**. Expected: green buildings to red ones, and the scale
   with its two numbers. The file of the current step keeps its action colour.
3. Press **Area** and then **All the same**. Expected: the buildings slide to
   their new places without leaving the table, and you are at the same step.
4. Press **Height** and then **Functions**, and play from the start. Expected:
   a building grows only when the AI adds a function to it.
5. Press **Dependents** without having opened the dependency graph. Expected:
   nothing changes and the panel says why.
6. Walk to the other side of the table. The second panel is still on the outer
   side of the first one.
7. With two browsers in the room, a choice in one changes the city in the
   other, but the panel opens only where it was asked for.
8. Press **Reset**: the city is the one of step 1.

## The room around the table (#1556 to #1560, #1130)

Design: [room.md](room.md).

1. Run `/code-xr`. Expected: you are in front of the table, and the timeline
   and the city are read without walking.
2. Use the buttons in front of the timeline: Back, Prev turn, Play, Pause,
   View. Press **Live** from an old step: it goes to the last one.
3. Look at the screen of the call: Mute sound, the language and the chat are
   above it, and each one answers to the click.
4. At the left there are two lines, Virtual screens and Guide. Press **Show**
   on the guide: it opens over the screen, at Agent Flow. Press **Hide**.
5. In Claude Code, ask for something that needs a permission and leave it
   open. Expected: in about 2 s the edge of the table is amber and a sign says
   that Claude Code waits. Answer: both go.
6. Go to a step with a failed test. Expected: amber, and "A test failed".
7. With two guests who open the link at the same moment, each one has a place
   of their own. What one presses in front of the timeline, all see.
8. In a headset, reach the buttons with the ray from the table.
