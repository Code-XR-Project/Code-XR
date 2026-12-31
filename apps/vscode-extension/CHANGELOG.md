# Changelog

## [Unreleased] 1.3.0

#### Added

- **Any headset, any controller** (#1583): Meta Quest, Valve, HTC, HP, Pico, Samsung, Magic Leap and controllers Code-XR has never heard of.
  - The laser leaves from where the headset says the hand points, also without internet.
  - The grip, the sticks, the pads and the microphone button work the same on all of them. One controller is enough to walk and turn.
  - Bare hands: a laser from each hand, pinch to press, pinch the floor to go there.
  - Apple Vision Pro: look and pinch.
- **You start in front of the table in VR** (#1584), at your own height and facing it, wherever you are in your real room and whichever way you look.
  - Nearer than before, to read the panels.
  - If you sit, you see the table as if you stood. If you recenter the headset, you face the table again.
  - The sticks do not take you under the floor, and turning does not move you.
- **Go up and down in VR** (#1586), as E and Q do on a desktop: the right stick forward and back.
  - With one controller, bare hands or Vision Pro, two buttons at your side.
- **Every press reaches its button** (#1586): in the evolution, a folded row of the list of anomalies could take the press meant for Generate movie.
- **The table no longer hides the controls** (#1588): the controller panel stands above it, so every button can be reached from where you enter, with a laser or a mouse.
- **Bare hands also work in the visualization of a web page** (#1588): point and pinch, as in the other analyses.
- **A floor you carry is always seen** (#1590): in Agent Flow it disappeared, for you and for the others, when the laser or the mouse passed over the buildings. Now it stays in the air.
- **No press is lost in the dependency graph** (#1588): pressing two switches quickly could miss the second one.
- **Microphone button in the room** (#1585): above the shared screen, only in a headset. Press it to mute or unmute yourself, keep it pressed to talk to the AI.
  - For hands, Vision Pro and controllers with no Y or B button.
  - Letting go of a piece of the city with Y or B no longer opens the microphone.

- **Open files and folders in the project evolution and the historical comparison** (#1581): click a building or a district and press Analyze, as in the classic analysis.
  - The movie stays on its commit and goes on playing, now with that folder or with the functions of that file.
  - The comparison shows both versions of the file or folder, side by side.
  - Same bar as always: Back, Forward, Home and the path.
  - When a commit does not have the file, the table says so.
  - The cards of the classic analysis replace the BabiaXR legends in both.
  - Everybody in the room jumps together and sees the same cards.
- **Choose what the city shows in Agent Flow** (#1573): **City data**, in the panel, opens a second panel beside it with what the area, the height and the colour of the buildings are.
  - Area and height: lines, complexity, functions or dependents. The area can also be the same for all.
  - Colour: what the AI did (as until now), lines, complexity, functions, dependents or language, with its scale.
  - The city moves to the new shape without leaving the table, and the playback stays where it was.
  - Floors, lit windows and the colour of the current step still tell the work of the AI.
  - Everybody in the room sees the same city.
- **The Code-XR city in every analysis** (#1567): classic, drill-down, historical comparison and project evolution open with the city of Agent Flow instead of Babia Boats.
  - Same data: area, height, colour, windows and glow keep the metrics they had.
  - Colour goes from green (low) through yellow and orange to red (high). A few extreme files do not paint all the others green, and the lowest quarter of the files is always green (#1570).
  - The windows metric lights that many windows of the building.
  - Folders are districts with their own colours and their name on the front edge, as in Agent Flow. A folder keeps its colours on both sides of a comparison and along the movie.
  - Babia Boats is still in the list of charts. If it was only the old default, your settings change to the city once.
- **The city moves when its data changes** (#1574): save a file with an analysis open and the city goes from what it was to what it is.
  - The file that changed lights up, what was deleted sinks, everything slides to its place and what is new rises.
  - Nothing leaves the table or bounces, and a second save in the middle of a change does not make it jump.
  - With "Reduce motion", the new city stands at once.
- **One scale for both sides of the historical comparison** (#1562): the same number has the same size, height and colour on the left and on the right.
- **Each side of the historical comparison fills its half of the table** (#1578): the folders are arranged for the shape of the half, so the buildings are bigger.
  - A version much smaller than the other has wider streets. Its buildings stay at the scale of the other side.
- **The avatars wave goodbye** (#1563), and the AI on the screen waves back, for everybody in the room.
  - There is no button for it yet: it is started from the page (`docs/collaboration/waving.md`).
- **The table warns in Agent Flow** (#1130): its edge turns amber and a sign says why, without blinking or sound.
  - Claude Code waits for your permission or your answer, also when it runs in a terminal.
  - The step on the table is a failed test.
- **Playback buttons in front of the timeline** (#1558): turn, step, play, live and view, without turning to the panel.
  - The panel stands beside the table and is bigger.
- **Agent Flow in the guide** (#1560): what each thing on the table is.
- **Wake in Agent Flow** (#1547): the turns are drawn in the air over the city, where height is time.
  - The UFO stays over the roofs. What it did rises behind it and fades: the older, the higher.
  - The turn being played and the two before it, so a long session does not become a web.
  - A bead at every stop, in the colour of what was done there. Each sub-agent has its own line.
  - The step label, the turn card and the MCP planets make room for it.
  - It is on at the start. The Wake switch hides it.
- **Metro map in Agent Flow** (#1550): View > Metro map changes the city for the steps of each turn, drawn as a line with stations.
  - Each sub-agent is a branch that leaves the line and comes back to it.
  - When the tests fail, the line turns red and goes round until they pass.
  - Each agent travels its line as the session plays. What is still to come stays dim.
  - The turn being played is in the middle, with the one before and the one after in small.
  - Point at a station to see its step, click it to go there. Click a turn to open its card.
- **Choose how Agent Flow shows the session** (#1549): the View row of the panel.
  - Changing the view does not move the playback. Everybody in the room sees the same one.
  - The switches that change nothing in a view are greyed out.
- **Folders as districts in Agent Flow** (#1545): parent folders are the ground of the city, and each subfolder is a terrace one step above.
  - Each branch of the folder tree has its own colours, a bright kerb and a street between neighbours.
  - The name of each folder is written along its front edge.
  - Point at the ground to see which folder it is: path, level, files, lines, reads and writes at that moment of the session.
  - Click to keep the card and the lit boundary. Everybody in the room sees it.
- **Detailed buildings in Agent Flow** (#1542): facades with windows, round, cut-corner and stepped towers, and roofs with parapets, water tanks, solar panels or helipads.
  - Lit windows tell where the agent has been, and almost the whole floor lights up where it is now.
  - Each function is still one band of the building, light and dark in turn.
  - Up close there are rooms behind the glass. Height, area and colours mean the same as before.
  - A file always gets the same building.
- **Choose what opens when an analysis starts** (#1217): Analysis Settings > First View, or the setting `codeXR.analysis.firstView`.
  - Classic analysis, dependency graph, historical comparison, project evolution, Agent Flow, or the scene's own start (the default).
  - The same menu can leave everything closed when an analysis starts (Auto-Open).
  - Without Git history or an agent chat the default stays, and a notification says why.
- **Guests from other networks do not read your AI chat** (#1219): in Agent Flow they see which files the agent touches, not your prompts or its commands, until you allow it.
  - "Guests cannot read the AI chat", under Cross-network connection in Active Servers: click to let them, after a question, and click again to take it back.
  - Every share starts without the chat. Your local network is not affected.
  - Before sharing, Code-XR says what a guest sees, does not see and can do.
- **An internet link opens only when you ask for it** (#1226): starting an analysis no longer opens a public Cloudflare link or offers to download `cloudflared` by itself.
  - Active Servers > Start remote connection shares one server, whatever the setting says.
  - Server Configuration > Internet link with every analysis brings the old behaviour back. It is off in a new installation; a value you already have saved is kept.
- **Your local network enters only with the link** (#1220): the address of a server ends in a key, and without it every address answers a refusal that says nothing about the project.
  - The QR code, the copied address, the details and the notification carry the key. With HTTPS there is one notification instead of two. An address without it, saved from before, no longer opens.
  - Server Configuration > Local network opens or closes it for every server, also the ones that are running. Open by default.
  - Close to the local network, in the actions of a server, ends its visits at once. Opened again, the link is another one.
  - HTTPS with Code-XR's certificate or your own, and HTTP. The address of WSL, Docker or a VPN is no longer offered first.
- **Open Project in Agent Flow** (AI AGENTS, Command Palette, #1218): analyses the whole project and follows your newest live Claude Code or Codex chat. Run it again and the scene that is running opens.
- **Commands on the open scene** (AI AGENTS > On the open scene..., Command Palette, #1221), what `/code-xr` does in Claude Code:
  - Go to File in XR Scene: the camera flies to the building. Also in the menus of the editor and the explorer.
  - Replay the Last Turns in Agent Flow: the last one, or up to ten.
  - Measure Again in the Open XR Scene: now, in place, at the same address.
  - Show Hotspots, Show Metrics of This File and Show What the Last Prompt Changed: lists whose rows open the code.
  - The last prompt is read from your Claude Code chat, which does not record what shell commands change: the list says so.
  - The chat that Agent Flow shows is marked in AI AGENTS.
- **Delete Old Claude Code Chats of This Project** (AI AGENTS > Agent chats, Command Palette, #1222): says how many there are and asks first. A chat that is running is always kept.
- **VS Code's AI chat points at buildings** (#1223): when an answer is mainly about one file, or one function, its building lights up in the open scene.
  - It only points: the chat gets no measurement of your code.
  - Setting `codeXR.agents.pointing`, on by default.
- **The chat panel and the microphone without the Code-XR plugin** (#1224): in Agent Flow, for the chat it shows.
  - The panel has what you type in your Claude Code or Codex chat and what it answers, not only what is said in the scene.
  - What you say in the scene is typed in the Claude Code of an integrated terminal, and its answer comes back to be read aloud.
  - Only while that Claude Code waits for a message: a sentence never answers a permission question. Nor is it typed while Claude Code is suspended with Ctrl+Z.
  - A message left half-written in that terminal is sent together with the sentence.
  - Without a sure match between chat and terminal there is no microphone. With the plugin, the plugin listens.
- **Explore Alternative Futures...** (Command Palette, #997): describe a change and Claude Code implements it in two to four ways at once (Minimal change, Clean structure, Defensive and tested, or your own strategies), each in its own disposable git worktree.
  - Every result is committed on its own branch and measured against the same commit: complexity added to product code and to tests, lines of code, functions, files, lines added and removed, the file that grows most, and your test command.
  - A panel compares them side by side, names the best future per criterion and suggests a balanced one with its reason. Adopt one (merged into your branch) or discard all; every worktree and branch is then removed.
  - Each future is a real Claude Code session you can resume in a terminal. Shared with the Code-XR IDE. Details: `docs/futures/README.md`.
- **Add MCP Server from Catalog…** (Command Palette, #709): pick a well-known MCP server (GitHub, Playwright, Context7, Postgres, Notion and a dozen more, grouped by category, each saying what it needs) and Code-XR puts its entry into your VS Code MCP configuration (`mcp.json`) for you to review and save. Secrets are declared as VS Code inputs, so VS Code asks for them when the server starts and keeps them in its secret storage; Code-XR never sees or writes them. Nothing is saved for you. On a VS Code without MCP, or when your `mcp.json` has comments, the entry opens in a new untitled document with a short explanation instead. The catalogue is shared with the Code-XR IDE (`packages/mcp-config`).
- **Voice defaults in Settings** (`codeXR.voice.*`, shared with the Code-XR IDE, #714): turn the scene's voice off, pick the recognition language (auto, English, Spanish) and the speech engine (auto, the browser's service, the local engine). An open scene follows a change at once; the scene's own switches still change language and engine until the page reloads.
- **Everyone sees what one person does on the table** (#1177), in every analysis, for people on the same computer, the local network or another network:
  - Agent Flow: timeline, turns, play, speed and view switches.
  - Agent Flow: a legend or a turn card opened with a click. A legend shown by resting the pointer stays yours.
  - Agent Flow: the function somebody carries with their hands, and over which building. Only they can send it.
  - The mark of a building with a note. What the note says stays yours.
  - Classic city, drill-down and dependency graph: the cards opened with a click, and the architecture smells.
  - Project evolution: play, pause, speed and frame. Any person can pause or move the movie.
  - Project evolution and historical comparison: the building legends kept open with a click.
  - Every chart: its type and each axis, at once. Two people changing two axes keep both.
  - DOM scene: rotation, collapse and the boxes opened with a click.
  - The guide's section and page. A screen that follows somebody follows the same person for everyone.
  - Somebody who joins later finds the same step and the same open cards.
  - What you do while the connection is down counts when it comes back, unless somebody else acted meanwhile.
  - A connection that comes back, or a refreshed analysis, no longer takes the controller to the first chart and fields.
  - A guest no longer sees buttons that only the host's computer can use; a refused request says why.
  - A short notice says who changed the table.
- **Talk to each other in the scene** (#367): the people of a session hear each other, on the same network and from other networks.
  - Everybody arrives muted. A click on the microphone, M, or a short press of Y or B in a headset mutes and unmutes.
  - Each voice comes from where its avatar stands, and the name over whoever speaks lights up.
  - Silencing somebody or changing their volume is only for you.
  - The voices go through the session itself, with no other service and nothing stored.
  - Two devices in the same real room stop playing each other after a moment, so nothing echoes or howls (#1248).
- **Say "Code XR" to talk to your AI chat** (#1227): with your microphone open, what you say after "Code XR" is the prompt, until you are silent for two seconds. Esc cancels it.
  - Only the person of the computer that runs Code-XR can do it, never a guest, not even through your loudspeakers.
  - A green light tells you that the AI is listening: around the window, and in a headset a thin still ring around you. The others see your name in green.
  - Holding V, the microphone or Y/B still talks to the AI alone.
- **The conversation with the AI, beside the shared screen** (#1202): what you say or type to your AI chat and what it answers stay in a chat panel attached to the right of the screen, next to the video call. The pop-ups that showed it before are gone. The answers keep their format: tables, lists, titles and code. You can scroll back, and everybody on your network reads it, also on a phone. Guests from other networks see it only with `/code-xr share chat on`, until `/code-xr share chat off`.
- **People panel** (#1228), beside the shared screen in every analysis:
  - Everybody sees who is in and changes their own name from the scene, in a headset too.
  - The administrator sees who wants to join and the code to give them, and where each person comes from. Guests are never sent the codes.
  - The administrator can expel a person, who is told so and cannot enter again with the link, and let them back in.
  - The administrator can make somebody else the administrator, and the person of the computer can take it back.
- **Whoever joins appears beside you, not on top of you** (#1208): everybody opened the scene on the same spot, and the avatar of who was already there covered the shared screen and the chat.
- **Your name when you join from the same network** (#1203): a headset, phone or computer on your local network is asked for a name before the scene, as guests from other networks already were. It is asked once per scene, remembers the last one you used there, and you can enter without a name. This computer is not asked.
- **The AI greets you by name** (#1200): when somebody starts or joins the session, the AI's face on the video call of Agent Flow says hello with their name, in Spanish or English, with different phrases for who comes back. Everybody hears it. It waits until you can: a browser that keeps new pages silent plays it with your first click, key or touch, whatever it is for. Without Code-XR's voice downloaded, or with `readAloud` off, the greeting is only shown. On your computer it is the name of your settings, which now counts however you open the scene and changes at once. Who has set no name is called "User" ("Usuario" in Spanish).
- **No more Star Wars names** (#1210): who enters without a name is User1, User2 and so on over their avatar and everywhere else, or Usuario1, Usuario2 when their browser is in Spanish. Everybody sees the same name for the same person.
- **Your AI chat can ask Code-XR for three things, and you choose which** (#1215):
  - What you last selected in the scene, so "this one" means the same to both of you.
  - What each turn of the chat changed (files, lines, functions, tests), from Agent Flow: a starting point, not a review.
  - The complexity hot spots and the metrics of a file or folder.
  - One setting each, on by default: `codeXR.agentData.*` in VS Code, Settings > AI Data in the IDE, `/config` in Claude Code. Off, the AI is not offered it, and the scene keeps your clicks to itself.
  - Only clicks made on your own computer count, never a guest's.
- **Everybody hears the AI agent** (#1191): what Code-XR's voice reads of your AI chat (its messages while it works and its answer) sounds for everybody in the scene: headsets and computers on your network, and guests from other networks.
  - Each person mutes it only for themselves with "Mute sound" above the shared screen, which also works in a headset. It becomes "Unmute sound" while muted.
  - The language and the AI chat are beside it (#1196). The page keeps only the microphone.
  - "Mute sound" also mutes the sound of a screen somebody else shares.
  - Muting it on your computer does not silence it for the others. The read aloud setting set to off reads nothing to anybody.
  - The face of the AI moves its mouth for everybody.
  - Guests get only the sound, not the text of the chat, and cannot make the voice speak or stop it.
- **Video call with the AI** (#1165): in Agent Flow, while nobody shares anything on the virtual screen, it shows the face of the AI whose chat is on the table.
  - Its mouth follows Code-XR's voice, it is quiet and still while you talk, and it looks up while the chat thinks or works.
  - Sharing a screen takes the panel; the face comes back when the share ends.
  - It calls from the cockpit of its UFO.
  - Sub-agents split the screen: each has its own tile and character, in its colour of the scene, with what it is doing. Up to six tiles.
- **Talk to your AI chat from the scene** (#1159): the scene's microphone (V, Y/B in a headset) and typed box (`/`) send what you say, as said, to the AI chat open on that folder: Claude Code with the Code-XR plugin, or a chat of the Code-XR IDE.
  - With no chat open, the scene shows no microphone.
  - The chat's answer is shown in the scene and read aloud; code, diffs, tables, commands and links are left out. Read aloud can be turned off.
  - Read aloud with Code-XR's own voice, the same in every browser, the Code-XR IDE and the headset (Supertonic 2, about 264 MB, downloaded once from huggingface.co after you accept; runs on this computer, #1164).
  - The voice is offered before the microphone opens, not after the first answer (#1164).
  - What the chat writes while it works is read too, before its answer (#1164).
  - Only from this computer: a guest or a headset on the LAN cannot talk to the chat.
  - Your words go to the chat that opened the scene with `/code-xr`, never to another chat on their own; a chat in a folder that only contains the project never hears them; with several chats and no opener, you choose (#1169).
  - One speech engine in every browser, the Code-XR IDE and every operating system: Code-XR transcribes on this computer with one model for Spanish and English (NVIDIA Parakeet TDT 0.6B v3, about 672 MB, downloaded once from huggingface.co after you accept, each file checked). The browser's speech service is no longer used and there is nothing to choose (#1175).
  - The words appear while you speak, in every browser, so you see what will reach the chat before you release the key; after the release the scene shows them with "Finishing" until the final text (#1175).
  - Presses of up to two minutes (was 30 s); a long press is transcribed in segments cut at its pauses, so the final text stays quick (#1175).
  - The old Whisper models are deleted once the new one is in place (#1175).
  - The speech engine runs in a thread of its own, and an answer that arrives while the scene reconnects still reaches it; if it is lost, the scene says the connection dropped instead of waiting in silence (#1173).
  - The speech model is loaded when a chat appears, so the first sentence does not wait for it (#1173).
  - The answer is read in the language it is written in (English or Spanish); when it cannot be read aloud, the scene says why (#1164).
  - The chat's messages are read one after another, in the order they arrive, and none is lost: the panel shows "+1", "+2"... with those still waiting, and "Next" (or the N key) skips to the next one (#1178).
  - What the chat says after its answer when it goes on by itself (background sub-agents finishing) is read too, until you type in the terminal; reading never stalls on a message whose audio or synthesis failed (#1189).
- **The invitation link says when it works** (#1174, #1179): you get it in seconds, and Code-XR tells you when Cloudflare has opened it, why when it does not open, and when it stops working.
- **Sharing no longer fails now and then** (#1184): the link is found however `cloudflared` reports it, and a tunnel without a link is replaced by another.
- **Claude Code plugin: the links to share a scene stand out** (#1197): a click copies them, and `/code-xr share copy` does it in any terminal.
  - The code for somebody who wants to enter is copied as easily (#1199): with a click in Claude Code, the only place that shows it.
- **A shared link copied from a terminal works** (#1195): a narrow terminal splits it into two lines, and the copy answered that the invitation was no longer valid. The link is shorter too, and one that was copied in part says so.
- **A scene opens to the network whatever its port** (#1176): it failed when the port was close to 65535.
- **Guests from other networks see less of your computer** (#1166): the folders above the project no longer reach them, and they never become host by themselves.
  - The same for devices of the local network, and for every path of a project on Windows (#1177).
  - Claude Code plugin: `/code-xr share internet on` opens the scene to other networks after asking, with a link, its QR code and one code per guest, and without the chat's words (#1166, #1180, #1194).
  - Claude Code plugin: `/code-xr` opens the scene to your local network too and gives its link and QR code; only that link gets in, it is the same port, and `/code-xr share off` keeps it on this computer (#1181, #1194). The setting `certificate` chooses the one Code-XR makes, your own or none (#1186). Every chat of a project uses the scene that is already open, so there is only one (#1188).
- **More settings** (#1168), shared with the Code-XR IDE and the Claude Code plugin:
  - Folders to leave out of every analysis, by name (`codeXR.analysis.excludedFolders`).
  - What is read aloud: everything, only the final answer, or nothing (`codeXR.voice.readAloud`).
  - The video call with the AI on or off, and the color of its robot (`codeXR.agentFlow.aiFace`, `codeXR.agentFlow.aiRobot`).
  - An open scene follows a change of the voice settings at once, without a reload.
- **How Agent Flow starts, in Settings** (`codeXR.agentFlow.*`, shared with the Code-XR IDE and the Claude Code plugin, #1154): real time, speed, Director camera, see-through neighbors and heat. An open scene follows a change at once.
- **One Claude Code session everywhere.** Continue the same Claude Code chat from Code-XR, claude.ai/code, the Claude mobile app or the terminal.
  - **Import a chat from claude.ai** in the AI Agents section: paste the claude.ai/code link and Code-XR brings the session into the folder with `claude --teleport`, branch included.
  - Right-click a Claude Code session of the workspace: **Continue on claude.ai** (Remote Control, after you confirm) or **Continue in the terminal**.
  - Remote Control needs a claude.ai sign-in, not an API key. Nothing is shared until you confirm.
  - **Continue sessions on claude.ai automatically** in the AI Agents section: one switch, after one confirmation, turns on Claude Code's own `remoteControlAtStartup`, so every Claude Code session (VS Code, terminal, Claude Desktop, Code-XR IDE) is reachable from claude.ai/code and the mobile app without any extra step. Off by default.
- **Agent Flow, the fifth analysis type.** Watch an AI coding agent work on the XR analysis table.
  - The project is a city: folders are plates, files are buildings.
  - Every agent is a worker. Sub-agents get their own worker and work in parallel.
  - Reads scan the building, searches send a radar, edits put up scaffolding and new floors, commands light up a test tower (green or red), permission requests raise a sign.
  - Hazard marks for files edited without being read, and for the files that import an edited file and were never read.
  - Timeline with replay, step by step or by turn, and live follow while the agent works.
  - Replay at the real pace of the session: **Real time** (on by default) makes each step wait as long as it took live (pauses between turns capped at 2.5 s). The 0.5x to 4x multiplier (1x by default) speeds it up or slows it down. With Real time off every step takes the same time.
  - See-through: the buildings that hide the one an agent works on fade to an outline, so the work stays visible from wherever you stand. It follows your point of view and can be turned off in the controller.
  - Session metrics: reads, writes, searches, runs, failures, blind writes, unverified edits, code line and complexity deltas.
  - Sources: Claude Code and Codex sessions of the workspace, read locally from their transcripts. Nothing leaves your machine.
  - Open it from the AI Agents section of the sidebar or with **Code-XR: Watch an Agent in XR (Agent Flow)**.
  - MCP servers as planets: every MCP server the agent loaded is a planet in the sky behind the city (Jupiter, Saturn, Mars, Neptune, Venus, Uranus, Mercury and the Moon), with its name on a plate above it.
    - An MCP call by the agent or a sub-agent: the UFO turns magenta, raises a satellite dish and opens a link to the planet (signal rings up, data down, the planet pulses).
    - A planet's card stands over its name plate, and its call total follows a live session (#604).
    - Hover or click a planet for its calls, tools used and last tool. A server loaded mid-session appears at that step.
  - Legend cards that line up from the viewer's side no longer cover each other, whatever their depth; a leader to a target above its card leaves from the card's top (#604).
  - Readable labels: legends, the step label, UFO name tags and planet plates move by themselves to a nearby spot when a building, a roof, a UFO, a planet or another label covers them from where you stand, and back when it is clear. One shared placer that any Code-XR label can use (#611).
  - Function floors: each building is split into one floor per function of its file, bottom to top in source order, in two tones so neighbouring floors read apart.
    - Untouched floors keep the building's grey; a floor the agent read or edited keeps a soft tint of that action.
    - The floors the current step reads or edits light up in the action's colour, with an outline: exactly the functions it works on, not the whole file.
    - A function the agent writes from scratch gets a new floor, built in front of you when the step plays.
    - Resting the pointer on a floor names its function, its lines and how many times it was read and written.
    - Line data comes from Claude Code's edit and read results and from the Code-XR IDE's agent locations; a step without it lights the whole building, as before.
  - Director camera: on a desktop screen, press **C** (or **Director** in the controller) and the camera flies on its own to wherever the action is while a session replays or runs live: the UFO at work, the building being written or demolished, the planet being called, sub-agents taking off from the hangar, the control tower on a run, and a wide shot at the start and when nothing happens. Smooth eased moves, a minimum time per shot so it never jitters, a badge naming the shot. Off by default; any camera move of yours (wheel, drag, movement keys) hands the camera back at once; never in VR or AR; reduced motion cuts instead of flying (#620).
  - Director camera follow-ups: turning it off flies you back to where you were; on a desktop screen Q / E (or PageDown / PageUp) move the camera down / up in every XR scene; panels that would block the shot are hidden (and not clickable) while the Director runs; a control bar at the top of the screen keeps playback, speed, view toggles and Exit Director at hand (#679, #680, #681).
  - Sub-agent hangar: when the agent delegates, its UFO docks on the control tower and coordinates; each sub-agent waits in a hangar beside it, takes off on its first step, stays linked to the tower by a radio line and lands back in its bay when done. The hangar and the tower have their own pinnable cards. In the IDE, Claude Code chats draw their sub-agents too (the Agent call and the tools each sub-agent runs are read from the chat itself). When the main agent keeps working while its sub-agents are out, it flies to its work and monitors them on the fly: a turning radar dish and a radar ring on its UFO, with the radio links following it.
  - Turn summary card: when a turn of the agent ends (replay or live), a card behind the city says what it left behind: files created, edited, moved and deleted, functions added, removed and changed, lines added and removed, the tests it ran with their verdict (green passed, red failed), failed steps and duration. Each file row flies the camera to its building and pins its card. It goes on the next step, after 12 s, or with its X; click a turn label under the timeline, a turn ring or **Turn card** in the controller to see it again. The controller shows the last finished turn in two lines (#1127).
  - The timeline is time travel: at any step the city shows the project as it was then, and playing forward builds each change.
    - Files created, deleted, moved or renamed appear and disappear in their step, whatever tool did it: shell commands (`rm`, `git rm`, `mv`, `git mv`, `cp`, `touch`, `> file`, `tee`, `sed -i` and their PowerShell and cmd forms), Codex patches (including moves) and the IDE's agents.
    - A function the agent deletes keeps its floor until that step, then the floor comes down.
    - Growth, fades and floors animate when a step plays; before, they finished on the next frame, so a replayed step showed its result already built.
    - Deleting or moving a file no longer counts as a blind edit.
  - Legends above the city: the building card, and the function card beside it when you point at a floor, float above the tallest building with a line down to what they describe, so they no longer hide the buildings around them.
    - Click a building to pin its card; it stays while you look at others and follows the playhead. Click it again to remove it.
    - The numbers on the cards are those of the moment on the timeline (lines of code, change, reads, writes), not the end of the session.
    - With See-through on, the buildings in front of a pinned or hovered building fade while its card is open, so it is always in sight.
    - The label of the current step floats in the same band.
  - Agents fly UFOs: each agent is a flying saucer in its colour, cruising above the tallest building and below the legends, so it is always in sight.
    - Buildings are at most 0.55 m tall, so the UFOs fly at the height of a standing viewer's eyes.
    - It glides from file to file at its altitude; the trail draws the flight path in the sky.
    - Over the building it works on it lights a tractor beam and a halo on the roof (read colour on a read), following the building while it grows.
    - Subagents fly a little lower than the main agent; they are born from the main UFO and fly back to it when done.
    - UFOs at the same building or spot share it side by side: a row across your line of sight, at one height and a clear gap apart, with their name tags alternating above and below the saucers so none covers another (#609).
    - The UFO dresses for what it is doing: the action's colour plus an accessory. Reading glasses on a read, a magnifying glass on a search, a hard hat on an edit (green on a new file), a beacon on a run (red if it fails), thought orbs while thinking, an hourglass while waiting for permission, antennas on a delegate. The rim ring and its lights change with it; the name tag keeps the agent's colour.
    - Each leg of the flight path is drawn in the colour of the action the UFO flew there to do.
    - A search the agent runs in the terminal (`grep -rn`, `rg`, `git grep`, `find`) lights the beacons on the files it found, as the Grep tool does; the pattern is no longer taken for a file (#457).
    - The UFO keeps flying smoothly when the scene drops to low-performance mode (for example a laptop on battery); only the system's reduced-motion setting turns the flight off. Legends and rings follow a growing building a few times a second instead of every frame.
  - Steady while the session refreshes: re-analyses, live revisions and function reads never hide the UFOs, flatten the floors or stop a replay. Floors survive edits above them, files the analyzer cannot read for a moment (a file still open on Windows) and paths spelt in another case.
  - Floor accordion: while the agent reads, edits or searches one file, its building is pulled out of the city.
    - The floors lift above the roofs around it and spread apart, so none is hidden behind other buildings.
    - The worked floors and their neighbours carry the function's name; the agent's UFO rises above the opened stack and beams down onto it.
    - In a file with many functions the gaps round the worked floors open widest, and the opened stack has a height cap.
    - When the agent moves to another file, or runs a command, the floors fold back into the building.
  - Searches mark the files they found, also when the agent searches from the terminal (`grep`, `rg`) or with Claude Code's Grep in the Code-XR IDE: each match gets a tall beacon with a glowing roof cap that stays lit while the search lasts. Only files of the analysis are marked; a search never adds a building.
  - The UFO also climbs while an accordion opens under it, so the opened stack never hides it.
  - Clearer action animations (#594):
    - A deleted file turns red and comes down floor by floor from the top, with dust at its foot; no scaffold or crane stands on it, and its outline fades in once it is gone.
    - The scaffold grows up from the ground when an edit starts and folds down when it ends.
    - New floors are lowered from above one after another and land with a small ring.
    - A read sweeps a bright band down the building with a soft wake above it (the part already read), also over an opened accordion stack.
    - The animations keep pace with the playback speed.
  - While the agent works on with sub-agents out, the label of the current step says how many it is monitoring.
  - The session list in the controller updates by itself when a chat of the Code-XR IDE starts or is deleted; a deleted chat no longer comes back as its Claude Code transcript.
- **Code forecast, the sixth analysis type (#618).** Which files will change next, and which will need a bug fix, learned from the project's own Git history and drawn as weather over a city on the XR analysis table.
  - Storm clouds with lightning over the likeliest bug fixes, rain over the likeliest changes, a thin overcast over busy files, sun glints on calm ones. Buildings are coloured by bug-fix risk.
  - A forecast panel with the top 10 (Bug-fix and Change tabs), the back-test beside a naive baseline (precision@10, AUC, recall@10, base rate) and "Trained on N commits". Hover a building for its probabilities and the three strongest reasons.
  - A transparent model: an L2 logistic regression on 11 history features, deterministic, computed on your machine in seconds. Needs at least 75 non-merge commits; a folder outside Git says so. Pick **Code forecast** in the mode switcher of a folder or project analysis. Details and honest limitations: `docs/forecast/README.md`.
  - **Knowledge layer (#640)**: switch the panel to *Knowledge* to colour the city by who knows each file (a colour-blind-safe colour per main owner, initials by default, names on request), see files nobody active knows as grey ghosts, and read the project's truck factor ("Truck factor 2: if A.M. and J.D. left, 63% of files would have no active owner"). Computed from the same Git history pass, on your machine. Agents get `get_knowledge`, and `get_file_risk` says when only one active person knows a file.
    - The pinned file card (Show in XR, risk lens, briefing) no longer covers the truck-factor banner: it steps aside through the shared label placer (#651).
- **Health timeline (#654).** See whether the project is getting riskier or healthier, not only where the risk is today:
  - The Code Forecast replays its own Git history window by window (no second Git walk): truck factor, orphaned and single-owner files, and how many storms the model of that time saw.
  - A **Health** card at the foot of the forecast panel.
  - A health strip in the **Project evolution** HUD that follows the playhead.
  - A trend line under the **Project Briefing** headline ("Truck factor went 3 -> 1 in the last 6 windows").
  - Agents get `get_health_timeline`, with the movie's unusual events placed on their window.
  - Older forecasts still load; Recompute adds the timeline.
- **Project briefing (#646).** **Code-XR: Project Briefing** opens one ranked "what to look at today" list that merges the Code Forecast, its Knowledge layer, the architecture smells and recent unusual history: a file several analyses point at is one card with every reason, ranked higher; dependency cycles, the truck factor and recent bursts get cards of their own. Each card says what to do today and offers **Open file**, **Show in XR** and **Ask agent**. Works with whatever analyses exist and names the missing ones; follows the light or dark theme. Agents get the same list from `get_project_briefing`. Details: `docs/briefing/README.md`.
  - In Spanish when VS Code is in Spanish: titles, reasons, advice, the headline and its trend, the buttons and the messages; file paths and identifiers stay as they are. The Briefing tour's cards, controls and narration follow the scene page's language. Agents get English unless they pass `locale: "es"` to `get_project_briefing`; **Copy for an agent** always copies the English text.
- **Accented text in the XR scenes (#664).** The scenes' 3D text now uses a bundled Roboto font that covers Latin-1 and Latin Extended-A (á é í ó ú ñ ü ç ¿ ¡ « » — … and the rest), so author names in the Knowledge layer and the Spanish Briefing tour cards keep their accents. The font ships inside the extension, so scene text no longer downloads A-Frame's font from its CDN and renders offline. Characters outside the font fall back to their base letter or "?".
- **Risk lens in the editor (#637).** While an XR analysis of a folder is open, line 1 of each of its files shows its Code-XR risk as a CodeLens, e.g. `High risk · Storm: 41% bug-fix · in a dependency cycle · why?`: the same briefing agents get from `get_file_risk`.
  - Click it for the reasons, the precautions before editing, **Show in XR** (the open scene switches to the Code Forecast with the file focused) and **Ask agent about this risk** (a prompt with the briefing, drafted and copied, never sent).
    - *Reveal in XR Scene* also takes `{ mode: 'dependency-graph' }` (the scene opens the dependency graph and marks the file's node once it is drawn) and `{ mode: 'evolution' }` (the scene opens the project evolution), for the project briefing's cycle items and history events (#646).
  - It refreshes when the analysis changes or the forecast appears, without polling or running Git. Turn it off with `codeXR.editor.riskLens.enabled`. Details: `docs/editor/risk-lens.md`.
- **Code-XR context for AI agents over MCP (#632).** Copilot agent mode (and any MCP-aware chat in VS Code 1.101+) sees a read-only **Code-XR** MCP server with the project's measurements and predictions.
  - `get_file_risk`: one call before editing a file returns a HIGH/MEDIUM/LOW briefing that joins the Code Forecast, architecture smells, metrics and unusual history events into "be careful because" reasons and concrete precautions.
  - `get_forecast` (with the back-test quality and how far to trust it), `get_architecture_smells`, `get_evolution_anomalies`, plus metrics, hot spots, dependencies and evolution.
  - The server follows the analysis you open, refresh or close without restarting the chat. It only reads the analysis folder: no network listener, no Git, no writes. Older VS Code versions simply do not offer it. Details: `docs/agents/code-xr-mcp.md`.
- **Drill-down: analyse any file or folder from inside the XR scene.** Pick a building or a district on the table, press **Analyze file** or **Analyze folder**, and the table switches to that analysis in place, on the same server, without reloading the scene.
  - Breadcrumb bar on the table's front edge: Back, Forward, Home and `project > folder > ... > current`. Any crumb jumps back up.
  - Fast jumps: each file's result is kept by content hash, as in the live re-analysis. A jump only sends to the analyzer the files with no result yet or that changed since; the files of the project analysis are never analysed again.
  - A loading card with the elapsed time when a jump takes longer, and a status line that says how many files were reused and how many analysed.
  - Shared with the whole room: every participant follows the same view, and anyone can drive it.
  - Saving a file refreshes the drilled view, a folder or the functions of a file, while you stay in it, even outside the analysed folder.
  - The table's controller stays the analysis controller: change the chart type or the metrics and the drilled view follows.
  - Drilled into a file, the controller switches to the file analysis' fields, and back to the folder ones when you go up.
  - A plate on top of the controller names what is on the table: files in green, folders in purple.
  - Resting the pointer on a building or a district shows a preview card with its metrics (height, area, colour), in place of BabiaXR's legend. It disappears as soon as the pointer leaves. BabiaXR's own legends stay off in these views, also after a save redraws the chart.
  - A click pins the card, with its buttons. Several cards can be pinned at once (up to six); each one closes with its X or a second click, and they sit side by side with a line to their building.
  - Cards turn to face whoever opened them: in a shared room each person sees their own cards facing them.
  - Also from the editor: **Code-XR: Analyze in XR Scene** on a file or folder (explorer, editor and tab menus) switches the running scenes to it.
- **One person, many views.** The XR scene open on your own computer, in a browser tab or in the Code-XR IDE, is one person in the room: one avatar for your guests, and one camera. Move in any view and the others follow; a view opened later starts where you are. Guests through remote access or the LAN stay separate people.
- **Windows and glow on the boats chart (BabiaXR 1.5.0).** Two more metrics on every boats chart, in the classic analysis and in the drilled views.
  - Windows: a whole count drawn as windows on each building. Files: high-complexity functions. Functions: maximum nesting depth.
  - Glow: how much the building lights up, from 0 to 1. Files and functions: heat.
  - Heat is new in the analyzer: how much a file or a function changed in the 90 days before the repository's last commit, from 0 to 1 within the analysis (the hottest is 1). Uncommitted changes count as the hottest. Files count commits, functions count recently changed lines. Without git, heat is 0 and nothing glows.
  - The mapping controller and the settings offer, for each one, only the fields of the kind BabiaXR accepts (counts for windows, 0-1 ratios for glow), plus None to turn it off.
  - Mappings saved before this release get the new defaults; a None you chose stays.
  - A field the analyzer does not provide leaves windows or glow off with a warning, never fails the analysis.
  - The preview and pinned cards also list windows and glow.
- **Code-XR's own city chart.** Agent Flow draws the project with a new chart modeled on BabiaXR's boats layout, so the agents and their work are part of the chart.
- **Avatar gallery.** **Code-XR: Choose Avatar** opens a gallery of the avatars instead of a list of colour names.
  - Each card shows the avatar robot in its colour, rendered from the same model and tint the XR room uses, so you see how the others will see you.
  - Automatic shows as a silhouette: each room still gives you a colour nobody else is using.
  - The Code-XR IDE shows the same gallery in its Settings section.
- **Connectors in the AI Agents section** (#782), the same status the Code-XR IDE's Connectors page shows.
  - One row each for Claude Code, Codex and Gemini CLI: **Signed in**, **Not signed in**, **Installed** or **Not installed**. Code-XR looks for the command on PATH and for evidence of a sign-in (the tool's credentials file exists, or one of its key variables is set). Nothing is run, opened, read or sent.
  - One row for the Code-XR MCP server: available to VS Code chat, or needs VS Code 1.101 or later.
  - Clicking an agent that is missing or signed out shows the vendor's own install or sign-in command and opens it in a terminal only after you confirm. Code-XR stores no key. **Check again** looks once more; closing a setup terminal does it too.

#### Changed

- **Smaller control panel** (#1565): the chart and each dimension are a tab that shows its current value, and only the options of the open one are listed.
  - Every chart and metric can still be chosen. The panel is about half as tall and keeps its size from tab to tab.
  - Bigger letters, and metric names that are no longer cut.
- **Agent Flow opens nearer the table** (#1556): the city and the timeline are read without walking first.
- **The guide and the Virtual screens panel start folded in Agent Flow** (#1560), each with a Show button. What somebody opens stays open. Virtual screens can be folded in every analysis.
- **The buttons of the call are above the screen** (#1559), where the MCP planets do not cover them.
- **The dependency graph and the project evolution are ready without opening their modes.** Every XR analysis keeps its dependency graph up to date in the background, as the LivePanel already did, and makes one project-evolution movie about half a minute after it opens when it has none (Git repositories only). Agents can read both from the first minute, and opening those modes is instant (#610).
- **BabiaXR updated from 1.3.4 to 1.5.0** in every scene, example and test page, in the extension and the IDE.
- **One realtime layer: live updates moved from Server-Sent Events to WebSocket.** Every realtime channel of an analysis server is now a WebSocket.
  - Live reload of XR scenes and DOM pages, and LivePanel updates, use the new live channel (`/codexr-live`). The collaboration room keeps `/codexr-room`.
  - Live reload now also works through Cloudflare remote access, which does not support SSE.
  - Pages reconnect on their own with back-off (1 s up to 30 s), and detect a connection that went silent after sleep or a network change.
  - After a reconnect, a page that missed an update catches up once: the XR scene refreshes its data, a DOM page reloads, the LivePanel reloads its data, dependencies and comparison status.
  - Same behaviour in the VS Code extension and the Code-XR IDE.
- **Collaboration stays in sync with several people, locally, on the LAN and through remote access.**
  - The shared screen reaches every guest. Guests through remote access no longer wait forever in the wrong room, every relay viewer hears the audio (not only the first), a LAN viewer whose direct connection fails falls back to the relay, and "Switch source" keeps relay viewers live.
  - A share ends when the sharer leaves, so the next person can share on that screen.
  - Only the person sharing can stop a share; resizing or moving a screen no longer stops it for everyone.
  - Relayed audio resumes on the first click or key when the browser started it muted, and its latency stays bounded.
  - A browser without WebCodecs says so instead of showing a black screen.
  - Connections stay up through remote access, which closes WebSockets idle for 100 s, and a dead connection is noticed within a minute instead of leaving a frozen avatar.
  - Coming back after a dropped connection or a reload keeps your name and colour, and a host who drops gets the host role back from the guest who held it meanwhile.
  - Removing a participant closes every view they have open and all their connections, and revokes a remote guest's access.
  - After a reconnect the scene drops what was removed while you were away. If the session cannot be reached for a while, the page says so.
  - One room connection per page (pages used to open about fifteen).
  - Project evolution: people seeking at the same time end on the same frame. A chart mapping change made while you play the movie is applied when you pause.
  - Avatars no longer flicker between two views of the same person and turn the short way round.
- **Smoother XR scenes, especially Agent Flow.**
  - The render budget follows the headset's own frame loop, so it keeps adapting inside VR (Meta Browser stops the page's frame loop there).
  - XR scenes render both eyes in one pass (multiview) where the headset supports it.
  - Agent Flow compiles its shaders when a session opens, instead of stalling mid-replay the first time an effect appears.
  - Agent Flow draws the controller panel and timeline texts in one call (79 text meshes to 6), creates about half the garbage per frame and no longer draws transparent double-sided parts twice.
  - `npm run bench:xr` measures the scene (draw calls, shader compiles, frame time, garbage) and compares it with an earlier run.
  - Pointers (mouse, gaze, both lasers) are no longer re-tested against the scene every frame: a still pointer about ten times a second, a moving one every other frame, and a click always lands on what the pointer showed. Instanced objects (Agent Flow's buildings and floors) skip the instances a ray cannot reach.
  - The label placer (Agent Flow's floating cards and plates) only ray-tests what can actually hide a label, the largest JavaScript cost of an Agent Flow replay.
  - `npm run bench:xr` also reports the CPU time of a whole frame and the pointer raycasting per frame.
- **Dependency graph from the first second** (#1217): choosing it while it is still being made waits for it, instead of saying that an analysis is already running.
- **Changing the chart** (#1230): a new chart comes with its dimensions already mapped, so the next analysis opens. A configuration left without a mapping recovers by itself.
- **Saving a file keeps its recent activity** (#1233): the building lost its recent commits and its glow until the project was measured again.
- **LivePanel of a project** (#1238): Max Complexity is the one of its most complex function, not the highest average of a file, and the date is the newest of its files.
- **Open Babia examples view** opens the Code-XR side bar (#1236): it did nothing.
- **Exports** (#1232): the folder no longer carries the path of the project or of the home folder of the computer that made it.
- **Failed analyses** (#1231): counted apart ("1 failed"), and choosing one offers the reason, Try Again and removing it.
- **Ending a share** (#1229): only its guests lose access. A page of this computer keeps its place, and a link of it not opened yet still works.

#### Fixed

- **The virtual screens no longer open below the floor** (#1572): on a slow start, a page told the room that its screens were at 0 0 0, and everybody who came later got them there.
- **The control panel no longer overlaps the table** (#1564), from any side and in every analysis, also when it is wide.
- **Two guests who join at the same moment** (#1557) no longer stand on the same place.
- **Download of cloudflared** (#1555): when it stops half way, the message says so, never an error about streams.
- **The dependency graph of Code-XR joins each file with the ones it really imports**:
  - Python, JavaScript and TypeScript imports follow the rules of the language: packages, relative imports, `tsconfig.json` paths and workspaces. In Django, 3,539 of 9,053 imports were missing and 2,748 went to an unrelated file.
  - A C or C++ `#include` reaches the header it names, and an import never a file of another language.
  - A call only reaches a file that the source can use: one that it imports, one behind its `index` file or package, or a neighbour of the same Go package. Sizes and cycles no longer count unrelated files.
  - PHP imports are found by the namespace that each file declares, as Composer maps it, and Kotlin ones too.
  - Aliases of Vite, webpack, Nuxt and SvelteKit (`@/`, `~/`, `$lib/`) and the `imports` of `package.json` reach their file.
  - A base class declared in the same file is no longer an outside package, and `use App\{Cart, Shop}` of PHP reaches each file.
  - `import pydantic` is no longer the `examples/pydantic` of the project, and the main package of a Go module is the file with its name.
  - In the graph of one file, an import of Java, Kotlin or Swift counts once and not twice.
  - Lua modules with an `init.lua`, and Ruby libraries that have the name of a file of the project.
  - An import of a Kotlin function, or of a whole package (`import shop.dto.*` in Java, Kotlin and Scala, `using Shop.Models;` in C#), reaches the files it uses instead of an outside package with the name of the project. In ktor, 296 imports between files are now 9,013.
- **The project evolution of a file or folder younger than its project** shows its own history: it had few frames, or none.
- The Python environment of Code-XR is made also when pip is set to install for the user, and deleting it waits for a set-up in progress.
- A Python process ended by the system in the middle of a movie, a comparison or an export is replaced at once, instead of after two minutes.
- When Git is missing, or refuses a folder of another user, the history modes say so, with the command that solves it.
- **Agent Flow follows any chat** (#1266): transcripts over 512 MB or 60,000 steps, one that is written again, a sub-agent whose details arrive late and a Codex chat with long instructions.
- **The list of AI chats of a project** has its 25 newest ones, also when a folder with a similar name (`shop`, `shop-old`) has many newer ones (#1265), and opens at once with hundreds of chats (#1267).
- **Claude Code plugin, one scene for all the chats of a project** (#1253):
  - `/code-xr stop` never ends another program that got the process number of a scene that was killed (#1260).
  - A second Claude window that opens or closes no longer leaves the first one saying that no analysis is open (#1261).
  - Two windows that type `/code-xr` at the same time, or while the scene is still being analysed, share one scene (#1262).
  - A window suspended with Ctrl+Z no longer leaves `/code-xr` waiting for ever in the others: they go on after 3 seconds, and it is not closed (#1263).
  - `/code-xr turn` no longer loses the first turn of a chat when another window opens, nor all of them after Claude Code was killed (#1264).
  - A closed scene leaves nothing behind: about 4 MB of files each time (#1268) and a watcher that went on working at every save (#1278).
  - A setting changed in one window is not undone by a command of another one, and Tab answers while the scene is being analysed (#1280).
  - Claude is told when the turns that Agent Flow follows are those of another chat, and no longer takes them for its own (#1281).
  - After `/clear` or `/resume` you can go on talking to Claude from the scene ([#1296](https://github.com/Code-XR-Project/Code-XR/issues/1296)).
  - What you say in the scene while Claude works is kept and answered in order, and the chat no longer disappears from the scene ([#1297](https://github.com/Code-XR-Project/Code-XR/issues/1297)).
  - The scene is told when an answer was stopped or failed, instead of waiting for it ([#1298](https://github.com/Code-XR-Project/Code-XR/issues/1298)).
  - After `/clear` or `/resume`, Agent Flow goes on with the new chat of that window ([#1304](https://github.com/Code-XR-Project/Code-XR/issues/1304)), also when it is typed twice ([#1331](https://github.com/Code-XR-Project/Code-XR/issues/1331)).
  - Agent Flow finds the Claude Code chats of a project whose path is very long, or whose drive letter Claude Code wrote in another case ([#1310](https://github.com/Code-XR-Project/Code-XR/issues/1310)).
  - When `/code-xr` cannot analyse the project it says why at once, instead of waiting five minutes, and an analysis longer than that opens its scene ([#1314](https://github.com/Code-XR-Project/Code-XR/issues/1314)).
  - In a repository with many files that Git does not follow, prompts go at once after `/code-xr` and at most 20 MB are copied for `/code-xr turn`, which no longer tells old files as new ([#1328](https://github.com/Code-XR-Project/Code-XR/issues/1328)).
  - The `focus` command that `/code-xr hotspots` suggests always finds its file ([#1330](https://github.com/Code-XR-Project/Code-XR/issues/1330)).
  - Closing Claude Code with a scene open always closes the scene, its files and its internet link ([#1332](https://github.com/Code-XR-Project/Code-XR/issues/1332)).
  - After a scene file that could not be written once (an antivirus on Windows), `/code-xr` works again and makes no second scene ([#1334](https://github.com/Code-XR-Project/Code-XR/issues/1334)).
  - A setting typed while another window makes the scene reaches it ([#1335](https://github.com/Code-XR-Project/Code-XR/issues/1335)).
  - Talking to Claude from the scene: a sentence that `/clear` leaves without an answer is told to the scene ([#1336](https://github.com/Code-XR-Project/Code-XR/issues/1336)).
  - `/clear` typed during the analysis takes the scene's voice and Agent Flow to the new chat ([#1337](https://github.com/Code-XR-Project/Code-XR/issues/1337)).
  - Files with accents in their name count their recent commits, in the heat metric and in the hotspots ([#1344](https://github.com/Code-XR-Project/Code-XR/issues/1344)).
  - A set-up of the Python environment that was cut short is asked for again, instead of analysing without its packages (#1354).
  - Two answers that reach the scene at the same moment are both there (#1355).
  - An old chat that is resumed opens in Agent Flow at once, also when the project has more than 25 newer ones (#1366).
  - Agent Flow follows `cd` in a shell line: the files of `cd apps/x && rm a.ts` are those of `apps/x`, and what is written outside the project makes no building (#1370).
  - Agent Flow finds the chats of a project opened through a link, and draws their files (#1371).
  - Agent Flow counts the commands of a line in their order: `mv Foo.ts tmp.ts && mv tmp.ts foo.ts` leaves one building (#1372).
  - The Codex command of Code-XR works again: it is `$code-xr` now, because Codex took its custom prompts out (#1379).
  - Agent Flow reads the chats of the current Codex as they are: one turn for each prompt, a planet for each MCP server, and no sub-agent among the chats (#1380).
  - Without a scene open, Claude and Codex are told to ask for `/code-xr`, not only for VS Code (#1382).
  - Agent Flow knows the folder of a command written with `~`, `$HOME`, `$(pwd)`, a variable of the same line or a loop (#1370).
  - In Agent Flow, a file replaced by its edited copy is no new building, and what a command leaves in the temporary folder does not hide the files it read (#1372).
  - Agent Flow makes no empty turn when Claude only says that a background task ended (#1391).
  - A chat where `/code-xr` was the first thing typed takes its name from its first prompt (#1392).
  - A scene exported into the project (`/code-xr export demo`) no longer adds its scripts to the city (#1393).
  - `/code-xr status` gives the number of files the city has now, also after a branch switch, and not the one from launch (#1395).
- **Python set-up**:
  - It says which Python it needs (3.10 or later) and skips one that is too old; before it failed with pip's own text.
  - An environment that a system upgrade left without pip is rebuilt instead of failing at every start.
  - A project with a file called `venv.py` or `json.py` no longer breaks it, nor is that file run.
  - Installing may take ten minutes, not one, for slow networks and antivirus programs.
  - Two windows that open at once no longer set it up at the same time.
  - Recreate can be cancelled at its second question, and an environment whose set-up stopped halfway can be deleted.
- **A whole working day with Code-XR**:
  - Reloading or closing VS Code in the middle of an analysis ends it. Python went on to the end of the project, once per reload.
  - A closed analysis deletes its files. They stayed until the next start of VS Code, and the caches of its dependency graph and its Git timeline for good.
  - Stop Server and Stop All Servers also stop watching the folders of the analysis.
  - With two windows open, changing a server setting in one no longer brings back what the other had changed, such as servers closed to the local network.
  - Analyze File (XR) says when a file has no functions to draw, instead of reporting a configuration error.
  - An analysis started with no folder open says to open one.
  - The confirmations have one Cancel button, not two.
- **Visualize Data**:
  - A `null` in a record no longer hides the fields after it.
  - Texts that start with digits, such as addresses and dates, are no longer offered as numbers.
  - JSON files saved as UTF-16 or with a byte order mark are read.
  - JSON files with large nested values no longer fill the field picker and the stored state of the workspace.
  - Two stored visualizations with the same name can be open together.
- Open Active Analyses, in the message about an analysis that already runs, opens the sidebar. It did nothing.
- Project Structure and Files by Language no longer say 0 files in a project with a folder of more than about 120,000 data files. They are not scanned again at every save or for changes in `node_modules`, and the scan of a large project takes about half the time.
- Clicking a file in Project Structure that is already analyzed no longer says that its analysis started.
- Analysis settings changed in two windows no longer undo each other, and a loaded profile reaches the analyses that are running.
- Run Last runs the analysis its label names, also after another window ran a different one.
- Analyze Directory (LivePanel Deep) asks which folder when several are open.
- Launch Example, Show Example Details and Open Examples Folder work from the Command Palette.
- The warnings of a deleted file leave the Problems view, and return with the file. Switching branch no longer starts a Python process per changed file.
- Comparing a branch of files with long paths works on Windows.
- **Server Configuration command and the Configure buttons** of a missing certificate: they ask for the mode and its files, and save them. They said that the configuration was updated and changed nothing.
- **Guests from other networks are told that the session ended** however its server stops: also when its analysis is closed or launched again.
- **Analysis settings** (#1241):
  - Choosing a delay no longer turns on an auto-analysis that you had turned off.
  - After Reset to Defaults or Load Profile, the first click on a setting works.
  - Reset to Defaults brings back every default, the secondary sort too.
  - A custom delay of 0 ms is 0 ms. It waited 3 seconds.
  - A setting that cannot be saved says so.
- **Errors that say what happened** (#1241): when an analysis fails, the message is the analyzer's own, not "exit code 1". A wrong XR configuration is reported once, not twice.
- **Two XR launches of a folder at the same time** no longer delete each other's files (#1241).
- **A strange address no longer ends the session** (#1255): a request for `//` ended the process of the scene. Anybody with the public address could send it.
- **Everybody in the same room** (#1257): a tab that came back after its server started again, or that could not ask for its room once, was alone in another one.
- **Entering with an invitation** (#1258): a good link was called not valid after opening it four times, with four people at the same address, or five minutes after opening it. Now it works, and each failure says what happened.
- **The people panel says why** it could not make a new code, expel or change the administrator (#1259). It did nothing and said nothing.
- **Many people in one scene** (#1269): with 60 people moving, the server needs a quarter of the processor time. Who has a slow connection skips old positions, so the voices do not wait behind them.
- **A guest who watches a shared screen and then shares their own** no longer gets their own video back (#1270).
- **Sharing a scene twice at once, or stopping while the link opens** (#1274): one tunnel, and none after stopping. The second one could not be stopped, and a stop could be shown as a failure or end the next share.
- **`/code-xr share off` while the internet link opens** closes it (#1279). It said that it was already off, and the link opened later.
- **Sharing two scenes at once the first time**: they wait for one download of `cloudflared`. Before, each spoilt the other's and neither got its link. A download that stops arriving ends after 30 seconds with a message.
- **A full disk while a voice downloads** ends the download with its reason. Before, it could close the IDE's service or `/code-xr`.
- **Settings of the servers**: changed twice in a row, the file could be left broken and everything went back to the defaults.
- **A shared screen seen from another network** keeps its shape when the shared window is resized, and over a slow upload it shows fewer frames instead of older and older ones. Cancelling your own share leaves the screen somebody else began to share meanwhile. A long share no longer keeps a connection for each viewer who left.
- **Virtual screens added from two windows of the same computer** (the IDE and the browser) no longer take each other's name, which left the first one stuck.
- **Shared screens that are not 16:9** (a tall window, a 4:3 monitor) are no longer stretched: the picture keeps its proportions inside the screen.
- **A malformed message from a visitor** no longer ends the scene for everybody.
- **Host role**: giving it to one person and then to another no longer leaves two hosts when the first comes back.
- **Sharing a screen after a change of network** goes on, instead of saying that somebody else is sharing.
- **Removing somebody whose headset or phone is asleep** takes them out of the list at once, and letting them back in works the first time.
- **Stopping a server twice** no longer says that it did not stop cleanly.
- **Secure address of the local network**: opening two scenes at once for the first time could leave a certificate that never worked. A broken one is now replaced by itself.
- **Turning the local network off** right after turning it on, or `/code-xr share off` while the scene is busy, is the last word: no scene opens to the network afterwards.
- **Two shared scenes of the same computer** can be open at once in a headset or a phone. Before, opening the second put its visitor out of the first.
- **A scene whose file is gone** no longer shows its folder to visitors.
- **Microphone**: turning it on, off and on again quickly no longer leaves it recording while the panel says that it could not be opened. Being removed, or the end of the session, closes the microphone and the shared screen.
- **Two devices in the same real room** stay silent to each other after a reconnection, so the echo does not come back.
- **Reading answers aloud**: a long answer without full stops is read to the end, and a file name such as `sessionStores.ts` in one go.
- **A dead connection** (Wi-Fi out of reach, a computer asleep) is noticed by the page within a minute, and it comes back by itself. Before, the scene stayed frozen while it said that it was connected.
- **Removing a guest who was made administrator** works from VS Code and the IDE too, as it did in the scene.
- **Joining with a link that has ended** says so, and turning "Internet link with every analysis" off and on shares again a server whose link failed.
- **A virtual screen that follows you** goes on doing so after a short cut of the connection.
- **Opening a shared scene without its invitation** shows a page that says how to enter, not a line of code. It also happened after the 12 hours of a guest's session.
- **Asking to enter from a phone**: if the page loads again while you look for the code, it still waits for the same one.
- **A shared screen** comes back too after a cut that nobody announces. Before, it stayed on its last picture.
- **Names in any alphabet** are read over the avatar: `Иван` or `王伟` were `????`.
- **Sharing from a browser tab while the editor has the scene open too**: closing the tab ends the share. Before, the screen stayed taken for everybody.
- **Sharing a tab that does not move** (a slide, a document) over the internet: the guests see it at once. Before, they waited until something changed in it.
- **Reading answers aloud** includes the points inside a numbered list.
- **The video call** comes back by itself when you return to Agent Flow after sharing a screen in another analysis.
- **Deleted screens**: a screen that is deleted while somebody shares on it no longer comes back empty for the others.
- **The last slide**: guests of the internet link always end on the slide that is being shown, also after two quick changes.
- **Your name and avatar** stay as you left them when you change one in a window and the other in another.
- **The same buildings for everybody**, also when somebody changes a field right before the analysis changes.
- **`/code-xr` with a new look** says that the internet link of the scene ends, before (`config`) and after.
- **Saving a file** no longer takes you, and whoever is with you, out of the analysis you are in after going into a building.
- **Turning off "Talk to your AI chat"** no longer silences the people who share the scene with you.
- **The Director setting of Agent Flow** starts and stops your camera only, not that of your guests.
- **Your name with the scene open in two windows** is the one you typed, not "Ana 2".
- **A guest without the chat** no longer receives, when somebody clicks a building of Agent Flow, a file name that the scene hides from them.
- **One microphone with the scene open in two windows**: opening it in one closes the other, both say whether you are heard, and muting in any of them mutes you. Before, one could go on sending after you muted the other.
- **Who you silence** stays silenced in your other window too.
- **The top right corner of a shared screen** can be grabbed anywhere: the button that ends the share no longer covers half of it.
- **The name you choose in a scene of `/code-xr`** stays when you change another setting or open another chat. Before, your guests saw you turn back into "User1".
- **The voices of the room, with the scene open in two windows**, sound in the one where your microphone is open, so they are not sent back as an echo.
- **A long wait in the replay of Agent Flow, with several people**: everybody waits the same. Before, changing the speed or entering made other pages run ahead and jump back again and again.
- **A setting changed in one chat of `/code-xr`**, such as `share off`, counts for your other open chats too.
- **A guest who mutes the AI** keeps it muted when the host changes what is read aloud.
- **A replay asked with `/code-xr replay`, with several people**, keeps its short waits whoever pauses and plays it.
- **Project evolution on a slow connection**: the plate names the commit you see, also when its data takes long to arrive.
- **The AI's voice with two windows open**: with the scene open in two of your windows, each answer is read once, and Escape or talking in any of them stops it.
- **Sharing a DOM visualization**: the question before opening it to the internet says that guests receive the page's HTML, with its scripts and comments.
- **Sharing a local server**: the question before opening a server of your own page or data to the internet says that guests can get any file of its folder, except hidden ones.
- **Mute with two windows open**: muting the AI's voice in one window of the scene mutes it in the others of the same browser.
- **What an internet guest receives**: no longer the signatures of the functions, which carry default values, nor the storage folder of Code-XR in the evolution of a single file, nor the folders of the host's computer in an error, in a project opened through a link or in the LivePanel's live messages.
- **Mute of a guest with two tabs**: muting in one tab mutes the other.
- **Sound after a phone call**: on an iPhone or iPad, the voices of the room, the AI, the microphone and a shared screen sound again after a call, Siri or another app took the sound. Before, the page stayed silent until it was loaded again.
- **Names with `$`** in files and projects are written as they are in the scene (#1241).
- **Refresh of the BabiaXR examples** works, and a stored visualization whose server fails no longer says that it was launched (#1241).
- **Installed Python packages**: a warning from pip is no longer listed as a package (#1241).
- **A server with its own certificate that cannot be used** is no longer shown as one, so the advice about the browser's warning appears (#1240).
- **LivePanel of a folder**: the file rows no longer look like links, since nothing opened (#1242).
- **DOM scene**: saving the file no longer leaves a copy of the previous page behind (#1242).
- **Preview that failed to load**: "Open in Browser" works (#1242).
- **AI agents** (#1243):
  - Windows: Claude Code starts also from a folder with spaces in its path.
  - Letters such as "ñ" are no longer broken now and then in a chat.
  - The review guidelines count the changed files with accents in their names.
  - Sessions are found also when `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is set but empty.
- **Large projects** (measured on 4 cores): Django takes 10 s instead of 24, the TypeScript repository 28 s instead of 51, and the dependency graph of Kubernetes 14 s instead of 41. A folder with more than 5,000 source files says how many it has and that only those are shown, and no longer skips files of a folder with more than 1,000. One long file (tables of data, minified code, blank lines) no longer takes minutes.
- **Metrics and heat of unusual files**
  - Files saved as Latin-1, UTF-16 or with a byte order mark keep their classes, comments and imports.
  - Files with accents or quotes in their name, long Windows paths and projects with submodules have their heat.
  - A file with an impossible date, a named pipe, or a file deleted at that moment no longer stops or hangs the analysis.
  - Swift optionals (`Int?`, `try?`) no longer count as conditions, and an R file keeps its functions while a `switch` is being written.
- **Dependency graph**
  - Grouped Go imports, re-exports, PHP namespaces, `require_relative` and imports that start at a source folder reach the files of the project.
  - Words of comments and keywords are no longer drawn as packages, methods belong to their class, and no function appears twice.
  - A chain of more than 1,000 imports, or a file name that is not UTF-8, no longer leaves the graph empty.
- **Historical comparison and project evolution**
  - The last commit compared with a clean working copy says that nothing changed, also with Windows line endings.
  - Commits are dated by when they were committed, and those of a detached HEAD are offered.
  - Repositories with SHA-256 ids have a history, and so do folders whose name ends in a space.
  - A symbolic link counts as the file it points at, and files with a line break in their name are read.
  - After `git fetch --refetch` the revisions of a partial clone are offered again. Its message is clear with Git in any language.
  - Reading the history never makes your own commit fail with "index.lock exists".
- **Export of an analysis**
  - An export made on Windows no longer contains your user name, and none carries forecasts, futures or drill-down data.
  - Two exports of one analysis can run at once, and Cancel works while the workers start.
  - A full disk is reported as such. On Windows the export waits for the antivirus instead of failing at the end.
- **Drill-down, dependency graph and metrics follow a file saved while it was being analysed**; the graph of one file also follows changes in the files it imports.
- **Compare Branch Metrics** does not count a file over 1 MB as deleted, and many files in deep folders work on Windows.
- **DOM visualisation** opens pages that contain `$'` or `$&`, for example in a script.
- **Auto-analysis of a project follows your files** (audit of December 2026):
  - Saving one file changes that file only: style sheets, or the files over the limit of 5000, no longer come in with it, and links and folders such as `Company.lib/` no longer go away. In a very big project the first save took minutes and froze VS Code.
  - A saved file keeps its place in the scene and in the LivePanel. It moved to the end.
  - What you save while the first analysis runs, or while a refresh fails, is analysed.
  - A folder that is deleted and comes back, as after changing branch, is still followed. If it is the analysed one, the analysis waits for it.
  - Windows: changing branch with hundreds of changed files updates the analysis, and an open page no longer makes a refresh fail.
  - New files no longer stay at zero when an update fails.
  - Closing an analysis during an update shows no error and leaves nothing running.
  - The progress message no longer shows pieces of internal data.
- **Agent Flow, what each step did**:
  - The buildings keep their place in projects with more than 900 files (#1284).
  - Text inside quotes or a here-document is not read as a command: a commit message no longer demolishes a building (#1285).
  - A call that you reject, or that never ran, changes nothing in the city (#1286).
  - A turn begins with what you typed and ends with the answer or with Escape (#1287).
  - Overwriting a file counts the lines that changed, removing or moving a folder takes its files, and Windows paths find their building (#1288).
- **Agent Flow, long sessions**: an update costs less than half (#1289).
- **Agent Flow, live**:
  - LIVE goes when the agent ends, and a session that cannot be read says why (#1290).
  - The timeline stays on its step, plays the last steps of a session and keeps its pace when a new file appears (#1291).
  - The texts, the heat view, the tower and the UFOs show the same as when the session is opened again (#1292).
  - On a slow link the scene follows the agent instead of waiting until it stops, and a session closed while it opens stays closed (#1349).
  - An edit lights the floor of the function that changed (#1348).
- **Agent Flow, numbers**: waits, tests, lines, moves and sub-agents are counted right in the metrics export and in the turn card (#1346).
- **Agent Flow, privacy**: a guest reads no piece of a command in a permission, and a replay without paths has none after `>` or a flag either (#1347).
- **Agent Flow with several people**: a hidden tab or a page that records no longer moves the replay of the others (#1350).
- **Agent Flow, functions in your hands**: a live update no longer changes the function you hold or pinned, and an open building takes it between the floors you see (#1387).
- **Agent Flow, other agents**: commands with spaces or run in another folder show the right files, and a search with no results is not a failure (#1389).
- **Writing in the scene**: Enter on Cancel, or to accept a word in a Japanese or Chinese keyboard, no longer sends the text; a note on `package.json` marks only that file (#1388).
- **Agent Flow, the files at each step** ([#1409](https://github.com/Code-XR-Project/Code-XR/issues/1409)):
  - A new file appears when it is written, and a moved one arrives with all its lines.
  - `rm -rf src`, `mv src source` and `git restore` change the city too, and a new file next to a deleted one is not told as a move ([#1412](https://github.com/Code-XR-Project/Code-XR/issues/1412)).
  - Moving a file no longer counts its lines as removed in the session's total (#1412).
  - With many turns, the rings stay on their building and every turn can be clicked, with names that do not overlap.
- **Agent Flow, results and times** ([#1434](https://github.com/Code-XR-Project/Code-XR/issues/1434)):
  - Tests left in the background no longer count as passed before they end.
  - Commands after a test that fails (`npm test && git mv src core`) no longer change the city, and `mv a.ts ..` or `rm src/*.ts` do.
  - A turn cut short (usage limit, closed terminal) ends there, and not at the next prompt.
  - "Export metrics" is refused while a replay file is open: it exported the shared session.
  - Tests run through a pipe (`npm test | tail`) no longer always count as passed: the result is the one they print, or "unknown" ([#1438](https://github.com/Code-XR-Project/Code-XR/issues/1438)).
  - A lint or a build that fails in the same line as the tests no longer counts as failed tests ([#1442](https://github.com/Code-XR-Project/Code-XR/issues/1442)).
  - The metrics of a session closed in the middle of a turn count the time of that turn (#1438).
- **Changing analysis**: the scene goes straight to the one you pick, without showing the one before again, and the classic chart no longer comes back at a giant size after a reload or for a guest who joined during another analysis ([#1448](https://github.com/Code-XR-Project/Code-XR/issues/1448)).
- **Agent Flow, turn cards**: a card you opened stays while the agent goes on working, until the next step or its X (#1442).
- **Agent Flow, renamed folders**: a folder renamed before you open the session is no longer drawn inside itself ([#1439](https://github.com/Code-XR-Project/Code-XR/issues/1439)).
- **Agent Flow, small projects**: files in the root folder are no longer shown as outside the analysis ([#1419](https://github.com/Code-XR-Project/Code-XR/issues/1419)).
- **Agent Flow, speed**: a speed button pressed during a long pause shortens it, and no longer starts it again (#1419).
- **Coming back to Agent Flow** from another analysis keeps the step you were on (#1402).
- **Reduce motion** stops the UFO's hops also on a slow page (#1402).
- **Chat panel of the call**:
  - It scrolls to the end of a long answer and keeps following the chat. A trackpad moves it as far as the fingers do (#1293).
  - Names, tables, code with emoji or Chinese letters, indentation, Arabic and Hebrew are written right (#1294).
- **Open cards of the buildings** follow the new analysis, and an old load that fails no longer covers a good one (#1295).
- **Open in editor** from a scene works on Windows also when the project is on another drive.
- **Code-XR LivePanel: a finished comparison appears.** Every Compare ended in "Failed to load comparison: HTTP 404" until the page was reloaded; its table now also agrees with the counts above it.
- **Code-XR comparisons count the functions that changed.** Editing one function of a file marked every function of that file as modified, in the panel, the scene and the exports.
- **Code-XR LivePanel: a file without functions** shows its lines, size and language, not "Unknown File" and zeros, and emptied content leaves no old numbers in the charts.
- **Code-XR LivePanel: dependency cycles are counted right.** Two cycles joined by a one-way dependency counted as one.
- **Code-XR LivePanel: a file name with quotes** can no longer add attributes to the page.
- **Code-XR scene: a chart sized by a metric that is zero everywhere** (Cylinders over a folder of HTML) opens on a field that has values; it left the table empty until a reload.
- **Code-XR exports:** a LivePanel copy no longer says "Disconnected" or "HTTP 404", and a quote in a folder name no longer leaves the local path in the data.
- **Functions in modern code**, checked against real projects in the supported languages (some numbers change):
  - Code-XR finds the functions it missed, drops the ones it invented and ends each one on its own last line. The largest changes are in Erlang, Zig, Ruby, C#, Dart and TypeScript.
  - Quotes and braces inside a string, a regular expression or a here-document no longer move the functions after it.
  - Classes, records and other types are counted whatever their modifiers, such as `private static class`, `public struct` or `final case class`.
  - Perl documentation (`=pod`) and Lua comments after code count as comment lines.
  - A file that is being written keeps its functions: a quote, a comment or a brace without its other half no longer hides the rest of the file, and a very large or minified file no longer blocks Code-XR for minutes.
  - Complexity counts a branch whose pattern ends in a brace, a condition next to a type, and conditions in default values.
  - Nesting counts `for` and `if` lines written one under the other without braces, and Python conditions with `:=` or a backslash.
  - Cognitive complexity follows mixed `&&` and `||`, `else if` and conditional operators by its written rule in every language.
- **Code-XR shows the average complexity of a folder**, not the sum of the averages of its files, when you compare two versions or your AI agent asks for its evolution.
- **Code-XR no longer gives a maintainability of 0** to a file without functions in its dossier, its risk, its evolution and its lists of metrics, also in the Agent Kit.
- **Code-XR comparison table in the scene:** ratios and densities below 0.05 no longer read 0.
- **A file you empty while Code-XR follows the folder** keeps its language; `.mjs`, `.h`, `.lua` and others turned into Unknown.
- **The analyses of the XR scene, when you move on before they have loaded.** In Code-XR the title and the chart are now always of the same thing:
  - Leaving a comparison while it draws no longer takes the table and the controller from the analysis you went to.
  - Leaving the project evolution on its way to another commit, and coming back, no longer shows one commit's chart under another's title.
  - With two tabs or two people on one movie, the title on the table follows whoever moves it.
  - The chart keeps the last data asked for when an older answer arrives later.
  - An exported comparison is titled with the revisions it was asked for, and one that fails late no longer puts its error over the next one.
  - The classic chart comes back as the type the controller says, also when you leave it just after a save.
- **Bars or cylinders in the drill-down** are drawn in every folder, not only in the first one you open.
- **Generate in the project evolution** works before the list of revisions has arrived, and a movie that fails leaves the previous one on the table.
- **Visualize Data draws the chart of your JSON file**: every visualization opened on an empty floor, in 1.2.1 as well. The controller of the scene offers the fields of the file, Babia Boats works with any data, and the visualizations already stored open with their chart.
- **Every function of a file has its building** in the XR scene, also with its name repeated: overloads, methods of the same name and anonymous functions shared one.
- **The dependency graph of a single file** opens on that file, live and exported: the table was empty.
- A project whose code is only in subfolders is no longer said to have nothing to draw in its dependency graph.
- Bars and cylinders whose height is zero in the whole project say so, or start with another metric, instead of leaving bare axes.
- A historical comparison in the LivePanel lists metrics only, without a column for the file name.
- **Code-XR scene: a metric that goes to zero while you look at it** empties the table and says so, and the chart is back with the next value; bars, cylinders and bubbles left bare axes.
- An empty chart in a Code-XR scene says that there is nothing to show, not that a part of the scene is missing.
- **Visualize Data in Code-XR** draws pies of numbers written as texts and fields with quotes in their name.
- A long JSON file whose rows start with the same text no longer freezes VS Code when Code-XR draws it.
- A Code-XR comparison of a file no longer mixes two functions whose names differ only in capitals (`Get` and `get`).
- One very long line of generated code no longer stops the Code-XR dependency graph of the whole project.
- Two quick jumps between folders and files of a Code-XR scene no longer leave the table empty for everyone in it, also after a reload.
- The list of active analyses in the Code-XR sidebar stays open when an analysis starts or is closed.
- A git checkout, commit or rebase of yours no longer fails with "index.lock: File exists" when Code-XR measures the heat of a saved file at that moment.
- Code-XR counts the complexity of Kotlin after an arrow (`{ call -> when (call.method) { ... } }`): the method handler of a Flutter plugin had 2 instead of 16.
- A TypeScript method that returns a function or a list in parentheses (`subscribe(listener): () => void {`) appears among the functions, and `isOn ? .red : .blue` counts for the complexity of Swift and Dart.
- The heat of a function no longer makes git download old objects in a partial clone: Code-XR uses only what is on the computer.
- On Windows, comparisons, project evolution movies and exports of Code-XR no longer lose most files of a revision because their paths passed 260 characters.
- In a very big project a save no longer stops the VS Code window for a moment: Code-XR sends only the warnings that changed, and lists the folder with less work.
- On a Debian or Ubuntu without `python3-venv`, Code-XR says which package to install.
- **Code-XR dependency graph:** projects in Objective-C, Erlang, Godot and Fortran have their arrows (AFNetworking had none); a C# or Kotlin type split over several files is one target, the file with its name; and a text with `/*` in Java, Kotlin, Scala or C# no longer hides the rest of its file.
- **Code-XR measures Scala 3 without braces**: a function reaches to the end of its body and the ones after it are no longer missing. A one-line `if` in Kotlin, Scala or Dart no longer deepens the functions that follow.
- Code-XR no longer counts `select type` cases and module procedures of Fortran as classes.
- **DOM visualization in Code-XR:** a page of a few hundred elements no longer freezes the browser; its pictures arrive a few at a time.
- After a save, the DOM visualization of Code-XR draws the pictures of the new page at once, also when the page before had an image that never arrives.
- Code-XR no longer counts each `if` inside a map or a set of Dart, or a struct of Zig, as nested in the one before (generated Dart code had nesting 31 instead of 1).
- **Code-XR dependency graph:** a call to a module of Erlang reaches its `.erl` file and not the header of the same name, and commented lines of Ruby, PHP, Shell, R, Perl, PowerShell and Godot draw no arrow.
- A Fortran file with long runs of `&` or blanks no longer hangs a Code-XR analysis.
- On Windows, comparisons and movies of Code-XR keep working after the temporary folder is cleaned.
- **DOM visualization in Code-XR:** the header, the main part and the footer of a page stand one below another, as in the browser. Before, they were drawn on top of each other.
- A Code-XR analysis of a folder without code of its own says so, and that the Deep analysis includes the subfolders. Before, it opened an empty room without a word.
- A folder that you move or rename, and a new file, keep their Code-XR warnings and complexity lenses.
- A project evolution movie of Code-XR no longer asks you to open the Code Forecast, which is paused.
- In the DOM visualization of Code-XR, a fixed header stands at the top of its page and not metres above it, and saving the page while you collapse it keeps it collapsed.
- A Godot line that loads two scripts has both arrows in the dependency graph of Code-XR.
- Checking out thousands of new files no longer keeps VS Code busy with Code-XR metrics: 38,000 files took 12 s of processor, now 1 s.
- Bars, cylinders and pies of Code-XR say when they draw only the largest files.
- A comparison in Code-XR no longer shows a change of heat against a revision, which has none, and that of a single file says that it counts functions.
- Code-XR tells you when a folder could not be analyzed again after a save, as it does for a file.
- In Code-XR, bars and cylinders of a file or a comparison show only the biggest ones, as their list says. Picked right after the city, they kept all the others and squeezed the chart.
- Bars, cylinders and bubbles of a JavaScript or TypeScript file with a class draw all its functions in Code-XR. Before, they stopped at the `constructor`, or left the table empty.
- Picking bars, cylinders or a pie in a comparison of a project with thousands of files no longer stops the browser for half a minute in Code-XR.
- In a movie of Code-XR, the X axis of bars and cylinders has the name of the field you chose. Before, it kept the first one.
- In a project of one language, the cylinder map of Code-XR writes the language beside its cylinders, not far off the table.
- Folders and files opened from a Code-XR scene keep the note that says only the largest rows are drawn when you change a field.
- Changing the chart of a Code-XR scene and then a field right away no longer leaves "Chart changed to..." on the panel for good.
- Bars, cylinders, bubbles and pies of a folder or file opened from a Code-XR scene appear at once with the right rows. Before, each change showed every row for some seconds.
- A folder opened from a Code-XR scene shows a file as you just saved it. In projects of about a hundred files or more it kept the previous numbers until the next save.
- The LivePanel of Code-XR writes the lines of a folder as 4,365 in every language of the browser, not as 4.365 beside decimals such as 35.4%.
- With Agent Flow on show, Code-XR updates the lines and the complexity of each file as an agent writes it. Before, they stayed at 0 until the scene went back to the classic view.
- The last frame of a Project evolution movie, and an analysis that you export, have your latest saves also when the Code-XR scene shows the dependency graph, Project evolution or Agent Flow.
- A file saved while Code-XR makes your first comparison with the working copy is in the comparison.
- In VS Code, the warnings and the lines above each function of Code-XR follow the files that change or go away while the analysis measures them, and a file in which another program writes the first function.
- A browser tab left open from an earlier analysis shows the analysis that its address serves now, with its name and its saves. Before, after reloading the VS Code window, it could show another folder under the old name, or stop following the saves while it said that it was live.
- When you turn auto-analysis of Code-XR on again, the open analyses take what you saved while it was off. In the Code-XR IDE and `/code-xr`, a new delay reaches the open analyses too.
- An analysis that you export from Code-XR has the save you made just before, also in its dependency graph.
- A Code-XR page that opens while the analysis updates shows the new numbers, not the ones from just before.
- A comparison with the working copy made in Code-XR after one of two commits has your latest saves from the start.
- An export of Code-XR no longer waits without end for a dependency graph that never finishes: it stops with a message, and in VS Code you can cancel the wait.
- With two VS Code windows on Code-XR, auto-analysis switched on again in one of them also reaches the analyses that are open in the other.
- The dependency graph file of Code-XR is always whole for a program that reads it while you save.
- **Code-XR dependency graph:** the arrows of C# files whose `using` is inside the `namespace`, of Ruby constants that are another name of a class (`UI = FastlaneCore::UI`), and of Objective-C and Perl classes to their base are drawn. In Perl, a file no longer collects the arrows of all the modules whose name begins like its own.
- The Code-XR dependency graph of a project with Qt translations (`.ts` files that are XML) no longer spends its time on them: Mumble takes 2 s instead of 29.
- Two selections made at almost the same time in a Code-XR scene leave the last one for the AI agents, not a broken file.
- **The headers of a C++ project** (`.h`) are measured as C++: Code-XR left out their operators, so a header full of them showed 5 functions of 31.
- **Project Evolution** no longer waits for good, nor refuses to generate, while Code-XR makes its own movie in the background just after an analysis opens.
- **Analyze File** is in the menus of Rust, Dart, Shell, PowerShell and R files, which Code-XR already measured.
- **Exporting an analysis** that has to be measured first also stops waiting when Code-XR reaches its time limit.
- **C, C++ and Objective-C**: Code-XR now finds the functions with a macro or an attribute around their name and the C functions that return a struct or an enum, and no longer counts as functions the loops made with a macro (`list_for_each_entry`) nor the enums of Objective-C (`NS_ENUM`). The number of functions of a project in these languages can change: cJSON showed 40 of 117 in its main file.
- **Shell scripts**: Code-XR measures functions with a namespace in their name (`kube::log::status`), and a shift such as `$((1 << bits))` no longer hides the rest of the file.
- **Agent Flow** counts a file that a sub-agent writes from nothing as created, not as edited.
- **Agent Flow** counts the lines that a sub-agent really changed. Code-XR counted the text around each edit too, and a file written again as if all its lines were new. Deleting lines adds none.
- **Dependency graph**: a rebase, or a checkout there and back, right after a save no longer takes files out of the graph of Code-XR. They were missing, with their relations, until the analysis was opened again.
- **Auto-analysis**: a file saved right before a rebase, or a checkout there and back, gets its new numbers in Code-XR. It could keep the old ones, or zeros, until the next save.
- **Warnings and lenses** of Code-XR in the editor come back after a rebase or a checkout there and back. The files kept none until each one was saved.
- **Auto-analysis**: git stash and git stash pop, or two checkouts, right after a save no longer leave the numbers and the arrows of the other version of a file in Code-XR.
- **Analysis of one file**: the page of Code-XR keeps its numbers while the file is away for a moment. It could end empty.
- **Drill-down**: a folder that you opened is followed again after a checkout, a rename or a deletion replaces it. `codexr` ends no more when a file takes the place of such a folder.
- On Windows and macOS, a file whose name only changes its capitals has its Code-XR warnings once, not twice.
- In a big project, a branch switch that deletes hundreds of files no longer stops the VS Code window for two seconds while Code-XR takes their warnings away.
- **Warnings and lenses** of Code-XR: files that a checkout brings and takes away again within a second or two leave none behind.
- **Warnings and lenses** of Code-XR: saving a file in a folder that no analysis reads, such as `bin` or one that you excluded, adds none. They showed until the next analysis.
- **Historical comparison and classic view**: files that a checkout brought, and that went away while the dependency graph or another view of Code-XR was open, no longer stay in the scene and in the comparison with the working copy.
- **Dependency graph**: a file that was there only for the seconds in which Code-XR read the folder, as with a checkout there and back right after opening, no longer stays in the graph.
- **Auto-analysis**: a folder that is moved and moved back while Code-XR reads it gets its new numbers. It could keep the old ones, or its files were missing from the graph, until the next save.
- **Drill-down**: a folder that you opened shows what changed while auto-analysis of Code-XR was off, once it is on again.
- **Dependency graph**: Code-XR finds the base classes and interfaces of a TypeScript class in the file it imports them from, also when the file is not named after the class (Angular and NestJS). It showed them as external packages that do not exist.
- **Dependency graph**: the same for the base classes of Dart and C++ in files named with underscores.
- **Dependency graph**: Code-XR draws an arrow to every base class and interface of a type, also in C#, Kotlin, Swift, Scala and Dart. The ones after the first, and the ones of an `enum`, an `object`, an `extension` or a declaration of several lines, were missing.
- **Dependency graph**: a call goes to the file that declares the type or the function. Code-XR sent it to any file with the name of the method, such as `Font.swift` or `config/routes.rb`, which made false hubs and false cycles.
- **PHP**: a one-word `use` no longer shows a trait as an external package in Code-XR's dependency graph, nor joins a class of PHP to a file with its name.
- **Dependency graph**: calls between the files of C, Ruby, Kotlin, Swift and PHP projects reach the file that has the function or the class. In curl, Code-XR now draws 3,173 of its 3,180 links between `.c` files, instead of 39, so Fan-In and cycles count them.
- **Dependency graph**: a C file with a table of tens of thousands of numbers no longer leaves the project without a graph. Code-XR draws the 4,921 files of FFmpeg in under half a minute.
- **Dependency graph**: Code-XR keeps the links to a file that is away for a moment, as in a `git stash` or a rebase.
- **Dependency graph**: in a project of thousands of files, the scene of Code-XR no longer says that the analysis did not respond while the graph is still being made.
- **Dependency graph**: Code-XR links a C# file to the types of the namespaces that its project opens for all its files with `<Using Include>`, which it left out.
- **Dependency graph**: Code-XR links a partial class of C# to the file with its name, and not to the first of its files.
- **Dependency graph**: Code-XR no longer links a method of what a call returns, as in `list().size()`, to a function of the project with the same name.
- **Dependency graph**: a source file that Code-XR may not read no longer delays each save by two seconds.
- **Dependency graph**: in a Rails project, Code-XR no longer links every `Rails.env` to a file that only opens `module Rails` to put a class in it.
- **Dependency graph**: a JavaScript module that imports nothing no longer calls the files called like `document`, `Error` or `import`, which made cycles that are not there.
- **Dependency graph**: Code-XR no longer links `string.format` of Lua, nor a method of a value in Lua and Perl, to a file with that name.
- **Dependency graph**: a Swift type declared inside of another is no longer linked to a type of another file with the same name.
- **Dependency graph**: Code-XR no longer links a use of `Rectangle` or `Type` in C# to a file that only has a type with that name inside of a class. It made `SDL2.cs` the first of Fan-In in MonoGame.
- **Dependency graph**: the methods that a header of C++ defines in a class no longer take the calls to every method with the same name in Code-XR.
- **Dependency graph**: in a Rails project, Code-XR no longer links the uses of `I18n`, `BigDecimal` or a class of a gem to the file that adds a method to it, nor `Rails` to a class such as `Dotenv::Rails`.
- **Dependency graph**: Code-XR draws a Rails project of thousands of files in seconds again (Spree: 6 instead of 35).
- **Dependency graph**: a file of Lua is linked to the module that it requires, and not to another one with the name of the variable (`core` and `commands/core.lua` in Lite XL).
- **Dependency graph**: Code-XR no longer links `$.extend`, `.css()` and other names of jQuery and of the page to scripts called like them.
- **Dependency graph**: a variable called `editor` in Dart, `import java.{util}` in Scala and the `List` of SwiftUI are no longer linked to files of the project with that name in Code-XR.
- **Dependency graph**: two modules of Go with the same name in one folder no longer change their links from one analysis of Code-XR to the next.
- **Dependency graph**: a file that another program holds for a moment while you save no longer stays in Code-XR with 0 lines and no links.
- **Dependency graph**: Code-XR links a call or a base class to a file only if the source imports it or the file declares that name, and no longer because the file is called like it, or because a comment names it. In Lua, R, Perl, Go, Godot, Swift, PowerShell and the scripts of a page, that made centres and cycles that are not there.
- **Dependency graph**: in Ruby, Code-XR no longer takes a variable such as `page` or `path` for a class of the project that has not the method called.
- **Dependency graph**: Code-XR reads the imports of RequireJS (`define(['./cart'], ...)`).
- **Dependency graph**: a C# type after an `#else` in its file keeps its links in Code-XR.
- **XR scene**: Code-XR no longer leaves an error in the console of the browser when the logo goes before its entry ends.
- **LivePanel of a file**: Code-XR names each function in the dependency tables, which repeated the path of the file in every row.
- **JavaScript**: a pattern that begins with a blank or an equals sign no longer joins half of a minified file into one function of enormous complexity.
- **Go**: in a project with a file called `import.go`, `const.go` or the like, the words of the language no longer count as calls to it in Code-XR's dependency graph.
- **Settings**: the delay "Real Time" of Code-XR says that the analysis comes on save, not as you type.
- **Big projects**: after a save, a Code-XR chart of thousands of files settles in less than half the time.
- **Java**: Code-XR counts the methods with the name `record`.
- The README no longer promises what Code-XR does not do, such as zoom with the wheel or filters by file type.
- **Agent Kit**: `codexr export` no longer makes `codexr status`, `open` and `stop` forget the Code-XR scene that is open.
- The guide of a Code-XR scene says 28 languages, and no longer promises that a comparison includes unsaved edits.
- **React and other JSX files**: Code-XR no longer reads the text between the tags as code. An apostrophe, a word such as `if` or `for` in a sentence gave wrong complexity, and some functions ended at the end of the file.
- **C++**: a reference such as `auto&&` or `static_cast<T&&>` no longer adds to the complexity, the methods of an Unreal Engine class carry its name, and constructors with many initializers are found.
- **C**: Code-XR finds the functions of old code that declare their parameters after the parentheses, as zlib did.
- **Erlang, Scala, Kotlin and Shell**: a string between triple quotes, or `$'...'` in a shell script, no longer hides or stretches the functions after it.
- **Objective-C, Go, Rust, Zig, TypeScript, C#, R, PowerShell and Fortran**: Code-XR corrects a few forms of functions that were lost, had another name or ended in the wrong line. Kotlin classes named by a sentence are counted.
- **C and C++ headers**: Code-XR counts the classes and structs a file defines, not each place that names one, a template on two lines is one class, and `typedef struct {` and `class [[nodiscard]] A {` are counted too. The class count of most headers changes.
- **JavaScript and TypeScript**: a quote in a pattern inside a template string no longer hides the functions of the rest of the file from Code-XR, nor does a tag such as `<App {...props} />`.
- **Comment lines**: Code-XR counts the comments of fixed-form Fortran (`C` or `*` in the first column) and the `r"""` docstrings of Python. A glob such as `src/**/*.ts` in a string no longer begins a comment, nor does a `#` or `%` in a string of Ruby or Erlang, or a Scala name such as `*/*`. The `#` comments of PHP are counted.
- **C++ and Objective-C**: a parameter with `&&` no longer adds cognitive complexity in Code-XR, and a block `{ }` inside an Objective-C method is not listed as a method.
- **Drill-down**: a folder that you opened from the Code-XR scene has the same files and totals as its own analysis. Style sheets and `.jsx` files showed as extra buildings.
- **Warnings and lenses** of Code-XR: those of a folder stay in the editor when you analyse another folder, as in a workspace with several folders.
- **Drill-down**: the heat of a folder that you opened in Code-XR has the same scale for all its files, also after you save one.
- **Drill-down**: a big folder that you open from the Code-XR scene takes about as long as its own analysis: Django from 29 s to 8 s. A change of branch with many files is also faster.
- **Drill-down**: a folder with more than 5,000 source files opens with the same 5,000 as its own analysis, and the bar of Code-XR says it. It tried to draw them all.
- **Agent Flow**: in a chat that wrote more than 40 files, the floors of all of them follow the changes. Code-XR updated only the first 40.
- **Agent Flow**: the floors follow each file as soon as it changes on disk. In Code-XR the last file the agent wrote could stay without floors, or with the old ones, until the next save.
- **Visualize Data**: boats of large numbers (populations, money, bytes) stay on the table. Code-XR drew them up to four times too wide, and they filled the room.
- **Visualize Data**: a text such as "N/A" in a column of numbers no longer breaks the boats. Code-XR draws the other rows.
- **Visualize Data**: numbers written with thousands separators or a decimal comma ("3,332,035", "3.332.035", "604,3") are read as numbers. Code-XR dropped the largest rows or drew them a thousand times too small.
- **Visualize Data**: a text or a negative number in a field picked from the controller no longer breaks the boats until the page is reloaded. Code-XR draws those rows as the smallest building.
- **Visualize Data**: "43 002", "43'002" and "4,30,020" are read as numbers too. In Code-XR only the values under a thousand were drawn.
- **Sidebar**: the title of ACTIVE SERVERS counts the servers there are. In Code-XR it kept an old number after servers were opened or closed.
- **Visualize Data**: boats draw data that has a field called "children". Code-XR left the chart empty when that field was a number, as in many lists of families.
- **Command Palette**: the commands of the paused team tour are no longer offered. Code-XR offered Newcomer Tour, Team Ghosts and Replay the Team History, and nothing happened.
- **Scenes**: a scene without internet says why it is empty. The Code-XR page stayed blank when the browser could not reach the 3D libraries.
- **README**: it says how an HTML file is opened as DOM. It described a Code-XR behaviour that is not there.

#### Removed

- **Voice commands in the scene** (#619, #682): the spoken and typed scene commands ("show dependency graph", "fly to", "reset view", "play"...), their local interpreter and the AI interpretation of free sentences, with the `codeXR.voice.aiInterpretation` setting. The microphone now talks to your AI chat (#1159).
- The SSE endpoint `/events` and its server and browser code.

#### Security

- Collaboration sockets accept only the scene's own pages: a web page on another site, open in the host's browser, can no longer join the room as the host.
- Another site open in the same browser can no longer read a scene, its data or the chat in Agent Flow, nor start or cancel a comparison (#1256).
- A public name made to point at your computer (DNS rebinding) no longer counts as you: on the port of a scene without HTTPS, only localhost, an address or a name of your network opens it (#1256).
- Closing the local network closes every link given before (#1275). Opening it twice at once, or closing it while it opened, left an address open until the scene stopped.
- Start Local Server: visitors no longer get the hidden files (`.env`, `.git`) of the folder of your page (#1276).
- A guest can no longer ask for files of a folder next to the scene's whose name starts the same way (#1256).
- Only a direct connection on this machine counts as the host's own; a connection through any other local proxy does not.
- Guests can no longer change what the server owns (analysis mode, Agent Flow source, drill-down), take over someone else's share, or send oversized messages.
- Deleting the project evolution movie and cancelling a comparison or a movie are for the host only.

## [1.2.1] - 2026-11-27

### Code-XR 1.2.1: Sharper Metrics, Same Code-XR

A maintenance release with a few additions. Everything from 1.2.0 works the same way.

Code-XR no longer uses Lizard: metrics are now computed by Code-XR's own analysis engine. This makes Code-XR independent of an external library, makes it possible to add new programming languages, and fixes several errors that Lizard had.

Some new features have been added: three new metrics and five new programming languages.

**Highlights**

- Code-XR's own metrics engine replaces Lizard.
- Five new languages: Rust, Dart, Shell (Bash), PowerShell and R.
- Three new metrics: cognitive complexity, Halstead metrics and the maintainability index.
- Open a scene on a standalone headset, with a QR code.
- The BabiaXR examples render again.
- Many fixes in the XR room, the Git analyses, the local servers and the Python environment.
- A smaller download: 6.45 MB to 3.24 MB.

#### Added

- **Three new metrics for every function, in every language.** Shown in the LivePanel and in the XR chart control panel. Existing fields are unchanged, so older exports keep loading.
  - **Cognitive complexity** (`cognitiveComplexity`): how hard the control flow is to read (SonarSource's definition).
  - **Halstead metrics** (`halsteadVolume`, `halsteadDifficulty`, `halsteadEffort`, `halsteadBugs`): size and density from operators and operands.
  - **Maintainability index** (`maintainabilityIndex`, 0-100): higher is easier to maintain.
  - Directory analyses add per-file summaries (average and maximum cognitive complexity, average and minimum maintainability index, total Halstead volume and estimated bugs).
- **Five new languages: Rust, Dart, Shell (Bash), PowerShell and R** (`.rs`, `.dart`, `.sh`, `.bash`, `.ps1`, `.psm1`, `.r`), with every metric and the dependency graph.
- **Reveal in XR Scene.** From the editor, a tab or the explorer, marks the file in every running scene that holds it.
- **Open in editor from the dependency graph.** A file or symbol card opens that file in VS Code, at the symbol's line. Only on your own machine, never for guests.
- **Open a scene on a standalone headset.** ACTIVE SERVERS shows the address and a QR code for Quest and similar headsets.
- **AI AGENTS section (coming soon).** A sidebar row announcing AI agents that will chat about your code and its analyses. No command and no network call.

#### Changed

- **The extension is called Code-XR everywhere.** Command IDs and setting names are unchanged.
- **Metrics come from Code-XR's own engine; Lizard is no longer installed.**
  - Nesting depth is the real depth.
  - Complexity follows the standard rule in every language.
  - More functions are found, with correct names, line ranges and parameter counts.
- **Smaller package**: 6.45 MB to 3.24 MB (360 to 219 files). The extension icon is now 256 x 256.
- **Diagnostics go to the "Code-XR" output channel** (*View > Output*) instead of the developer console.
- **"Code-XR: Debug Python Environment Failure" is no longer in the Command Palette.**
- **Internal quality.** The codebase was audited end to end and cleaned up, and the automated test suite roughly doubled.

#### Fixed

- **BabiaXR examples**: they render again, use the same library versions as the analysis scenes (A-Frame 1.7.1, BabiaXR 1.3.4) and carry their own data.
- **Metric values**: cyclomatic complexity was wrong for some constructs in 13 languages.
- **Collaboration**: a scene in VS Code's side panel and the same scene in a browser or headset share one room.
- **XR scenes**
  - The analysis switcher no longer gets stuck, can retry, and says why an analysis could not open.
  - Panels no longer show the content behind them.
  - Scenes keep updating after the connection to VS Code drops.
  - Charts stay on the analysis table, and no longer flash oversized or grow into towers while rebuilt.
  - Panels and screens no longer overlap each other, the table or the walls.
  - Smaller failures no longer leave a chart, a mode or a folder in a bad state.
- **Local servers**
  - Reported on the port they really listen on; stopping one frees its port.
  - A busy port is skipped correctly, including a port a local dev server holds on `localhost`.
  - A Cloudflare link reaches the scene on Windows.
- **Launching analyses**
  - Closing an analysis while it runs stops it; a launch that takes over 10 minutes is stopped and reported.
  - Duplicate launches of the same file are merged.
  - Non-ASCII output (accented file names) is read correctly on Windows.
- **Long analyses** (project evolution, historical comparison, dependency graph) can be cancelled, time out, and no longer block a mode for the rest of the session.
- **Project evolution**
  - Follows the history of the checked-out branch, from its first commit.
  - More reliable with several participants, and its progress bar only moves forward.
  - Reads old revisions much faster.
- **Historical comparison**
  - Stays correct while you keep editing, and can be cancelled from the LivePanel.
  - Keeps both revisions on every chart switch.
- **Dependency graph**
  - Correct folder numbers, imports and calls; the same project gives the same graph on every run.
  - No more fake external packages.
  - Large projects stay usable: views over 600 nodes fold the rest into one "N more" node.
- **Git**
  - Works on Windows with accented user folders and on other drives.
  - Partial clones work, including with Git 2.43, and Git never downloads on its own.
  - Folders opened through a link or a short Windows path are accepted.
- **Python environment**
  - Checking it and running a dependency analysis never download anything.
  - The setup progress bar matches what it is doing.
  - The backend loads again on Python 3.8 and 3.9.
  - The installed extension only runs the analysis scripts it ships with.

#### Removed

- Hidden commands that nothing could run: eleven settings commands, two Files by Language commands, `cleanAnalysis`, `visualizeData.debugState`, two theme debugging commands and "Hello World".
- Four unused sample datasets under `examples/data/`.

## [1.2.0] - 2026-07-30

### CodeXR 1.2.0: "Threads, Timelines & Global Networks"

**Threads** are the new dependency graph: the lines that tie your codebase together. **Timelines** are the two Git analyses: compare two points in your project's history, or replay the whole thing as a film. **Global Networks** are the sessions you can now open to someone who is not on your network at all.

CodeXR 1.2.0 turns the extension into a shared XR workspace. Three new ways to look at a codebase join the classic analysis, the people you work with now have a name and a face inside the scene, and a session can be opened to someone on a different network without touching your router.

#### Added

##### Dependency graph: see the architecture, not just the files

The classic analysis answers *how complex is each file*. The dependency graph answers a different question: **what depends on what, and what happens if I touch this**. It is the third mode of the analysis table and it renders the project as a navigable 3D graph.

- **How it works.** Language adapters statically extract the relations present in your working directory (imports, includes, requires, inheritance, implementation and calls) across the 23 languages of the metric contract. Each relation declares its own quality: `exact` when the syntax states the dependency outright, `best-effort` when the syntax is there but name resolution may be partial, and `unsupported` when that adapter cannot provide it. Nothing is inferred from complexity metrics, nothing is fetched from GitHub or GitLab, and BabiaXR is left untouched: this is a CodeXR component with its own nodes, edges and layout worker.
- **Three layouts**, computed in a Web Worker so a large graph never freezes the scene: `force-3d` (a bounded spatial distribution), `hierarchical` (directed levels by incoming dependencies) and `metric-space` (X and Z derived from the metrics you choose, with real axes and readable tick steps).
- **It stays usable on big projects.** A rendered view is capped at 600 nodes and 2,000 edges; beyond that the graph opens in **group view**, aggregating by the first path segment (summing metrics, merging equivalent edges and dropping the self-edges aggregation would create), and you drill into a group to reach its files. Cycles are detected with strongly connected components and only between internal files, so an external package never invents a cycle in your project.
- **What you can do in it.** Point at a node to see its path, language and metrics, or at an edge to see its kind, confidence and how many times it occurs; click to pin that card and its highlight. Selecting a node dims everything unrelated so its dependency neighbourhood stands out. Detail cards always face you, in desktop, mobile and immersive XR alike. Hovering and pinning are deliberately local: they never overwrite what another participant is inspecting.

##### Graph metrics: what they are for

The graph publishes a metric set per node, and any of them can drive **size, height, colour or X/Z position**. That is the point: mapped to geometry, *"the thing that breaks the most if you touch it"* becomes something you see across the room instead of something you find by reading a table.

- `fanIn`: how many files depend on this one. High fan-in means expensive to change: everyone will feel it.
- `fanOut`: how many files this one depends on. High fan-out means fragile: it breaks when any of them moves.
- `degree` and `relationCount`: total coupling and how dense its relations are.
- `dependentCount`: the direct blast radius of a change.
- `cycleSize`: the size of the strongly connected component this file belongs to; anything above 1 is a dependency cycle worth untangling.
- `totalLines`: size, so you can cross it with the rest. A small file with huge fan-in is a very different problem from a large one nobody imports.

##### Historical comparison: what changed between two points in time

Two states of the same target, side by side on one dual table. **Objective:** answer *what did this refactor actually do to the code* without leaving XR and without disturbing your repository.

- **How it works.** Pick two sources: the live working copy, a local branch, a remote branch you already have, a tag, or one of the 50 most recent commits. CodeXR materializes temporary snapshots and analyses them: it never runs `checkout` or `fetch`, and never writes inside `.git`, so your active branch, your index and your files are exactly where you left them. It talks to the local `git` binary, not to a hosting provider's API, so GitHub, GitLab, Bitbucket, Gitea or a self-hosted server all work the same: the only requirement is a normal local clone.
- **What you get.** Both sides keep the chart type and the metric mapping of the original analysis, so the comparison is visually honest instead of two charts drawn by different rules. Alongside them, a comparison card reports added / removed / modified / unchanged counts and a per-metric table with signed deltas. Changing a mapping applies to both sides at once.

##### Project Evolution: the trend, not two snapshots

Where the comparison shows two photographs, Project Evolution plays **the film**: a single full-size chart whose data source walks the project's own history from older commits to recent ones.

- **How it works.** By default CodeXR builds the timeline automatically from local Git history, sampling it **evenly in time** rather than every Nth commit (so a busy week does not eat the whole movie), preferring a merge or a tag when one falls inside a slot, and always anchoring the ends: the first revision, and the current state of the branch as the final frame. You can also pick a **range** between two points, or select frames **manually** in your own order. Long histories are sampled to a bounded number of frames so playback stays usable in a headset.
- **What you can do.** Play and pause, step to the previous or next frame, change speed, and click anywhere on the timeline to jump. Each frame swaps the chart's data source and waits for the table to settle before advancing, so the result reads as a sequence of stable scenes instead of a flicker of numbers. An overlay above the table names the revision, date and frame you are looking at. The Field Mapping panel stays available while you watch, so you can change chart or metric mid-review, and `Clear movie` resets the mode for everyone in the shared room without touching the normal analysis' data.

##### Cross-network sessions: optional, and never required for VR

**Your headset does not need any of this.** A VR session over your own network is the complete experience: the analysis server already speaks HTTPS for WebXR, and a headset on the same Wi-Fi opens the scene directly. Cross-network exists for the other case, someone who is *not* on your network. It comes **enabled by default** (each server opens its tunnel as it starts) and can be turned off in Server Configuration.

- **How you connect someone.** The tunnel opens with the server (or press *Start remote access* if you had stopped it). `cloudflared` opens an **outbound** tunnel to Cloudflare (your router never has to accept a new inbound connection, and CodeXR does not publish your IP), and the invitation link lands on your clipboard. Your guest opens it, picks the name they will appear with, and CodeXR shows **you**, in VS Code, a temporary six-digit code with a *Copy code* button. You pass that code to them however you already talk; they type it and they are in.
- **The code is the gate.** It expires, it allows a limited number of attempts, and a wrong one **burns itself immediately** and warns you, with a one-click action to issue a replacement. Behind it: one-use browser tokens, an `HttpOnly` session cookie, per-address rate limits, and complete revocation of invitations, sessions and credentials the moment you stop sharing (the random URL simply ceases to exist). The invitation link never ages out: it works for as long as you keep sharing and dies the moment you stop. `cloudflared` itself is pinned to 2026.5.2, downloaded only with your consent (asked once and remembered) and verified by SHA-256 before it is ever executed.
- Another VS Code running CodeXR can join from `Join Remote Session` using its own configured profile, instead of pasting a link into a browser.

##### Screen sharing that survives the trip

Peer-to-peer video cannot cross two different NATs without a TURN server, so guests arriving through the tunnel are served **by your own CodeXR server**, over the connection they already have. The browser encodes once for the whole audience (VP8 + Opus through WebCodecs, images where WebCodecs is missing), quality follows the audience size automatically, and temporal layers let a single congested viewer degrade on their own. There is no viewer limit; the screen tells the host how many people are watching and roughly what it is costing their upload.

##### An in-room user guide

A guide screen lives inside the scene, so the answer to *what am I looking at* never requires taking the headset off. It has **six tabs** (Start, Normal, Deps, History, Evolution and Tips), each carrying the accent colour of the mode it explains, and four of them include a **glossary of the metrics involved** (24 terms in total, with definitions taken from the real analysis contracts rather than written separately, so they cannot drift from what the charts actually show). The same guide is also served as a `guide.html` page next to the scene, for reading it outside XR. It behaves like any other screen: drag it by its edges, resize from the corners, minimize it when you are done.

##### The rest

- **Collaboration 2.0: the people in the room.** Persistent identities (anonymous with a stable alias, or a custom Unicode name), authoritative host/guest roles with automatic promotion and host transfer, and a **bundled animated glTF avatar** (CC0, 0.44 MiB; nothing is downloaded, it works offline from the moment you install). Every participant gets their own colour over the model and a name tag above their head that always turns to face you. The host can inspect any connected participant from VS Code and remove them from the session; guests are told when the host closes it instead of being left staring at a dead scene.
- **Screen controls with roles.** Each screen offers *Share* when it is free, a green *Join · name* when someone is broadcasting on it and you are not watching, and *Stop/Leave* according to your role. One screen has one broadcaster (enforced by the server, with a clear message naming who holds it) while one person may broadcast different content on several screens.
- **Collision bumpers**, so screens stop at the room walls and at each other instead of passing through.
- **LivePanel gains two sections.** *Dependency Summary* (node, edge, external and cycle counts, top fan-in/fan-out rankings, external dependencies, cycle groupings, and confidence/capability breakdowns) and *Historical Comparison* (the same comparator engine, in 2D: pick two versions and get counts, a metric totals chart and a searchable table of per-item deltas). A comparison with a working-copy side stays live: every incremental re-analysis refreshes it. File comparisons are strictly file-scoped and compare function by function. Every list in both panels now shares one searchable, sortable table component, and the file panel was modernized to the directory panel's standard.
- **A reorganized VS Code sidebar.** `COLLABORATION` now lives inside `ACTIVE SERVERS`: the servers you host and the session you join in one place. Server rows are organized around the cross-network setting (local address, remote connection, connected users, actions), a click on any connected user opens their details, and every server dialog is a readable native dialog. New entries elsewhere: `Reset to Default` in VISUALIZATION SETTINGS, `About BabiaXR` in BABIA EXAMPLES, a 3D-model attribution card, and `Meet the Creator` in LEARN MORE & SUPPORT.
- **A new setting in SERVERS** to enable or disable cross-network connections, which governs whether the tunnel actions appear on your servers at all.
- **The CodeXR mark, in 3D, while the table is empty.** Between analyses, and while a heavy one is being prepared, the table used to sit blank. The logo now assembles itself over it, letters sliding into the visor, turns slowly, and takes itself apart when your analysis arrives. It is decoration and behaves like it: it never intercepts a click, and it holds perfectly still if your frame rate is under pressure or your system asks for reduced motion.
- **AR brings the pedestal to you.** Entering AR hides the virtual room and environment (that part already worked) and now also recenters you: the pedestal, its controller and the screens appear a step in front of you, on your own floor, instead of seven virtual metres away, possibly behind a real wall. Exiting restores your exact previous position. VR is untouched: the full room stays visible.
- **Preview AR and VR without a headset.** `CodeXRDebug.simulateAR()`, `simulateVR()` and `exitSimulated()` in any generated scene's browser console show what each immersive mode hides, keeps and where it places you. They are not a WebXR session (no headset pose, stereo or passthrough) and say so; see `docs/xr-testing/XR_DEBUG_COMMANDS.md`. For the full experience, emulated controllers with working thumbsticks and triggers included, there is a step-by-step tutorial for Meta's Immersive Web Emulator in `docs/xr-testing/WEBXR_EMULATOR_TUTORIAL.md`.
- **Walk, turn and fly with the thumbsticks.** The left stick moves you fluidly, toward where you are looking, and the right stick turns you smoothly, the standard VR scheme, driven entirely by A-Frame's own controls rather than custom code. Flying is automatic in VR and AR: look up and push forward to rise over the city, look down to come back; on desktop you stay on the ground with WASD as always.

#### Changed

- **The guest join pages wear the product site's design.** The pairing and invitation screens now use the same tokens as the website (slate surfaces, hairline edges, the muted steel-blue accent carrying dark text, one soft card shadow) instead of the older black-and-neon look with glass blur and gradient text. Nothing about how joining works changed.
- **The analysis controller switches between analyses.** The in-scene selector routes to each mode's own view and mapping context, so moving between the classic table, the dependency graph, a comparison and the movie keeps each one's state instead of resetting it. Leaving and returning to an analysis restores what you had.
- **The table (pedestal) serves every analysis type**: the single chart, the comparator's dual table, the graph and the movie's full-size chart, each with its own containment so charts stay inside the useful area.
- **The chart type can be changed live** from CodeXR Field Mapping, applying that chart's own default axes; a change that produces invalid geometry reverts itself with a message.
- **Every axis now offers every field BabiaXR really accepts.** Categorical dimensions were typed too strictly (the bars X axis grows from 4 candidate fields to all 27), while `size` and `area` are declared numeric-positive, since negatives break pie/donut angles. File analysis' preferred defaults no longer name fields that do not exist in its schema.
- **The way into the analysis selector says what it is.** The control panel used to open it from a small blue square holding the single letter `V`; at the panel's real size that glyph is about five millimetres tall and tells you nothing. It is now a proper button labelled **Analyses**, and it wears the colour of the analysis you are currently in (the same colour that tints the table), so the panel tells you where you are before you even open it.
- **Legends** render as multiple non-overlapping cards in a compact, richer style, and billboard to your face rather than to an idle controller.
- **Product identity**: visible references are `CodeXR` (the extension identifier stays the compatible `code-xr`), documentation points at the project's own domain, the README and LEARN MORE credit the author, and the guest pairing page wears the CodeXR identity. The whole sidebar, its dialogs and the remote-access messages are now in English.

#### Fixed

- **The cross-network address no longer dies after 30 minutes.** Invitation links carried a 30-minute TTL while the tunnel kept running and the sidebar kept showing the address, so a guest opening it half an hour in landed on a 404. An invitation now lives exactly as long as the share does: it works until you stop sharing, and revocation still kills it instantly. The real gate against a leaked link was never the timer but the six-digit code, which keeps its 5-minute window, its attempt limit and its burn-on-first-mistake behavior.
- **Cross-network stays honest about its own state.** Turning it off in Server Configuration now also removes the `cloudflared` copy CodeXR downloaded for it (a system-wide install on your PATH is never touched, since that one is not CodeXR's to remove). And declining the one-time download prompt no longer leaves the setting sitting on a silently broken "Enabled": it flips to Disabled, so the row tells the truth, and re-enabling it offers the download again instead of staying stuck.
- **The laser points where the controller points.** Touch controllers are held at an angle to the direction they aim, and A-Frame compensates for that when it sets up the ray, but the scene overrode it with a hand-written raycaster, so the beam left the controller some 40° high and you aimed at the ceiling instead of the table. The controllers are now declared the way A-Frame expects, both hands identically.
- **Either controller points and clicks.** The left one used to be inert. The pointer now follows whichever controller you last used (pull its trigger, press a button or push its stick and it takes over), so you can work with either hand without thinking about it. Only one pointer is ever live at a time, which is what keeps chart legends from tearing.
- **One active pointer at a time.** Chart legends respond to the mouse in a browser, to your gaze in VR without controllers, or to the laser once controllers connect. Scenes shipped with the mouse cursor still live inside VR and the second controller acting as an unfiltered third pointer, which corrupted the legends' show/hide cycle and left orphan legends behind. Gazing at a chart in VR now works at all: there was no gaze cursor before.
- **A fitted chart stops resizing.** The containment system had no terminal state, so charts kept micro-resizing while you simply walked around them; a converged chart now settles and stays put until its content really changes.
- **Dragging a screen no longer "slices"** everything it passes in front of, and invisible screen chrome no longer swallows clicks meant for what is behind it.
- **Screen sharing is reliable.** Starting a share no longer leaves the other participants on "connecting…" and then *Live sharing stopped*, remote guests no longer get a black rectangle, and clicking the content someone else is sharing no longer detaches you from it; it just tells you who is sharing.
- **Servers really stop and leave the list**, even when a shutdown fails (you are told, and the close is forced), and server information dialogs are legible instead of printing raw escape characters.
- **Every chart type now presents properly on the table**, not just Boats. Pie and Donut stand upright (they rendered lying flat like a plate) and keep their circular shape while fitting the table. Cylsmap loads instead of being rejected with "invalid axes" whenever a file had zero functions mapped to the radius. Bubbles is contained instead of towering out of the room at raw metric scale after a chart switch. Bars and Cyls no longer flood the room floor with giant axis labels.
- **Charts stay readable on large projects.** Bar, cylinder, bubble, pie and donut charts show the top files by the mapped metric (BabiaXR draws one element per row and cannot aggregate, so hundreds of rows became an unreadable wall shrunk to nothing), and files sharing a name no longer overwrite each other's bar or pie slice.
- **Switching back to Babia Boats renders immediately.** The chart-switch ghost cleaner mistook a freshly built boats for leftover geometry and deleted it, leaving the table empty until the next mapping change rebuilt it.
- **Bubbles are spheres again, with sizes you can actually compare, and they rest on the table instead of being sliced by it.** A chart switch used to inherit the previous chart's stretched scale (bubbles rendered as vertical lozenges), the default radius metric was so skewed that every typical file was an invisible speck (the default mappings now prefer average complexity for radius and language for the depth axis, which also declutters the map charts), and round-bottomed geometry now clears the tabletop surface.
- **Scenes generated by older builds heal themselves.** Opening an analysis whose pie or donut was generated lying flat now stands it up and applies the current chart presentation at load, without re-running the analysis.
- **The evolution movie no longer falls apart as it plays.** Each frame is a different revision, with different files and folders, and the chart was being morphed from the previous one instead of redrawn, losing buildings it never got back, so a few frames in the city was unrecognizable. Every frame now redraws cleanly: playing forward and stepping back to an earlier revision shows exactly the same thing it showed the first time.
- **A chart that should stand straight no longer inherits a previous chart's tilt.** After using Pie or Donut, which stand at 90° by design, the next chart could come out lying on its side and spilling off the table, most visibly when opening the evolution movie. Orientation now always comes from the chart actually on screen: the movie no longer borrows the scene chart's rotation (nor, through a name mismatch, its Donut component), the comparison clones do the same, and re-applying a mapping converts the chart properly instead of stacking the new one on top of the old.
- **You enter VR and AR at the same height you had in the browser.** Entering an immersive mode used to leave you either floating metres above the room or with your eyes at floor level, under the pedestal, depending on the device. Now the rig carries the eye height for flat screens, and the moment a real WebXR session starts (headset or emulator) it steps aside and lets the device's own floor-tracked pose supply your height instead of stacking on top of it. The result is the same standing view everywhere: browser tab, desktop simulate commands, WebXR emulator, and headset. And since flying is enabled in immersive modes, you can adjust freely from there.
- **The sticks work in the WebXR emulator too.** Meta's Immersive Web Emulator reports its controllers' gamepads as *not connected* even while they stream input (its runtime only syncs that flag inside a setter nothing invokes on session start), and aframe-extras gates all stick locomotion on exactly that flag, so triggers and lasers worked while both sticks were silently dead. CodeXR now also trusts the session's own input-source list, which the WebXR Gamepads Module declares connected by definition; real headsets are unaffected and the emulator behaves like one.
- **The laser survives changing hands.** Handing the pointer to the other controller used to recreate its cursor, and creating a cursor makes A-Frame reset the ray to the bare controller axis, silently undoing the ~40°-down compensation that maps a Touch controller's grip onto where it actually points. From then on that hand aimed high again. The inactive hand now keeps its (inert) cursor, so the pointing direction installed from the controller model is never wiped.
- **Leaving VR puts you back at your desktop spot.** Flying in VR could leave you mid-air or outside the room, and exiting only restored your height, stranding you on the environment floor with no way back (desktop mode cannot fly or cross walls). Exiting any immersive session now restores the exact position and heading you had before entering, the same way AR always did.
- **Grab a screen in VR or AR and push or pull it with the stick.** With a mouse you drag a virtual screen and scroll to bring it closer or push it away; the controller equivalent existed but never worked. It applied a step only when the stick's value *changed* (holding it deflected did nothing), its direction was inverted, and the stick simultaneously kept walking or turning you. Now the grabbing hand's thumbstick moves the grabbed screen smoothly for as long as you hold it: forward pushes away, back pulls closer (capped before it reaches your face), left and right slide it sideways, and diagonals combine both. That stick stops driving locomotion for the duration of the grab (the other hand keeps walking and turning), and no amount of activity on the other controller can snatch the laser mid-grab.
- **The second laser that would not turn off.** Switching hands while the old laser was pointing at something could leave its beam permanently frozen in the scene: A-Frame's raycaster schedules its line redraw with a timer and redraws without re-checking whether the line should still be visible, so the redraw queued just before the handover resurrected the beam after CodeXR had hidden it. Demoted lasers are now swept clean one beat later.
- **No more white ring floating in front of your eyes.** The gaze cursor's reticle showed up in every simulated immersive entry and flashed at headset entry. The reticle geometry is gone everywhere (gaze interaction still works through its raycaster on the devices that genuinely need it: mobile AR, sleeping controllers), and simulated entries now sensibly keep the **mouse** as the pointer: you are still at a desk.
- **AR really removes the room.** Hiding the walls and floor was only visual: their invisible colliders kept truncating the laser mid-air and stealing hover, and screens still bumped into walls nobody could see. In AR the room's pieces now also stop being ray targets and the screen bumpers ignore the room shell entirely, so screens move freely in your own space, while VR and desktop keep colliding with the room exactly as before.
- **AR is no longer dim.** The environment's lights are parented under the environment itself, which AR hides, so charts, pedestal and logo dropped to flat ambient lighting the moment you entered AR. A dedicated directional fill light now comes on for AR sessions only (and off on exit), restoring depth and volume without changing how desktop or VR look.

#### Internal

- `HttpServer` was split by responsibility (HTTP helpers and static assets, remote pairing and authorization, the collaboration session API, and the analysis feature host with its bridges), with the façade keeping its public surface; the XR/DOM template layer was refactored with no behaviour change.
- The automated gate grew to more than 400 tests (Node unit tests, the Python analysis suites, and Playwright harnesses for chart containment, analysis-mode cycling and project-evolution playback), plus a per-language end-to-end metrics matrix.
- A dedicated immersive-semantics harness (`test:xr-immersive-harness`) runs the AR/VR contract against real A-Frame in Chromium: what AR hides (environment + room) and keeps (pedestal, charts, panel, screens), the rig floor-alignment and AR recenter, and the mouse → gaze → laser pointer handover, plus a static contract pinning both scene templates. Its fake controllers now mirror what the Immersive Web Emulator's runtime actually exposes (`connected: false` gamepads, `[null, null, x, y]` axes, and the real `controllermodelready` ray payload), so the emulator-only failure modes fail in CI instead of only in a live headset session.
- The VR/AR experience was driven end to end inside a real Chromium with the Immersive Web Emulator, remotely over the `@iwer/extension-bridge` MCP daemon: session entry/exit for both modes, stick locomotion and flight, trigger clicks on live Babia charts, and screenshot-verified height and AR recentering. That is what surfaced the three fixes above.
- Public documentation was reorganized by purpose (`docs/features/`, `docs/xr-testing/`, `docs/project/`) and is now entirely in English (the WebXR emulator tutorial, the XR manual checklist and the roadmap were translated from Spanish).
- The packaged VSIX shrank from 39.2 MB to 6.1 MB: webpack source maps are no longer shipped (they remain in dev builds for F5 debugging) and the unused `no_color/` icon set stays out of the package.
- Marketplace listing metadata: the store card now links to the project site, the header renders on the site's own dark surface (`galleryBanner`), and the one-line description no longer carries an em dash, which the store card truncates awkwardly. Listing fields only, no runtime effect.
- The store title stays **Code-XR**, the name 1.1.0 was published under. Display names are unique across the entire Marketplace and `CodeXR` without the hyphen belongs to another extension, so the upload is rejected with it. The product rename to "CodeXR" therefore applies to in-product strings, not to the store title. The extension identifier is unchanged (`aMonteSl.code-xr`), so existing installs update normally.

#### Validation & feedback

- **Debugged in emulated XR before shipping**: Meta's [Immersive Web Emulator](https://github.com/meta-quest/immersive-web-emulator) made it possible to drive real WebXR sessions from a desktop browser and debug the immersive experience end to end: entry height and positioning, what AR hides and keeps (environment, room, invisible colliders), stick locomotion and flight, laser aim and hand switching, AR lighting, and grabbing screens with the controller all got fixed this way. `docs/xr-testing/WEBXR_EMULATOR_TUTORIAL.md` explains how to reproduce that setup, and `docs/xr-testing/XR_MANUAL_CHECKLIST.md` is the manual validation script.
- **XR hardware validation status**: like 1.1.0, this release was validated on desktop browsers and through the automated gate above, **not on physical VR headsets or real VR controllers**. The controller-facing paths are built on standard A-Frame/WebXR bindings and verified statically, but if anything misbehaves on real hardware, or anywhere else, **please report it** at [GitHub Issues](https://github.com/aMonteSl/CodeXR/issues) so it can be fixed; a device name and a short description are enough.
- If CodeXR is useful to you, a ⭐ on [GitHub](https://github.com/aMonteSl/CodeXR) or a review on the [Marketplace](https://marketplace.visualstudio.com/items?itemName=aMonteSl.code-xr) helps the project reach more people, and ideas or improvement proposals are genuinely welcome in Issues.

## [1.1.0] - 2026-03-21

### Plugin Optimization Update - Enhanced Performance, Stability, and Collaborative Immersion

This release promotes the latest CodeXR work to 1.1.0 because it combines reliability fixes with new XR functionality, richer analysis data, and a smarter configuration experience powered directly by the Python backend.

#### New Features & Improvements
- **Live XR Field Schema from Python**: Dimension Mapping for file and directory XR analysis now loads its available fields and value types from the Python analyzer, keeping the UI aligned with the real backend output.
- **Expanded XR Metrics**: XR file and directory analysis now expose additional metrics such as `spanLines`, `complexityBand`, `commentRatio`, `codeRatio`, `blankRatio`, `highComplexityFunctions`, `criticalComplexityFunctions`, `averageFunctionLines`, `maxFunctionLines`, `averageFunctionNestingDepth`, and `maxFunctionNestingDepth`.
- **Typed Dimension Validation for BabiaXR**: Dimension Mapping now validates field compatibility using the chart dimension constraints, preventing text fields from being assigned to numeric-only BabiaXR dimensions.
- **Improved XR Boats Hierarchy for File Analysis**: File-based XR boats visualizations now generate a synthetic `treePath` per function so BabiaXR renders visible neighborhoods while keeping one building per function and preserving the function-level analysis data.
- **Shared Workspace Inventory for Tree Sections**: Project Structure and Files by Language now share a single workspace snapshot and watcher, reducing duplicated work while keeping both views synchronized from the same inventory logic.
- **Active Analyses Quick Actions**: Active analyses now open their available actions on left-click, and each session can export its generated analysis folder for faster debugging and manual inspection.
- **The exported copy opens in the mode you left active.** A movie snapshot arriving at scene boot used to steal the table: the project-evolution runtime activated its mode unconditionally whenever its shared entity carried a result, so an exported copy (and, latently, a guest replaying a room snapshot) could land on the evolution movie even when the classic analysis was the last thing on screen. Mode-data entities are now passive by contract (they store their payload and render only if their mode is already active), and the export manifest carries the authoritative `analysis-view` entity with the mode active at export time, as an opaque string, so future modes inherit the behavior without touching this code.
- **Choose what you export, and take the whole git history with you.** Export Analysis Folder now opens a multi-select modal listing the four analyses. Ticking the git analyses pre-analyzes the entire git timeline (up to 240 revisions, deduplicated by commit and by content, four analyses in parallel, cancellable with an honest partial result) into per-revision payloads shared by both modes. In the exported copy the controllers then work for real: the historical picker lists every exported revision and Compare renders any pair instantly with locally computed change counters, and the evolution panel generates Auto, Range or Manual movies on the spot using the same time-spread sampler the live server uses. Exports made without git data keep the previous replay behavior.
- **Self-contained exports**: Export Analysis Folder now produces a copy that works on any static HTTP server, without CodeXR behind it. The export writes a manifest that stands in for the live collaboration session, rewrites the artifact URLs so sub-path serving works, refreshes the runtime copies, and drops a `README-EXPORT.md` with instructions. The classic analysis works fully; the dependency graph works too, and if it was never opened the export runs the analysis first (a progress notification appears); historical comparisons and the evolution movie replay everything computed before export, with clear read-only notices where recomputing would need the live session. The exported scene opens no WebSocket and no SSE channel, so its console stays clean.
- **Improved XR Path Normalization**: Public analysis payloads use BabiaXR-friendly paths more consistently across Windows, Linux, and macOS.
- **Generated Local HTTPS Certificates**: Default HTTPS mode now generates and reuses a self-signed certificate pair inside VS Code global storage on first startup, keeping repo PEM files out of the shipped VSIX and out of tracked runtime assets while preserving HTTPS support for WebXR.
- **Unified Multi-language Analysis Engine**: XR and LivePanel file and directory analysis now share the same Python payload contract, backed by a repo-tracked `manual_test` corpus and the new `npm run test:analysis` validation flow.
- **Unified Incremental Reanalysis Watchers**: File, directory, XR, LivePanel, and DOM HTML sessions now share the same debounce-driven watcher architecture, use mtime + size as a fast filter before validating with hashes, only re-run analysis when the content really changed, and react to the user's current debounce setting without requiring a fresh analysis session.
- **Virtual Screen Runtime for XR and DOM**: XR charts and DOM visualization scenes now include shared virtual screens that can project a native shared screen, tab, or window inside the immersive view. The panel supports creating, bringing, and deleting shared screens, move, resize, smooth depth adjustment while dragging, follow mode, an independent `look-at` mode for fixed screens that still face the user, minimize/expand, stop sharing, an auto-sized collapsible side legend, contextual hover chrome, and runtime bindings for mouse plus A-Frame/WebXR-style controller interaction.
- **Shared Screen Broadcasting with Video/Audio**: Shared screens now propagate the selected desktop, window, or browser-tab content to other connected devices in real time, including remote audio playback when the chosen source exposes audio tracks.
- **Universal XR Analysis Table Layout**: XR charts now render through a shared CodeXR containment engine that recenters each chart, keeps it inside a useful size band, and auto-rescales it across `X`, `Y`, and `Z` while stabilizing the visualization after rebuilds or remaps without requiring chart-specific layout rules.
- **In-Scene XR Mapping UI**: XR analysis scenes now include a contextual field-mapping panel near the chart, making it possible to remap chart dimensions directly inside the immersive experience without leaving XR.
- **Safe Mapping Recovery Inside XR**: XR chart remapping now applies selections tentatively, lets Babia rebuild the chart, automatically restores the last valid mapping if the resulting geometry becomes invalid, warns the user about the failed field choice, and temporarily disables the failing field/axis combination for the session so the immersive scene stays stable while the user tries another mapping.
- **Collaborative XR/DOM Room Sessions**: Connected users now share screen layout changes, Mapping UI updates, chart refreshes, and visible presence markers with server-assigned display names inside the same live collaboration room.

#### Bug Fixes
- **Faster Directory Analysis Startup and Deep XR Reliability**: Directory analysis no longer performs a full pre-scan and mass hash generation before Python starts. Large ignored folders such as `.git`, `node_modules`, `dist`, and cache directories are now pruned during the shared Python scan, `spawn ENAMETOOLONG` is avoided by not sending huge `--files` argument lists, and hash-based incremental reanalysis is still preserved after the initial run.
- **Fixed Deleted, Renamed, and Moved Files Handling During Directory Reanalysis**: Incremental directory reanalysis now matches internal system paths against the BabiaXR-normalized paths stored in `data.json`, removes only the affected entries when files disappear, and treats rename or move operations as remove + add so XR and LivePanel outputs stay in sync without leaving stale records behind.
- **Enhanced Empty File Handling in Directory Analysis**: New files created during directory analysis now appear in visualizations immediately, even if they are empty, with metrics initialized to 0 so the visualization reflects the actual file system state.
- **Fixed Windows Path Compatibility with BabiaXR**: Windows file paths are normalized before being passed to BabiaXR, converting backslashes to forward slashes and removing drive-letter prefixes so directory neighborhoods are organized consistently across Windows, macOS, and Linux.
- **Fixed Server-Analysis Closure Inconsistency**: Closing an analysis now closes its associated server more reliably through the bidirectional lookup strategy implemented in the server-analysis integration flow.
- **Hardened Python Environment Installation on Windows**:
  - Package operations inside the plugin venv now run through the virtual-environment interpreter using `python -m pip` instead of invoking `pip.exe` directly.
  - Added `ensurepip --upgrade` fallback when `pip` is missing inside the CodeXR virtual environment.
  - If `pip` upgrade fails but the venv pip still works, CodeXR now continues with a warning instead of aborting the whole setup.
  - Retry logic now removes invalid file blockers at the `venv` path before recreation, preventing `WinError 267` after forced-failure tests.
- **Fixed Startup/Reinitialize Behavior for Existing Environments**: If the CodeXR virtual environment already exists and is valid, startup and `Reinitialize Python Environment` now verify it and refresh metadata instead of reinstalling it.

#### Python Environment UI & Workflow
- Added a dedicated `PYTHON ENV` section in the CodeXR tree view with `Ready`, `Installing`, and `Error` states.
- Added `Show Python Environment Status`, `Verify Installation`, and `Reinitialize Python Environment` actions in the UI.
- Added progress, warning, and error notifications for virtual-environment setup using the VS Code extension API.
- Added guided retry behavior when setup fails, while restricting the rest of the plugin UI until recovery is completed.
- Added `CodeXR: Debug Python Environment Failure` to simulate a controlled setup failure and validate the recovery UI.

#### Validation
- **TypeScript Compilation**: clean compilation.
- **ESLint**: clean lint pass.
- **Node-Based Unit Tests**: coverage for command registration, directory reanalysis helpers, XR field schema integration, and python-environment utilities.
- **Python Backend Tests**: coverage for Windows path normalization, XR schema behavior, and XR empty-file fallback handling.
- **Manual Analysis Corpus Validation**: `npm run test:analysis` now creates a local venv, installs Lizard, analyzes the `manual_test/` fixtures, and verifies that XR and LivePanel share non-placeholder payloads.
- **HTML DOM XR Validation**: `npm run test:htmlanalysis` validates the DOM HTML visualization contract, runtime integration, and manual DOM fixtures.
- **VSIX Packaging Validation**: `npm run package:vsix` validates the release bundle and emits the installable package in `artifacts/`.
- **XR Hardware Validation Status**: this release has not yet been tested on physical VR headsets or real VR controller hardware; current XR confidence is based on desktop/browser validation plus static verification of controller-facing hooks such as `raycaster-intersected`, `thumbstickmoved`, A-Frame tracked-controller selectors, and `babiaxraycasterclass` targets.

---
## [1.0.0] - 2025-07-28

### Major Release - Version 1.0.0 

This milestone release marks the official 1.0.0 version of CodeXR with several improvements and bug fixes that enhance user experience and system reliability.

#### New Features & Improvements
- **Enhanced Dimension Filtering**: Improved chart dimension mapping to exclude string-based fields (filePath, relativePath) from numeric chart dimensions, ensuring cleaner data visualizations
- **Auto-Analysis Toggle Setting**: Added Auto-Analysis enabled/disabled configuration with persistence across sessions and watcher control system
- **Advanced Session Management**: Implemented duplicate session detection and prevention system with user notifications and clean analysis flow management
- **Smart HTML File Filtering**: Enhanced XR directory analysis to automatically filter out HTML files while maintaining full HTML support in LivePanel mode for optimal analysis workflows
- **Official Documentation Website**: Launch of the official CodeXR documentation website at https://amontesl.github.io/code-xr-docs/ with comprehensive guides, tutorials, and examples

#### Technical Architecture
- **Configuration Restructuring**: Moved auto-analysis settings to nested configuration structure for better organization and maintainability
- **Session Registry Enhancements**: Improved duplicate detection with detailed logging and null-safe session handling
- **Watcher System Optimization**: Enhanced file/directory watchers with intelligent debounce configuration and auto-analysis control
- **JSON Persistence**: Robust configuration persistence system with profile support and error recovery

#### User Experience
- **Duplicate Prevention**: Users receive clear notifications when attempting to analyze already active sessions without interrupting workflow
- **Intelligent Analysis Mode Selection**: Automatic routing of HTML files to appropriate analysis modes based on context
- **Enhanced Configuration Management**: User-friendly settings management with real-time persistence and immediate effect application
- **Comprehensive Documentation**: Complete learning resources now available through the integrated "Learn More" section

#### Documentation & Resources
- **Live Documentation Site**: Official website now active with detailed guides and tutorials
- **Enhanced Learn More Section**: Updated with direct access to comprehensive documentation and examples
- **Community Resources**: Full support documentation and troubleshooting guides now available online

This release represents a stable, production-ready version of CodeXR with all major features fully implemented and thoroughly tested.

## [0.0.9] - 2025-07-27

### Major Release - Complete Plugin Re-work

This version represents a complete re-work and modernization of the CodeXR extension with significant architectural improvements and new analysis capabilities.

#### New Features
- **Enhanced Directory Analysis**: Complete implementation of directory analysis in all forms (LivePanel and XR modes)
- **Deep Analysis Support**: Added deep analysis modes for both LivePanel and XR visualizations
- **Project Structure Navigation**: Interactive project structure view with click-to-analyze functionality
- **Expanded Visualization Dimensions**: Added new metrics and dimensions for richer data visualization
- **Advanced Data Processing**: Improved data processing pipelines with better error handling and performance

#### Major Changes
- **Rebranding**: Static Analysis is now called "LivePanel" analysis for better clarity
- **Unified Analysis Engine**: Complete re-architecture of the analysis engine for better performance and reliability
- **Enhanced XR Support**: Improved XR visualization capabilities with better metric accuracy
- **New Analysis Modes**: 
  - LivePanel (formerly Static Analysis)
  - LivePanel Deep
  - XR Analysis
  - XR Deep Analysis

#### Technical Improvements
- **Python Analysis Engine**: Redesigned Python-based analysis coordinators for better accuracy
- **Session Management**: Improved session registry and lifecycle management
- **Configuration System**: Enhanced configuration storage and user preference handling
- **Error Handling**: Better error reporting and recovery mechanisms

#### User Interface
- **Active Analyses View**: New tree view for managing active analysis sessions
- **Project Structure View**: Interactive file and directory browser with analysis integration
- **Context Menu Integration**: Enhanced right-click context menus in Explorer and Editor
- **Command Palette**: Updated command structure with clear naming conventions

#### Bug Fixes
- Fixed cyclomatic complexity calculations returning zero values
- Resolved coordinator path resolution issues in XR analysis
- Fixed directory analysis configuration not respecting user settings
- Corrected command conflicts in project structure navigation

#### Performance
- Optimized file analysis processing for large directories
- Improved memory usage in analysis sessions
- Better handling of analysis timeouts and failures
- Enhanced progress reporting for long-running operations

## [0.0.8] - 2025-07-03

### Major Analysis Engine Overhaul

This release significantly enhances the analysis capabilities with comprehensive language support, improved visualizations, and better user experience.

#### Added
- **Full Lizard-Compatible Language Support**: Enhanced analysis for all languages supported by Lizard
  - JavaScript, TypeScript, Python, C/C++, C#, Java, Ruby, Go, PHP, Swift, Kotlin, Rust
  - HTML, Vue.js, Scala, Lua, Erlang, Zig, Perl, Solidity, TTCN-3, Objective-C, Fortran, GDScript
  - Accurate metrics extraction for complexity, lines of code, and function parameters across all languages
- **New "Visualize DOM" Feature**: Comprehensive HTML file analysis
  - DOM tree structure visualization with interactive navigation
  - Automatic routing of HTML files to DOM analysis instead of Static/XR modes
  - Real-time DOM tree exploration with element details and hierarchy
- **XR Bubble Chart Visualization**: New 3D chart type for immersive data exploration
  - Multi-dimensional bubble representations of code metrics
  - Interactive 3D bubble charts with customizable sizing and color mapping
  - Enhanced spatial understanding of code complexity relationships
- **Active Analyses Management**: Real-time tracking of open visualizations
  - Dedicated "Active Analyses" section in tree view
  - Lists currently open Static, XR, and DOM visualizations
  - Prevents duplicate analysis launches for the same file
  - One-click access to reopen or close existing analyses
- **Enhanced Static Analysis Panel**: Comprehensive metrics visualization improvements
  - Added Cyclomatic Density per function for better complexity assessment
  - Completely reworked Complexity Distribution chart with improved layout and readability
  - Better visual organization of metrics with responsive design
- **Advanced Tree View Features**: Improved file organization and sorting
  - Sortable "Files by Language" section by name, lines of code, complexity, or function count
  - Enhanced file filtering and organization capabilities
  - Better visual indicators for file analysis status
- **Debounce Time Customization**: Configurable analysis timing
  - User-adjustable debounce delays for auto-analysis triggers
  - Visual indicators for pending analysis operations
  - Improved performance for large codebases with smart timing controls

#### Enhanced
- **Revamped Comment Line Counter**: Accurate multi-language comment detection
  - Precise handling of multi-line comments (/* */, =begin/=end, etc.)
  - Accurate inline comment detection for C-style (//), Ruby (#), Fortran (!), GDScript (#)
  - Language-specific string literal handling to avoid false positives
  - Enhanced docstring detection for Python with tokenizer-based analysis
- **Improved Class Detection**: Enhanced object-oriented code analysis
  - Better class counting across multiple programming languages
  - Accurate detection of nested classes and anonymous classes
  - Enhanced inheritance hierarchy analysis
- **HTML File Analysis Routing**: Intelligent file type handling
  - HTML and HTM files automatically route to DOM visualization
  - Added file extension detection to all analysis commands
  - Ensures consistent behavior regardless of user's preferred analysis mode
  - Case-insensitive extension matching for comprehensive file support
- **Active Analyses Tree View**: Real-time session management
  - Added comprehensive logging for session manager and tree provider events
  - Enhanced tree refresh mechanisms for immediate updates
  - Better error handling and debugging capabilities for analysis session tracking
  - Improved state synchronization between analysis engines

#### Changed
- **Internal Analysis Engine Refactor**: Unified architecture for better maintainability
  - Shared component reuse between XR and Static analysis modes
  - Centralized session management with consistent state tracking
  - Improved data flow between analysis engines and visualization layers
  - Enhanced modularity for easier feature additions and maintenance
- **File Watcher Optimization**: Improved performance and reliability
  - Enhanced file change detection with better debouncing
  - Reduced resource usage with smarter watcher lifecycle management
  - Improved error handling for file system events
  - Better cleanup of watchers when analyses are closed

#### Fixed
- **UI Synchronization Issues**: Resolved tree view and session management problems
  - Fixed tree refresh mechanisms for real-time updates
  - Corrected session registration and cleanup processes
  - Improved synchronization between multiple analysis instances
  - Enhanced error recovery for failed analysis sessions
- **Language-Specific Analysis Bugs**: Comprehensive fixes across supported languages
  - Corrected comment counting inconsistencies in various languages
  - Fixed class detection issues in complex object-oriented structures
  - Resolved analysis hanging during frequent auto-saves
  - Improved handling of edge cases in code parsing
- **Performance and Memory Optimization**: Enhanced resource management
  - Better cleanup of temporary files and analysis artifacts
  - Improved memory usage during large file analysis
  - Enhanced garbage collection for visualization resources
  - Optimized data structures for better performance

#### Build Process Migration to ESBuild
This version migrates the build process from Webpack to ESBuild for faster builds and improved development experience.

- **New Build Configuration**: esbuild.config.mjs with optimized settings
- **Updated Scripts**: Build and watch scripts now use ESBuild
- **Faster Builds**: Significantly reduced build times (from ~1000ms to ~20ms)
- **Better Sourcemaps**: Improved debugging experience with accurate sourcemaps
- **ES2020 Target**: Modern JavaScript output for better performance

## [0.0.7] - 2025-06-01

#### Added
- **Enhanced Live Reload System**: Complete rewrite of the live reload functionality for XR visualizations
  - Server-Sent Events (SSE) for real-time communication between VS Code and browser
  - Automatic cache-busting with timestamps to ensure fresh data loading
  - Multiple event types support for different update scenarios
  - Client-side automatic chart rebuilding without page refresh
- **Advanced Chart Configuration**: Flexible chart type and dimension mapping system
  - Support for multiple BabiaXR chart types (bars, cylinders, bubbles, donuts, etc.)
  - Custom dimension mapping for X, Y, Z axes and additional properties
  - Real-time chart type switching without server restart
  - Intelligent dimension recommendations based on data types
- **Comprehensive Environment Settings**: Full customization of XR environment appearance
  - Background color picker with real-time preview
  - Ground color customization for immersive experiences
  - Multiple chart color palettes (Blues, Business, Commerce, Flat, Foxy, etc.)
  - Environment preset selection (forest, city, space, etc.)
  - Settings accessible directly from tree view
- **Enhanced VR/AR Controller Support**: Universal controller compatibility and improved navigation
  - Support for all major VR headsets (Oculus, Valve Index, HTC Vive, etc.)
  - Left joystick movement controls for natural locomotion
  - Right joystick rotation controls for smooth turning
  - Hand tracking support for gesture-based interaction
  - Automatic controller detection and configuration
- **Advanced Analysis Configuration**: Granular control over analysis behavior
  - Visible debounce delay indicator in status bar
  - Reset to defaults button for quick configuration restoration
  - Per-analysis custom chart type selection
  - Dimension mapping persistence across sessions
- **Improved File Opening UX**: When analyzing files from the tree view, files now automatically open in the editor
  - Files open in the main column (not preview mode) for better workflow
  - Respects the configured analysis mode (Static/XR) from settings
  - Seamless integration between file selection and analysis

#### Changed
- **A-Frame Upgrade**: Updated to A-Frame 1.7.1 for enhanced performance and stability
- **Enhanced AR/VR Experience**: Significant improvements to immersive functionality
- **Live Reload Architecture**: Completely reimplemented for reliability
- **Analysis Workflow**: More flexible and user-friendly analysis process
- **Server Creation Logic**: Enhanced server startup process

#### Fixed
- **Critical Live Reload Issues**: Resolved major problems with XR visualization updates
- **Server Watch Errors**: Eliminated ENOENT errors when launching examples
- **Tree View Synchronization**: Improved tree view refresh and display
- **Analysis Command Integration**: Resolved issues with file opening and analysis
- **VR/AR Controller Issues**: Resolved compatibility problems with different headsets

## [0.0.6] - 2025-04-29

Fixed some issues of the previous version.

## [0.0.5] - 2025-04-29

#### Added
- Integrated babia-boats visualization component for enhanced 3D representation
- New parameter mapping system for more intuitive data representation:
  - Function parameters shown by area dimension
  - Lines of code represented by height dimension
  - Complexity visualized through color dimension
- Added improved file path resolution for analysis scripts to ensure compatibility across different environments

#### Changed
- Migrated from previous visualization component to babia-boats for better data insight
- Enhanced template variable system to support multiple dimensions simultaneously
- Refactored XR template to use the new parameter format
- Improved visualization mapping for complexity metrics with better color differentiation

#### Fixed
- Resolved template variable substitution issues in XR analysis
- Fixed path resolution for lizard analyzer to work reliably in all installation scenarios
- Improved error handling when analyzer scripts cannot be located
- Enhanced script discovery to support diverse installation environments

## [0.0.4] - 2025-04-27

#### Added
- Added support for multiple programming languages:
  - C++ support with full metrics analysis
  - C# integration for .NET projects
  - Vue.js analysis with HTML/JS component detection
  - Ruby support with class and method analysis
- Implemented configurable debounce system for auto-analysis:
  - User-selectable delay times (500ms to 5000ms)
  - Option to completely disable auto-analysis
  - Settings accessible directly from Code Analysis tree view
- Enhanced XR visualization experience:
  - Live updates without exiting AR/VR mode when code changes
- Added multiple analysis capability:
  - Analyze several files simultaneously
  - Consistent performance across different file types
- Added new color palettes for BabiaXR visualizations:
  - Blues, Business, Commerce, Flat
  - Foxy, Icecream, Pearl, Sunset, Ubuntu

#### Changed
- Renamed analysis commands for clarity:
  - "CodeXR Analyze File: Static" instead of "2D"
  - "CodeXR Analyze File: XR" instead of "3D"
- Improved code comment detection system:
  - New language-specific comment parsing
  - Accurate comment counting for all supported languages
  - Enhanced multi-line comment detection
- Modified Tree View structure:
  - Added settings section with debounce configuration
  - Better organization of language-specific files
- Enhanced debugging and logging system:
  - Detailed logs for Python script execution
  - Better error reporting for analysis failures

#### Fixed
- Fixed issue where comment lines were counted as 0 for newly supported languages
- Fixed issue with analysis hanging during frequent auto-saves
- Corrected class counting in complex object-oriented structures
- Fixed Tree View refresh issues when toggling settings
- Resolved Vue.js component detection in single-file components
- Fixed HTML comment detection in mixed-language files

## [0.0.3] - 2025-04-11

#### Added
- Improved visualization axis selection with step-by-step interface
- Added support for cylinder charts with optional radius dimension
- Smart dimension detection that recommends appropriate fields for each axis type
- Added support for Code Analysis (Static Mode) with metrics extraction (LOC, comments, functions, CCN)
- Added new Code Analysis (XR Mode) that generates an interactive AR/VR visualization of code metrics using BabiaXR
- Auto-reanalysis system: code analysis automatically updates when the analyzed file is modified
- Visualization Settings for customizing environment colors, palette, and environment preset
- File Watcher system per analyzed file for efficient updates
- SSE (Server-Sent Events) integration for real-time XR visualization updates
- Auto-generation of .venv Python environment for Lizard dependency
- Language detection for analysis (supports: JavaScript, TypeScript, Python, C)
- Icon integration in Tree View based on file language
- Visualization in XR of function names (X axis) and CCN (Y axis) with Babia Bars

#### Changed
- Enhanced JSON data processing to preserve original data structure while reordering attributes
- Implemented a more reliable temporary file handling system using the extension's global storage path
- Improved error handling when copying data files to visualization projects
- Reorganized internal structure of src/code_analysis and src/pythonEnv
- Refactored status bar logic for better maintainability
- Improved event management and disposal
- Changed analysis command naming:
  - CodeXR: Analyze File (Static)
  - CodeXR: Analyze File (XR)
- Improved user interaction flow in TreeView when selecting files to analyze
- Cleaned up visualization temporary folders automatically on extension deactivation
- Improved handling of JSON transformation for XR visualization compatibility

#### Fixed
- Fixed issue with temporary JSON files not being properly cleaned up
- Resolved errors when copying files between directories with different permission levels
- Fixed parsing of Python comments using a dedicated Python script
- Fixed detection of classes in any supported language
- Resolved issue where XR visualization data was not correctly injected into the HTML template

## Earlier Versions
- Initial development and prototype versions








