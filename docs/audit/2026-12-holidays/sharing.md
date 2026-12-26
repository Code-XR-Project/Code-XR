# Sharing, people and voice

Story #1250. Servers, tunnel, local network, invitations, rooms, people panel, shared screen and the voice between people.

**State: closed after 22 rounds.** The last one found nothing important. One issue stays open, #1472: the city is up to 20 cm wider for a guest who arrives late, and it needs a headset to decide. What the maintainer has to decide, what could not be checked and what a person has to try are at the end.

## Round 1: servers, invitations and the room

Every bug has a test that failed before the fix.

| Issue | What the person saw | Test |
|---|---|---|
| #1255 | Anybody who knew the public address could end the process of the scene with one request (`//`), without a code | `servers/sceneDoors` |
| #1256 | Any site open in the same browser could read the scene and the chat in Agent Flow, also through a public name pointed at this computer; a guest could read a folder next to the scene's whose name starts the same | `servers/sceneDoors` |
| #1257 | A tab that came back after its server restarted was alone in another room | `servers/sceneDoors` |
| #1258 | A good invitation was called "not valid" after opening it four times, with four people at one address, or after five minutes; a tunnel that is down was called a wrong code | `servers/invitationPage` |
| #1259 | The people panel did nothing, and said nothing, when the server refused | `servers/peoplePanel` |
| #1270 | Who watched a screen over the internet and then shared theirs got their own video back | `servers/screenBroadcastSignalingServer` |
| #1274 | Sharing twice opened two tunnels and only one could be stopped; stopping while `cloudflared` downloaded did not stop it | `servers/stopEndsShare` |
| #1275 | Opening the local network twice at once left an address open after closing it | `servers/networkListener` |
| #1276 | Start Local Server: a visitor could read `.env` and `.git/config` of the folder of the page | `servers/networkListener` |
| #1279 | `/code-xr share off` from another chat while the link was opening said "already off", and the link opened | `agent-kit/test/share` |

A reviewer who had not written the fixes read them all and found four defects in them and three smaller points. All but one are fixed in the same round. The one left: behind a proxy of the person's own that changes `Host`, a write (start a comparison, change a name) is refused. The room's sockets were already refused there, so such a proxy has to keep `Host`.

### Many people in one room (#1269)

`node test/manual/collaboration-e2e/room-load.cjs 5 20 40 60` from `apps/vscode-extension` (after `npm run compile-tests`), in a container with 4 processors, everybody moving:

| People | Processor of the server | 95 % of the positions arrive in |
|---|---|---|
| 20 | 16 % → 8.6 % | |
| 60 | 99 % → 28 % | 107-201 ms → 4 ms |

A message is written once for everybody who gets the same. Somebody whose connection is behind misses positions on the way and gets the last ones when they catch up.

## Round 2: voice, shared screen, downloads and reconnections

| Issue | What the person saw | Test |
|---|---|---|
| #1300 | After a phone call the voices, the AI and a shared screen stayed silent until the page was reloaded | `analysis/roomVoice`, `analysis/voiceRuntime`, `analysis/virtualScreenRuntime` |
| #1301 | Two scenes shared at once spoiled each other's download of `cloudflared`; a network that stopped answering left it waiting for ever | `servers/cloudflaredDownload` |
| #1302 | A full disk while a voice was downloaded gave no reason, or ended the process | `localVoice` |
| #1303 | Two quick changes could leave the settings of the servers unreadable, and they went back to the defaults | `servers/serverSettingsFile` |
| #1305 | A shared window that changed size was squeezed into its first size for who watched over the internet | `analysis/screenRelay` |
| #1306 | On a slow upload a shared screen fell further and further behind | `analysis/screenRelay` |
| #1307 | The page that shares kept a connection for every viewer who had left | `analysis/screenRelay` |
| #1308 | Opening the list of windows while somebody else began to share took the screen from them, choosing one or not | `analysis/screenRelay` |
| #1311 | A screen added from a second window of the same computer took the name of the first one, which could not be used any more | `analysis/multiScreenManager` |
| #1313 | Two scenes opened at once for the first time could leave a certificate that never worked (1 time in 20) | `servers/httpsCertificates` |
| #1315 | A window that is not 16:9 was seen stretched | `analysis/screenRelay` |
| #1327 | IDE: a share waiting behind an analysis opened after connections across networks were turned off | `apps/ide/test/sceneShare` |

The review of this round, by somebody who had not written it, found six defects in the fixes (three of them only half fixed); all are corrected above.

Suspected and not reproduced, so nothing was changed:

- A browser whose first request for its session fails shows the simple avatar until it is reloaded.
- `setMicrophone` has no limit of changes per second, and a position message may weigh up to 256 KB.

## Round 3: permissions, long sessions and reconnections, with fresh eyes

Somebody who had not taken part in rounds 1 and 2 looked for ways to break a shared scene with real servers and sockets.

| Issue | What the person saw | Test |
|---|---|---|
| #1338 | One malformed message from any visitor ended the process of the scene, or left a room nobody else could enter | `servers/peoplePanel` |
| #1339 | Two hosts, after giving the role to one person and then to another | `servers/peoplePanel` |
| #1340 | Who shared a screen and changed network lost the share, and was told that somebody else was sharing | `servers/peoplePanel` |
| #1341 | Removing somebody whose device was asleep did nothing for 30 seconds, and letting them back in needed two tries | `servers/peoplePanel` |
| #1342 | Stopping a server twice said that it did not stop cleanly | `servers/peoplePanel` |

The review of these fixes, by somebody else, found that four of them stopped short, and each got its test: a share whose page came back to the room last stayed closed for the others (#1340), a role given away could go back to a host who had been away (#1339), who was removed could join by a connection opened before (#1341, access), and a server that ran out of files could not be stopped afterwards (#1338).

Checked with nothing found: 34 addresses with 6 methods as this computer, a visitor and a guest; about 270 kinds of message before and after joining; 400 people who join, speak, share and leave (nothing stays behind); invitation codes (one use, five tries, five minutes).

Known and left: an admitted guest who wanted to could fill the memory with things of their own making. The administrator can expel them.

## Round 4: the page, the voice, and what "off" leaves open

| Issue | What the person saw | Test |
|---|---|---|
| #1360 | The local network opened again after it was turned off (VS Code with several servers, `/code-xr share off` while busy) | `servers/lanLinks`, `agent-kit/headsetAccess` |
| #1361 | Opening a second scene of the same computer put a headset out of the first | `servers/lanLinks` |
| #1362 | The microphone recorded while the panel said that it could not be opened; it and the shared screen stayed open after being removed | `analysis/roomVoice`, `analysis/screenRelay` |
| #1363 | Two devices in one real room could howl again after a reconnection | `collaboration/clientRoom` |
| #1364 | The page of a missing scene showed the folders of the computer to visitors | `servers/lanLinks` |
| #1373 | The end of a long answer without full stops was never read aloud | `analysis/voiceRuntime` |
| #1374 | A sound that repeats could silence somebody elsewhere for good | `analysis/roomVoice` |

## Round 5: dead connections and the lists of the host

| Issue | What the person saw | Test |
|---|---|---|
| #1375 | After a cut that nobody announces, a frozen scene that said it was connected | `collaboration/clientRoom`, `servers/peoplePanel` |
| #1376 | A guest who was made administrator could not be removed from VS Code or the IDE | `servers/peoplePanel`, `ide/codexrServers` |
| #1377 | An old link said `Unexpected token '<'`; after a tunnel fell, off and on did not share again | `servers/joinInvitation`, `servers/stopEndsShare` |
| #1378 | A screen that followed somebody stopped after a short cut | `analysis/screenRelay` |

A page that lost its network without a word: before, back 103 seconds after a cut of two minutes, and never when the path loses everything. Now it gives the connection up after 60 seconds of silence (the server speaks every 25) and tries again at once, then every 15 seconds at most. 600 people who come and go and 10 reconnections leave no avatar, ray or cursor in the page.

Seen and not reproduced: a page of this computer without focus sends no position, so after a reconnection its avatar may be missing for the others until somebody clicks the scene.

## Round 6: the doors, and what round 5 left

| Issue | What the person saw | Test |
|---|---|---|
| #1383 | Whoever opened the address of a scene without its invitation, or after their 12 hours, read raw JSON | `servers/invitationPage` |
| #1384 | A phone that loaded the page again while its owner looked for the code lost the request, and the code was refused | `servers/invitationPage` |
| #1385 | After a cut that nobody announces the room came back, and the shared screen stayed on its last picture | `analysis/virtualScreenRuntime`, `servers/peoplePanel` |
| #1386 | `Иван` or `王伟` read `????` over the avatar | `collaboration/avatarTick` |

Load with everybody moving, three voices, a screen being dragged and one device that stops reading: 10 people take 7 % of a processor and 0.9 MB/s, 20 take 9 % and 3.3 MB/s, 50 take 21 % and 19.2 MB/s. The device that stopped held 331 KB at most and was dropped after 49.5 s.

Left as it is: the IDE shows a visitor of the local network as one of this computer (`serverSnapshot.ts`), but it has no way to open a scene to that network yet.

## Round 7: people inside while things change

One correction: after #1384 a page that loaded again waited for a code that could have run out, without a way back. It has "Ask again" now.

Run against the real server and found sound:

- 25 rounds of three people changing the analysis at once while a fourth reconnects: all end in the same mode and state.
- The host reloads in the middle of a comparison; two administrators act at once; one person has two tabs.
- 300 rounds of joining, sharing and leaving: memory went from 23.2 to 23.8 MB, and no list of people, sockets or screens grew.
- Access, with 32 requests, 4 sockets and 33 kinds of message, as a visitor of the local network, a guest, somebody without a session and somebody expelled: nobody got what is not theirs.

## Round 8: the shared screen in ordinary use

| Issue | What the person saw | Test |
|---|---|---|
| #1398 | A host with the scene in the editor and in a tab closed the tab that shared: the screen stayed taken for everybody | `servers/peoplePanel` |
| #1399 | Guests of the internet link waited on `connecting` for a slide or a document that did not move | `analysis/screenRelay` |
| #1400 | The points inside a numbered list were not read aloud | `analysis/voiceRuntime` |
| #1401 | The video call stayed folded for everybody after a share that stopped in another analysis | `analysis/virtualScreenRuntime` |

#1400 and #1401 were found by the audit of Agent Flow. #1399 was checked with a host and two guests in real browsers: both live within 12 seconds with a slide that never moved, and its small text is sharp.

Found sound: the microphone between two real pages (permission denied and then allowed, unplugged, mute pressed quickly, somebody leaving while they talk), and four HTTPS servers started at once, five times.

## Round 9: whole meetings with two to four people

| Issue | What the person saw | Test |
|---|---|---|
| #1424 | A screen that was deleted while somebody shared on it came back empty for the others, on top of the main one | `analysis/virtualScreenRuntime` |
| #1425 | A guest of the internet link stayed on the previous slide when two changes came close together | `analysis/screenRelay` |
| #1427 | With two windows open, the name set in one and the avatar chosen in the other took each other back | `servers/collaborationProfile` |

The first two were seen in real browsers and checked there again after the fix: the deleted screen is gone on both pages, whoever deletes it, and 0 of 20 quick pairs of slides ended on the wrong one (9 of 45 before). #1427 was found by the audit of the analyses.

Found sound, by using it: names, microphone, sharing in turns, reloads in every phase, people who arrive late, screens added, moved, folded and followed, the change of analysis with a share running, cuts of 5, 30 and 90 seconds with four voices, and the people panel with the mouse. A host cannot take a screen from a guest who is sharing on it: that is how it was designed.

Not tried in this round: the historical comparison during a share, and resizing a screen by its corners.

## Round 10: Claude Code as the host, and two people on one analysis

| Issue | What the person saw | Test |
|---|---|---|
| #1430 | A field picked just before the analysis changed (or a comparison began) stayed on every page but the one that picked it: two people looked at different buildings | `analysis/xrChartMappingUiRuntime` |
| #1431 | `/code-xr config height functions` and then `/code-xr` put the guests of the internet link out, and neither answer said it | agent-kit `launcherCommands` |

Both were seen with real pages: a host, a guest of the local network and one through a stand-in for the tunnel.

Found sound, by using it: `/code-xr` typed again, `refresh`, `share` and `share internet` on and off, `kick`, `stop` and the window closed with guests inside; two windows of one project and two projects shared at once in one browser; the server killed and opened again; the AI's voice for three pages, with somebody who arrives in the middle of an answer; a comparison that two people start together during a share; 120 random presses of three people on the dependency graph; and the corners of the screens, moved by two people at once.

For the maintainer to decide: `/code-xr` could also ask before it makes a new scene in place of a shared one. Now it only says it. Known and small: when the host has two tabs and closes the one that is reading an answer aloud, the rest of that answer is lost to the host.

## Round 11: actions close together, long sessions and a phone

| Issue | What the person saw | Test |
|---|---|---|
| #1440 | After going into a file and then to another analysis, each save of that file took everybody back to the drilled city | `analysis/drillDownCore` |

Seen in real browsers in the graph, the evolution, a comparison, Agent Flow and the menu of analyses; with the fix the five stay, and the drilled city goes on updating while it is on the table.

Found sound, by using it: going into a building while somebody changes the analysis; files edited, added and deleted with cards open; somebody expelled while they drag a screen or lead the evolution; a new name during a share; the role of administrator during a reload; a late joiner of a playback that runs; the LivePanel and the DOM visualization as shared pages, with cuts of 50 and 70 seconds; a phone's size (375x812, touch) as a guest.

Ten minutes with 20 people who come and go (1,163 entries, half of them cut without a goodbye): nobody was refused, the server's memory (heap) went from 26.5 to 21.4 MB, each page's stayed under 38 MB, and only the two real people were left in the room.

For the maintainer to decide: a shared LivePanel has no people panel, and its guests are not in the list of participants; and a guest of the internet sees its Cancel button, though only the host may cancel a comparison.

## Round 12: settings and replays with people inside, and a host that fails

| Issue | What the person saw | Test |
|---|---|---|
| #1445 | Turning off "Talk to your AI chat" also closed the microphone of everybody in the scene, and whoever entered later had none and heard nobody | `runners/run-voice-harness` (real browser) |
| #1446 | The Director setting of the host moved the camera of the guests | `analysis/agentFlowRuntime` |

Found sound: a host asleep for 90 seconds or with the page closed for 30; the replay of Agent Flow with its leader reloaded, cut or expelled; the video call beside a shared screen; the real sharing commands of VS Code in every order; two projects shared at once; a server killed while another project takes its port.

A guest of the internet sent 35 kinds of messages and requests by hand (the room, the files and the live channel): nothing leaked and nothing was obeyed.

## Round 13: names, cards and a shared screen, with fresh eyes

| Issue | What the person saw | Test |
|---|---|---|
| #1451 | With the scene open in two windows, typing "Ana" showed everybody "Ana 2", and a new avatar changed the number of a person without a name | `servers/collaborationRoomServer` |
| #1452 | A click on a building told a guest without the chat the file name that the scene hides from them (a file known only from a command) | `analysis/agentFlowRuntime` |
| #1453 | The Director setting of the host, turned off, stopped the Director that a guest had turned on (the other half of #1446) | `analysis/agentFlowRuntime` |

Found sound: the chat panel beside a shared screen, moved and folded by three people; two people with one name, names in Arabic, with emojis or with HTML; a shared DOM visualization, which gives a guest the same by HTTP and live; a program that holds the port when a scene is launched.

## Round 14: one person in two windows, and what a guest receives

| Issue | What the person saw | Test |
|---|---|---|
| #1458 | With two windows open, muting in one did not mute the other, which went on sending; opened in both, the voice arrived chopped | `servers/voiceRelay`, `analysis/roomVoice` |
| #1459 | Somebody silenced in a window sounded again in the other | `servers/voiceRelay`, `analysis/roomVoice` |
| #1460 | The red X of a shared screen covered half of its top right corner: the resize failed, or a click ended the share | `analysis/virtualScreenRuntime` |
| #1461 | The IDE opened a scene to the internet without saying what the guests will see, as VS Code and `/code-xr` do | `apps/ide` `sceneShare` |

Found sound: sharing turned off and on three times, with the old links and pages dead each time; resizing with the chat panel open; a guest who closes the page with a corner in the hand; sharing from the second window; a held port at launch.

Left as it is: a guest without the chat receives the path of a file that the agent points at, highlights or puts a note on, also when the city shows that building as "File". The rule hides the names read off a command line, which may be pieces of the command; here the agent names a file as a file, as with its reading and editing tools.

## Round 15

Two or three windows of the host with one of them closed or reloaded, scenes opened again on another port, three analyses shared at once, and the IDE and `/code-xr` as hosts.

| Issue | What the person saw | Test |
|---|---|---|
| #1463 | With `/code-xr`, the name chosen in the scene went back to "User1" on the next change of any setting, or when another chat started | `apps/agent-kit` `profileName` |
| #1464 | With two windows, the voices could sound in the one without the microphone, where the echo guard of the other does not know them. Measured in the guard on its own, not heard | `servers/voiceRelay` |

Found sound: closing or reloading the window that leads the playback, shares a screen or has the microphone; expelling from the second window; words planted in prompts, commands, tokens, MCP calls and edits, which never reached a guest without the chat; three scenes at once, each with its visitors, chat, voice and expulsions; old links after a scene opens on another port. The sharing of the IDE and of `/code-xr` was read, not driven.

Left as it is: the IDE has no way to let the guests of the internet read the chat, as VS Code and `/code-xr` have. It is a new feature.

## Round 16

By whole stories instead of features: a class with people entering, reloading and leaving while the host changes of analysis, `/code-xr` from start to end with two chats, a guest on a phone screen, networks that freeze from 20 seconds to over two minutes, and the settings of the host changed with guests inside.

| Issue | What the person saw | Test |
|---|---|---|
| #1469 | In Agent Flow, with a long wait in the replay, a change of speed or a page that entered made other pages run ahead three steps and jump back, in a loop | `analysis/agentFlowRuntime` |
| #1470 | `/code-xr share off` in one chat was forgotten by another open chat, whose next scene opened to the local network | `apps/agent-kit` `settingsElsewhere` |
| #1471 | A guest who had muted the AI heard it again when the host changed what is read aloud | `analysis/scenePreferences` |

Open: #1472, the city is up to 20 cm wider at its edge for who enters after a chart change. The fitting of the table stops anywhere inside a band, so that it does not resize while people move. Pins and cards travel by file and are right; a pointing ray of VR could fall on the next building, which nobody has seen. Changing the fitting without a headset to look at it is a worse risk than the difference.

Left as it is: with a name in the settings of `/code-xr` and another chosen later in the scene, typing the same name of the settings again answers that it is already that one. Choosing it in the scene works.

Found sound: up to four guests through every change of analysis, all equal at the end; a guest who leads the playback, talks and shares a screen, and the host, frozen and back; codes, expulsion, stop and a failed internet link of `/code-xr`; entering, name, microphone and rotation on a phone screen.

## Round 17

The fixes of rounds 14 to 16 again, project evolution watched together, VS Code as host with its own commands, three launchers of `/code-xr` in two projects, and 18 to 20 people at once.

| Issue | What the person saw | Test |
|---|---|---|
| #1474 | In Agent Flow, a replay asked from the chat stood for minutes at a long wait when one person paused it and another one played it, and the page that had paused ran ahead and jumped back | `analysis/agentFlowRuntime` |
| #1475 | In project evolution, with a connection that takes over 8 seconds to bring a frame, the plate kept the previous commit; and a page that stopped driving kept its countdown | `analysis/xrRobustnessPass`, `analysis/projectEvolutionRuntime` |

Found sound: 26 rounds of two people pressing the transport at once; a leader whose tab is hidden; the driver of the movie that reloads; in VS Code, names, removing a guest, inviting again, sharing off and on, and the chat permission given and withdrawn with the guest reading; LivePanel with three pages; 20 people in within 0.1 s, all voices relayed, positions in 11 ms, and the server at 23 MB after ten rounds of them.

## Round 18

A review meeting through every analysis with a LAN and an internet guest, the video call with the AI heard by several people, recordings, DOM visualization and LivePanel shared, and people managed from the scene and from VS Code.

| Issue | What the person saw | Test |
|---|---|---|
| #1477 | With the scene open in two windows of the host, everybody heard each answer of the AI twice, and Escape or talking in one window did not stop the other | `analysis/voiceRuntime`, `servers/voiceRelay` |
| #1478 | Sharing a DOM visualization to the internet promised that guests do not see the code, and they receive the whole HTML of the page. The question says it now, in VS Code and in the IDE | `servers/serverActionHandlers`, `analysis/launchTransaction` |
| #1479 | Small: the panel of a guest said that there are no agent sessions with one on the table; an unnamed host with two windows changed number; a replay asked while recording moved the film | `analysis/agentFlowRuntime`, `servers/collaborationRoomResume` |

Found sound: cards, drill down, charts, fields, pins and filters with reloads in the middle; comparisons started by guests; the evolution movie with late frames; a guest that records while others move the film; two people with the same name at once; an administrator who expels somebody that is presenting while the host reloads; LivePanel and DOM shared, closed and shared again.

Left: for about a second after a new comparison arrives, the chart picker is still the one of the classic city, and a press changes that city. Taking it away touches how the new charts receive their fields, which costs more than it gives.

## Round 19

Every sentence that the product says about sharing, against what happens; one person with several windows; and the fixes of round 18 again.

| Issue | What the person saw | Test |
|---|---|---|
| #1485 | Sharing a server that is not an analysis (Start Local Server, a chart of the person's own data) promised that guests do not see the code, and they could get every file of its folder but the hidden ones. The question says it now, and so does the one for sharing everything | `servers/serverActionHandlers` |
| #1486 | Small: closing the window that asked the AI left the answer unread for everybody, since #1477; and Mute sound in one window did not reach the other one that was reading | `analysis/voiceRuntime` |

The README said that a removed guest comes back with a new invitation and a new code. They stay out until the host lets them in again, as the dialog says, and the README now says the same.

Found sound: a guest from the internet gets no code of an analysed folder in the classic city, dependencies, evolution, comparison and Agent Flow (looked for with markers in comments, strings and default values); the names that the join page promises; five wrong codes in a row; the answers of `/code-xr share` against the state of the server.

## Round 20

LivePanel and DOM visualization shared, with every control pressed by guests and the file broken, emptied, deleted and restored; guests with two tabs; movies led and recorded from several windows; and the internet link with every analysis. What reached the guest was searched for planted secrets.

| Issue | What the person saw | Test |
|---|---|---|
| #1488 | A guest from the internet got the signature of every function of a file, with its default values, though the question before sharing says that they do not see the code | `servers/remoteGuestView` |
| #1489 | The evolution of a single file told the guest the folder of Code-XR's storage on the host's computer, which is in the home of the user | `analysis/gitHistoryServices` |
| #1490 | Small: a guest with two tabs who muted one was still heard from the other | `servers/voiceRelay` |

Left: a window that reloads while the AI thinks does not read the answer aloud. Its text is in the chat panel.

Found sound: the pages stayed equal in LivePanel and DOM whatever happened to the file; another page takes the movie over in 12 to 16 seconds when its driver goes; both tabs of an expelled guest leave; four analyses opened, closed and turned off while their links start leave no tunnel behind; no e-mails of authors reach a guest.

## Round 21

Every byte an internet guest receives in each analysis, in 18 file types and in errors, against the question before sharing; the fixes of rounds 17 to 20; and one meeting of three people through every analysis.

| Issue | What the person saw | Test |
|---|---|---|
| #1492 | A guest could read where the project or the storage of Code-XR is on the host's computer, with the name of the user: in git's advice to trust a repository of another user, in the real folder of a project opened through a link, in the errors of git and of the file system, and in the whole live channel of the LivePanel, which did not go through the guests' view | `servers/remoteGuestView`, `servers/liveChannelHub` |

Joining it, the new hiding of paths cost 37 µs for each message of a room and each guest, instead of 2.3, and a room of 60 people sends tens of thousands a second. The patterns are now made once and a message without a separator is let by: 2.8 µs. `localPaths.ts` moved to `core/common`, as exports, `/code-xr` and guests use it.

A row of an analysis with a field that nobody looked at for the guests now fails `xr_schema/test_xr_schema.py`. The dependency graph has its golden files, and Agent Flow without the chat names what it lets through.

Left: a guest who was offline while the host made the movie comes back to the same buildings and frame, with "Ready to generate" in the status line (seen once). A JavaScript method with a computed name shows its expression, which is its name. A folder of data kept outside the home and the temporary folder is named as it is.

Found sound: signatures in defaults, decorators, lambdas and templates; Agent Flow without the chat (prompts, commands, MCP names, files of other projects); error pages, headers and status answers; e-mails of authors; odd names of files, branches and commits; mute across tabs on both networks; the three pages equal after each step of the meeting.

## Round 22: the last one

The hiding of folders (#1492) with projects in odd places, the live channel of the guests, stories that the last rounds had not driven, and every door for whoever has no right to enter. No leak, no crash and no broken session.

| Issue | What the person saw | Test |
|---|---|---|
| #1496 | Small: with a project in the first folder of a Windows drive, a guest of the LivePanel read `\\srv/lib/math.py` for `/srv/lib/math.py`. Seen with a Windows root simulated on Linux | `servers/remoteGuestView` |

Left: a path that the person wrote in their own HTML reads without names in a live update of the DOM visualization and whole after a reload; the question before sharing says that guests get that HTML. Clicks on cards leave about one small geometry each in the page (seen once).

Found sound: a project that is the home itself, with accents, spaces, quotes and parentheses, or opened through a link, equal for host, local network and internet; pages of guests that follow each save, also after a cut of 75 seconds, and never after an expulsion; sharing off and on three times with people inside; the server killed and opened again (an internet guest needs a new invitation); a host asleep for three minutes; four people pressing at once; two guests recording Agent Flow; the chat given and taken back; `/code-xr` as host; 150 saves and 9,000 messages in six minutes with the memory of the server flat; and no session, an invented one, an expelled person, the local network without the link and another site, all refused.

## Checked with real browsers

Host, a visitor of the local network and guests through a stand-in for Cloudflare, each with a browser of their own: shared screen with sound, and the people panel complete (codes, names, administrator, expulsion, and that whoever was expelled does not come back with the same link, a new one or by reloading).

## Looked at and left as it is

- A code belongs to the address that asked for it. A phone that goes from Wi-Fi to its own network has to ask again, and now the page says so.
- Who may talk to the agent, open files, write notes or refactor: only this computer. No way around it was found.
- A guest without the chat gets no text of it by any message or file.

## For the maintainer to decide

- A guest's session lasts 12 hours and is not renewed. Longer than that and they ask to enter again.
- `/code-xr`: when Claude analyses again (`analyze_project`, `refresh_analysis`) the scene is a new one, and the local network stays closed until `/code-xr` or `/code-xr share`, as `headsetAccess.test.cjs` asks. A headset inside is put out. Opening it by itself would show another folder to the network without anybody asking. If the new analysis fails, the old scene is gone too.
- On a phone, a finger that drags to look around also walks forward: about 0.9 m per swipe, and out of the room when held. It may be meant as the way to walk, and the Guide does not mention it.
- A DOM visualization gives its guests the whole HTML of the page. The question before sharing says so (#1478); scripts and comments could also be taken out for guests.
- With the scene in two different browsers of one computer, both sound the AI's answer, and each is muted on its own. People's voices sound in one window only.
- A session that ends with the page open (after 12 hours) stays in the room, but cannot load a new analysis until the page is reloaded.
- Guests may start comparisons and change the analysis everybody sees, as designed in #1177.

## Not verifiable in the cloud

A real Cloudflare tunnel, two real home networks, headsets, real microphones and loudspeakers, a phone and its calls, Firefox and Safari, and Windows by hand.

## For a person to try

1. Share over the internet with somebody in another home. They enter with the code, and both talk and hear each other.
2. With the headset on the local network: enter with the QR, talk, and look at the city beside the page of the computer. It is the same size (#1472).
3. On a phone: enter, talk, take a call, and see whether the sound comes back.
