# Every interaction of the room, with a headset on

What a person can do in the room, how it is done inside a headset, and how it was checked. The list starts from
`docs/collaboration/interaction-audit.md` (at the repository root), with what was added since. Issues: #1583, #1584, #1585, #1586, #1588, #1590.

**Checked with** an emulated headset (Meta's IWER runtime, a real WebXR session in Chromium), 31 December 2026:

- **Done**: the real control is pressed with the laser and its effect is read, also in the page of a guest at a desktop when it is something the room shares. `test/manual/collaboration-e2e/vr-room.cjs`, `vr.cjs` and `vr-voice.cjs` do it again.
- **Desktop only**: there is no way to do it inside a headset, for the reason given.

The steps of `vr-room.cjs` were done four times: with Quest controllers, Index controllers, bare hands, and look and pinch (Vision Pro).

Nothing here was tried on a physical headset: see the end.

## Moving and looking

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Enter VR | Enter VR button | In front of the table, facing it, at one's own height. Sitting, as if standing | Done, 15 kinds of headset and controller |
| Enter AR | Enter AR button | One step from the table, on one's own floor | Done |
| Walk | W A S D | Left stick or pressed pad. Bare hands or Vision Pro: press the floor | Done, all 15 |
| Turn | Drag | Right stick or pad, on the spot. Also by turning one's body | Done |
| Go up and down | E and Q | Right stick or pad, forward and back. With one controller, hands or Vision Pro: the buttons Up and Down at one's side. Also looking up while walking | Done: Quest, Vive wands, hands, Vision Pro |
| Recenter the headset | | One faces the table again | Done |
| Leave | Escape | Back at the desktop spot and height | Done, all 15 |

## Pointing and pressing

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Point | Mouse | A laser from the hand used last. Vision Pro: the eyes | Done, all 15 |
| Legend of what is under the pointer | Rest the mouse | Rest the laser. It goes when the laser leaves. Vision Pro has nothing under the pointer until the pinch: the pinch opens the card | Done in the five analyses |
| Press | Click | Trigger, pinch, or look and pinch: one press, one click | Done, all 15 |
| Every button in reach of the entry spot | Click | The same | Done: the press arrives in about 380, in the five analyses. What each kind does is in the tables below |

## Voice and the AI chat

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Mute and unmute oneself | M, or the button | Y or B, the button above the shared screen, or the People panel | Done: Quest, Index, hands, Vision Pro. A guest hears them only then |
| Talk to the AI | Hold V | Hold Y or B, or hold that button | Done |
| Say "Code XR" and the request | The same | The same | Done |
| Write to the AI | `/` | Desktop only: a headset has no keyboard. The voice does it | |
| Hear the answer, mute it | The button above the screen | The same button | Done |
| Next message | N | The button in the chat panel | Done |
| Read the chat back | Wheel, arrows | The arrows of the panel | Done |
| Language, which chat | The buttons above the screen | The same | Done |
| Download the voice models | The question on the page | Desktop only: it is asked before entering. Inside, a notice says that it is missing | |

## People

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Change one's name | A box of the page | A keyboard in the panel | Done |
| Volume of a person, silence them | The panel | The same | Done |
| Manage, Expel (asks first) | The panel | The same | Done: they are told, and cannot come back until let in |
| Let in, let back in, make administrator | The panel | The same | Done, the first with a new code after a wrong one |
| See the others, their laser, their goodbye | | The same | Done: the goodbye, and a guest sees one go up |
| Being expelled | A page says so | The session ends and the page says so | Done |

## Screens and the guide

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Add, delete, minimize, expand | The panel of screens | The same | Done |
| Move and resize | Drag the edges | Hold the trigger or the pinch on an edge | Done: Quest, Vision Pro, hands (move) |
| Nearer and farther | Wheel | The stick of the hand that holds it | Done |
| Bring, Look at me, Follow me | Buttons | The same | Done |
| Share one's screen | Share | A headset browser has no screen to share, and the scene says so. What the others share is seen | Done: the message |
| Section and page of the guide | Click | The same | Done |

## The classic city, folders and files

| Interaction | On a desktop | In a headset | Checked |
|---|---|---|---|
| Choose the analysis | Analyses | The same | Done |
| Chart, and the field of each dimension | The controller panel | The same | Done |
| Card of a building: open, close | Click, X | The same | Done |
| Enter a file or a folder, Home | Analyze, the bar | The same | Done, also in the evolution and the comparison |
| Add a note | A box to write in | It is added without words, and the mark is seen by all | Done |
| Open in editor | Opens on the computer | The same: it is seen on taking the headset off | Done |

## Dependency graph

| Interaction | In a headset | Checked |
|---|---|---|
| Card of a node | Laser and trigger | Done |
| Layout, architecture smells | The controller panel | Done |
| The other switches, a folder, Reset view, Re-analyze | The controller panel | Done |

## Evolution and comparison

| Interaction | In a headset | Checked |
|---|---|---|
| Generate the movie, play, pause, step, speed | The controller panel | Done |
| Compare two commits | The controller panel | Done |
| Pickers of commits, frames by hand, timeline, anomalies, clear | The controller panel | Done |

## Agent Flow

| Interaction | In a headset | Checked |
|---|---|---|
| Open a chat | The list of the controller panel | Done |
| Turns, steps, play, pause, timeline | The controller panel and the table | Done |
| Legend of a building: keep it open, close it | Laser and trigger | Done |
| City data: area, height, colour, Reset | Its panel | Done |
| Wake, heat, rings | Switches | Done |
| Metro map and city | Switch | Done |
| Take a floor to another building | Grip and carry, over the table or in the air. Hands and Vision Pro: hold the pinch | Done: Quest, Index, hands, Vision Pro |
| Its card: Cancel | The card | Done |
| Send it to the AI | The card | Done: the request reaches the editor, and the mark is seen by all |
| Director camera, recording, export | Desktop only: nobody else may move the eyes of who wears a headset, and a file is of no use there | |

## The DOM of a page

| Interaction | In a headset | Checked |
|---|---|---|
| Rotate, collapse, expand, open a box | Laser and trigger | Done |

## What only a physical headset can say

- Whether it is comfortable: going up and down, turning, the size of the letters.
- How many frames a second a standalone headset draws with a large project.
- Its microphone and its loudspeakers together: echo, noise.
- The real behaviour of Vision Pro, Index and Steam Frame, which are known here from their documents and profiles.
- How well real hands are followed, and the vibration of the controllers.
