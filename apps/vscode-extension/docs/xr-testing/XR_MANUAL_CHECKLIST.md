# Manual VR/AR experience checklist

A manual validation pass over CodeXR's immersive mode: entry position,
flight, controllers and screens. It works equally with the
[WebXR emulator](WEBXR_EMULATOR_TUTORIAL.md) and with a physical headset —
on hardware, every row doubles as a device report (include the model if
something fails).

**Setup**: run an XR analysis (right-click → *CodeXR: Analyze Directory
(XR)*), open the scene in the browser and take a short walk in desktop mode
(mouse + WASD): note **where you stand and how high the table sits in your
view** — those are your references for everything below.

## 1. VR

| # | What to do | Expected result |
|---|---|---|
| 1.1 | Enter VR (Enter XR / VR button) without having walked, looking anywhere | You appear **in front of the table and facing it**, a little nearer than on desktop and at your own height. Having walked first, you stay where you were. Not floating over the room, not at floor level |
| 1.2 | Look around | The whole room is still there (walls, ceiling, environment): VR hides nothing. **No white ring/dot** floats in front of your eyes |
| 1.3 | **Left** stick forward | Smooth movement toward where you look |
| 1.4 | Look up + left stick forward | You **fly** (rise); looking down, you descend |
| 1.5 | **Right** stick left/right | Smooth turn, without moving you |
| 1.6 | Aim a controller at a chart and pull the **trigger** | The ray leaves **straight toward where the controller points** and the click responds (legend/action). Repeat with the other hand: the laser **switches hands** and only **one** laser is lit |
| 1.7 | Grab a screen by its **edge** (trigger held) and use the **stick of that same hand** | Forward **pushes it away**, back **pulls it closer** (it stops before reaching your face), left/right **slides it sideways**; diagonals combine. While grabbing, that stick **does not move you** and the other hand keeps walking/turning; the laser does not switch hands even if you use the other one |
| 1.8 | Sit down before you enter | The table is seen **from above**, as standing. Stand up: the height is your own again |
| 1.9 | Take two steps in your real room, turn round and recenter the headset | You face the table again, on the floor |
| 1.10 | Press **Y or B**, then the button **Mute mic** above the shared screen | Each press mutes or unmutes you, and the People panel says so. Kept pressed, your AI chat gets what you say |
| 1.11 | Put the controllers down and use your **hands** | Each hand has a laser, a pinch clicks, and a pinch on the floor takes you to the blue ring |
| 1.12 | On **Apple Vision Pro**: look at a button, a building and the floor, and pinch | Each gets the press. A building keeps its card after the pinch |
| 1.13 | Push the **right** stick forward, then back. Then put one controller down and press **Up** and **Down**, at your right, low | You go up and down without turning, never under the floor |
| 1.14 | Exit VR | You return **exactly** to the desktop spot and height, however far you flew |

## 2. AR

| # | What to do | Expected result |
|---|---|---|
| 2.1 | Enter AR (AR button) | Recentered one step from the pedestal, **facing it, at your height and on your own floor** |
| 2.2 | Look around | Room and environment **gone** (walls, virtual floor, sky). Pedestal, charts, controller panel, screens and guide are kept. On a real headset your physical room shows behind; in the emulator, an empty background |
| 2.3 | Look at the chart | **With depth and volume**, not flat or dim: the buildings' faces are distinguishable (the AR directional fill light is on) |
| 2.4 | Aim the laser "at nothing" (where a wall used to be) | The ray does **not stop against anything invisible** and no ghost hover appears |
| 2.5 | Grab a screen and move it far, in any direction | It moves **freely**, without bumping into invisible walls (on desktop/VR screens still collide with the room — that is correct there) |
| 2.6 | Sticks, flight and trigger | Same as in VR (rows 1.3-1.7) |
| 2.7 | Exit AR | The room and environment **reappear**, lighting returns to normal and you are back at your desktop spot |

## 3. Hover and click after the raycast budget (#621)

The pointers are no longer re-tested every frame (a still pointer about
10 times a second, a moving one every other frame), so check that hover
still feels immediate. Details: `docs/xr-performance/README.md` at the
repository root.

| # | What to do | Expected result |
|---|---|---|
| 3.1 | Desktop: sweep the mouse quickly across a chart's bars, then stop on one | The hover highlight/legend follows the mouse with no visible lag and settles on the bar under the cursor |
| 3.2 | Desktop: move onto a bar and click at once | The click acts on that bar (never on the one you just left) |
| 3.3 | Agent Flow, desktop: leave the mouse still over the city while a replay grows it | A building that grows under the cursor gets the hover card within a fraction of a second |
| 3.4 | VR: sweep a laser across the chart and the controller panel, pull the trigger on a button | Hover follows the laser smoothly, the beam's length tracks what it hits, the button responds to the first pull |
| 3.5 | VR, Agent Flow: aim at a floor of a building | The floor card appears as on desktop |

## If something fails

- With the **emulator**: check the known issues in the
  [tutorial](WEBXR_EMULATOR_TUTORIAL.md) (frozen background tab, the
  emulator's own RGB gizmos, empty AR background…).
- On a **physical headset**: open an issue at
  <https://github.com/aMonteSl/CodeXR/issues> with the failing row, the
  headset model and the browser. This release was validated in depth under
  emulation (see the CHANGELOG); real-hardware reports are exactly what we
  need.
