# Agent Flow: action animations

What each action of the agent looks like on the city, and why (#594, 6-dic-2026).
Runtime parts: `cityScene.js` (scaffold, demolition rubble), `constructionSite.js`
(per-worker action props), `agentEffects.js` (one-shot effects), `sceneOverlays.js`
(deleted-file outline).

## Vocabulary

| Action | Colour | On the building | Under the UFO |
|---|---|---|---|
| Read | cyan | A band sweeps down top to base with a soft wake above it (the part already read). On an opened accordion it scans the opened stack. First pass paced to the step, then it loops while the read lasts. | Cyan beam and roof halo, arrival ring |
| Search | violet | Beacons on the matches | Radar ripples |
| Edit (folded building) | orange | Scaffold grows up from the base, new floors are lowered from above and land one by one, the scaffold folds down at the end | Orange beam |
| Edit (accordion) | orange | The worked floors light up; a new function's floor grows in | Orange beam |
| Create | green | Foundation, the building rises, green scaffold and floors | Green beam |
| Delete | red (`deltaUp`) | No scaffold. The block sinks with an accelerating ease while slabs break off its top and fall outward; dust rolls out at its foot; the dashed outline of the old building fades in afterwards | Beam on the lot |
| Removed lines | red | A slice drops off the roof | |

## Choreography rules

- **Building and demolishing mirror each other.** Floors are added one by one from above; a demolition takes them away one by one from the top. Slab `k` (0 at the roof) breaks off when the sinking roof line reaches it: the block height follows `H * (1 - t^2)`, so slab `k` starts at `t = sqrt(k / n)`.
- **Red means removal, orange means construction.** A deleted file used to be painted the write orange and wrapped in the orange scaffold with its crane, so a demolition read as construction, and the empty cage stayed on the lot until the next step.
- **Nothing pops.** The scaffold grows in (420 ms) and folds away (360 ms); a folding scaffold that is needed again carries on from its current height. A folding scaffold is no longer listed by `scaffoldIndexes`/`hasScaffold`, so the timeline invariant (seek = play) is unchanged.
- **Paced on the playhead.** Action props read `effectPace()` (hop length over the 1x hop, clamped 0.25 to 2): at 4x the floors still land within the step, at slow speeds the intro does not crawl. Looping parts (the read sweep, beacons) keep going for as long as a step lasts, so a long real-time step never looks frozen.
- **Reduced motion** shows every end state at once: no slabs, no drop, no fold.
- Transient things (rubble, landing rings, dust) are left out of `sceneSnapshot`; `settleView` waits for the rubble so tests compare the settled city.

## Before / after

GIFs and contact sheets: project files `agent-flow/animations/` (captured frame by frame on a virtual clock from the harness page, 20 fps).
