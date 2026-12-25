# Sharing, people and voice

Story #1250. Servers, tunnel, local network, invitations, rooms, people panel, shared screen and the voice between people.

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

## Checked with real browsers

Host, a visitor of the local network and guests through a stand-in for Cloudflare, each with a browser of their own: shared screen with sound, and the people panel complete (codes, names, administrator, expulsion, and that whoever was expelled does not come back with the same link, a new one or by reloading).

## Looked at and left as it is

- A code belongs to the address that asked for it. A phone that goes from Wi-Fi to its own network has to ask again, and now the page says so.
- Who may talk to the agent, open files, write notes or refactor: only this computer. No way around it was found.
- A guest without the chat gets no text of it by any message or file.

## For the maintainer to decide

- A guest's session lasts 12 hours and is not renewed. Longer than that and they ask to enter again.
- Guests may start comparisons and change the analysis everybody sees, as designed in #1177.

## Not verifiable in the cloud

A real Cloudflare tunnel, two real home networks, headsets, real microphones and loudspeakers, and Windows.
