# Agent Flow: the buildings

Story #1542 (epic #319). Every file of the Agent Flow city is a building with a facade, a shape and a roof, drawn by the shader from the size of the building. There is no texture or model to download.

The level of finish was set by [Your GitHub as a city](https://notsag.art/code-city/). Only the idea comes from there: its repository has no licence, so no code or asset was taken from it.

## What means something, and what does not

| Part | Meaning |
|---|---|
| Height, base area | As before: code lines and size of the file |
| Colour of the walls and of the parapet | As before: what the agent did to the file |
| **Two tones** | One function each: the wall and the glass of every other function are darker. A tall function has several rows of windows, so a row of windows is not a function |
| Ledges | One closes each function floor (see [floors.md](floors.md)) |
| **Lit windows** | A few: nobody has been here. About half: the agent read or wrote it. Almost all: the agent is here now. When the session knows the function, only that floor lights up |
| Window style, plan (square, round, cut corners), steps, things on the roof, light tint | Nothing. They come from the file's path, so a file always looks the same. Most files of a folder share the window style, so a district reads as a neighbourhood |

A tower that steps in keeps its whole footprint at street level. Files that are small or have fewer than five functions stay plain.

In the heat view the windows stay dark and the roofs are clear, so only the colours and the delta caps speak.

## How it is drawn

The parts are in `templates/components/codexr/city/codexrCityRuntime/`, shared with the other analyses.

- `cityFacades.js`: the look of a file (`buildingLook`), the geometry and the shader. The geometry is a box with four strips a side; the vertex shader bends it into its plan. On the CPU it stays the box, so the pointer still picks the whole footprint.
- `cityRooftops.js`: what stands on the roofs, one `InstancedMesh` per kind, outside the raycaster.
- The blocks, the floors and the see-through ghosts share the facade material (a patched `MeshStandardMaterial`). The per-instance attribute `codexrFacade` holds seed + floor, style and plan, street level, and light.
- Every line of a facade is the average of the pattern over the pixel, not a sample of it. Far buildings settle into their mean colour instead of shimmering, which matters most in a headset.
- Up close each window shows a room, found by following the ray from the eye into a box behind the glass. The ray comes from the view matrix, so each eye of a headset sees it from its own place.
- Rooms and brick are switched off while the render budget is at its lowest quality (`static`).

## Limits

- The see-through outline and the pointer use the footprint box, also for a round tower.
- The other analyses draw the same buildings (#1567, [shared-city.md](shared-city.md)). There `windows` and `glow` can be metrics, and then the lit windows are the number and nothing else.
