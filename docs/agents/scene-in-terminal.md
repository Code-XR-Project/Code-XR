# The scene inside the terminal: can `/code-xr` skip the browser?

Study of 2026-12-21 (#1146, epic #1100). Question from Adrián: with Claude Code in a terminal, can
`/code-xr` show the XR scene inside the terminal, and make that the default?

**Answer: not in the terminals of the target machine, so nothing changes and
`/code-xr` keeps opening the browser.** The technique itself works: a prototype
showed the live Agent Flow scene in a pane beside the chat, on Linux with the
kitty terminal. It depends on the terminal being able to draw pictures.

## How it can be done

Claude Code 2.1.354 lets a plugin ship a hooks module that docks a pane beside
the chat (fullscreen layout). The pane can hold an `Image`, replaced in place
with `$.ui.blit`, and receives the pointer. The prototype is:

1. A Node process opens the scene in headless Chromium and writes each frame of
   the DevTools screencast to a PNG file.
2. The pane shows the newest file.
3. Pointer events on the pane go back to the headless page as mouse events.

Claude Code draws an `Image` only where the terminal answers the kitty graphics
query and has its Unicode placeholders (kitty, Ghostty), or is iTerm2 3.5+.
Elsewhere it draws the alternative text.

## What was tested (Linux container, software WebGL)

| Case | Result |
|---|---|
| kitty 0.32, 90 x 51 cells, frames of 900 x 1020 px | Sharp, about 17 frames per second. Hovering a building showed its legends. The chat answered a prompt with the scene beside it |
| Dragging to turn the camera, in kitty | Did not turn it: the pane gets at most one pointer message per frame, and the prototype drops the rest. Not solved |
| Characters only (2 x 2 blocks per cell), which any true-colour terminal can draw | Buildings are recognisable, legends and timeline text are not readable |
| xterm, reporting itself as mintty, with `Image` | Alternative text. Claude Code's reason: "no reply to the graphics query" |

Not tested: anything on Windows, a real GPU, keyboard movement.

## Terminals on Windows

| Terminal | On the target PC | Pictures from Claude Code |
|---|---|---|
| Git Bash (mintty) | Yes | No. mintty ignores the escape sequences kitty graphics uses (`termout.c`: "PM, APC, SOS strings to be ignored") |
| VS Code terminal | Yes (1.150) | Not expected. Its image add-on has kitty graphics, off by default, but its source has no Unicode placeholders |
| Windows Terminal | No | No kitty graphics found in the release notes of 1.25 |
| noctty (Ghostty's core as a Windows app) | No | Possible. Its docs say it draws kitty graphics and bundles a ConPTY that lets them through. Not tried with Claude Code |

The Windows rows come from reading source and documentation, plus a read-only
look at which programs the PC has.

## Decision

- A characters-only view is a worse scene than the browser, so it is not offered.
- Supporting only kitty, Ghostty and iTerm2 would add a second way to open the
  scene that cannot be used or tested on the target machine. Not built.
- Closest thing today with no code: run `claude` in the VS Code terminal and
  Ctrl+click the scene's `127.0.0.1` address. VS Code opens local links in its
  integrated browser, a tab beside the terminal
  ([docs](https://code.visualstudio.com/docs/debugtest/integrated-browser)).

Worth another look if the target machine gets a terminal with kitty graphics
and placeholders. The place to plug it in is `HeadlessHost.openExternal`
(`apps/agent-kit/src/host/headlessHost.ts`), the one that opens the scene, with
the browser as the fallback.
