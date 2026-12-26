# The People panel

Issue [#1228](https://github.com/Code-XR-Project/Code-XR/issues/1228), part of the collaboration epic #355. It is the same in the VS Code extension, the Code-XR IDE and the Agent Kit (`/code-xr`): they serve the same scene from the same server.

A panel attached to the left edge of the main virtual screen, in every analysis; the conversation with the AI is at the right one (#1202). It moves and turns with the screen and folds away when the screen is minimized. Alone in the scene it is folded to its header, `People · 1`; it opens when somebody comes in or wants to. Folding it is each viewer's own.

## Who can do what

| | Everybody | Administrators |
|---|---|---|
| See who is in and who is the administrator | x | x |
| Change their own name | x | x |
| Their microphone; silence each other person or set their volume, for themselves only | x | x |
| See who wants to join and the code to give them; make a new one | | x |
| See where each person comes from: this computer, the local network, another network | | x |
| Expel a person (a second press confirms) and let them back in | | x |
| Make somebody else the administrator | | x |

An **administrator** is the person of the computer that runs the scene, always, and whoever has the host role. Nobody from another device gets it on their own, not even the first one in; it can be given to somebody else, for example the same person wearing a headset; the person of the computer can take it back, and is never expelled.

The microphone and the volumes show when the scene has voices (`window.CodeXRRoomVoice`). Somebody in the same real room is not played on this device, so their row says so instead of showing a volume (#1248).

## Codes never reach a guest

What only administrators see travels in one message, `people-admin`, that the server sends to their pages and to no other: it is not hidden in the guests' pages, it is not there. A page asks for it with `people-request`; a guest gets no answer. Every order (`participant-kick`, `host-transfer`, `people-new-code`, `people-let-back`) is checked by the server too. The code of a request is kept in memory only, while it waits.

Somebody on the local network needs no code, so they are never in the waiting list: they come in with the link and show at once.

## Expelled

The person is told on their screen, and the server answers 403 to everything they ask from then on: the same link, a new one, the scene, the sockets. They are recognised by any of these:

- the `codexr_device` cookie their browser got with the scene;
- the installation of their Code-XR, if they joined from one;
- the address and browser together, while that browser has not been let in before. This is for a private window; other people behind the same router who are already in stay in.

Somebody who changes both their browser and their network is a new person for the server; from another network they still need a code. The list lasts as long as the server does. **Let back in** undoes it.

## Changing one's name

`POST /api/collaboration/name { "name": "Ada" }`, from the scene only. A guest of the tunnel changes their session's name, a visitor of the local network their browser's, and the person of the computer the one in their settings, which every scene uses. An empty name is `User1`, `User2`... On a computer or a phone the panel opens a text box; inside a headset it becomes a keyboard.

## Where it is

| What | Code |
|---|---|
| The panel | `templates/components/codexr/people-panel/codexrPeoplePanelRuntime.js` |
| A panel drawn in a canvas, and the text box: shared with the conversation and the notes | `createCanvasPanel`, `openTextBox` in `templates/components/common/codexrCommonRuntime/` (`canvasPanel.js`, `textBox.js`) |
| The two edges of the screen | `setSidePanel(build, 'left' \| 'right')` in `templates/components/codexr/virtual-screen/virtualScreenRuntime/` |
| What administrators are told | `src/core/server/collaboration/peopleAdmin.ts` |
| Who was expelled | `src/core/server/collaboration/expelledPeople.ts` |
| Names | `src/core/server/collaboration/nameChange.ts` |
| Tests | `test/analysis/peoplePanelRuntime.test.cjs`, `test/servers/peoplePanel.test.cjs`, and with real pages `test/manual/collaboration-e2e/people-panel.cjs` |

Paths are under `apps/vscode-extension/`.
