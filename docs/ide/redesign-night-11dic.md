# Code-XR IDE: visual redesign (night of 11 December 2026)

Epic #705, stories R1 #716, R2 #718, R3 #719, R4 #720. Branch `experimental/night-11dic-ide` (off `ide`). Earlier passes: [visual-audit.md](visual-audit.md) (epic #300) and [overnight-polish.md](overnight-polish.md) (epic #502).

Adrián's ask: the IDE should look professional and modern, at the level of Google Antigravity and other current AI-first IDEs, and not like generic "AI slop", while keeping every feature.

## 1. What the reference products do

Read from their own sources where they publish them (Zed's theme JSON, Linear's redesign post, Vercel Geist, Warp's theme post, Cursor's forum and changelog, Antigravity's launch material).

| Trait | Zed | Cursor | Linear | Antigravity | What we take |
|---|---|---|---|---|---|
| Surface levels | 3 greys, 3-5 L apart; chrome darkest | 2 near-black greys, 1.5 L apart, separated by tone | 3-4 levels about 2 L apart, generated in LCH | VS Code-like editor plus an agent manager | 4 close levels: frame, panel, editor, raised; plus overlay and inset |
| Neutrals | slightly blue | neutral | blue tint deliberately reduced | - | near-neutral graphite |
| Borders | 1px, quiet variant for subtle seams | transparent; tone does the work | 1px hairline | - | 1px hairlines, a stronger one for controls |
| Accent | one blue, rationed | one | one, user-picked | - | one accent, user-picked (6 presets) |
| Type | IBM Plex Sans 16px UI | system UI 13px | Inter / Inter Display | - | Inter variable, 13px body, 400/500/600 |
| Chat | flat agent panel | flat, files as inline pills, review in one view | - | tasks with Idle / Running / Blocked; model and mode under the prompt | flat transcript, a subtle user block, one composer box |

Anti-slop rules we follow: no gradients, glows, coloured shadows or gradient text; no emoji; shadows only on floating layers; sentence case except tiny section labels; icons quiet until hovered; tabular numerals for numbers; status colours as soft fills; short motion with no bounce.

## 2. Foundation (R1, #716)

### Tokens

`apps/ide/src/renderer/styles.css` opens with the token blocks. Every existing name kept its role; values changed and these were added:

| Group | Tokens |
|---|---|
| Surfaces | `--chrome` (frame, darkest), `--panel`, `--editor` (lightest in dark), `--raised`, `--overlay` (menus, palette, toasts), `--inset` (code wells, tracks) |
| Lines and states | `--line` (hairline), `--line-strong` (controls), `--hover`, `--active` |
| Text | `--fg`, `--muted`, `--fg-subtle` (third level: decorative or large text only) |
| Accent | `--accent`, `--accent-soft`, `--accent-line`, `--focus`, `--button-bg`, `--button-hover`, `--on-accent` |
| Status | `--ok`, `--warn`, `--crit` and `--ok-soft`, `--warn-soft`, `--crit-soft` |
| Type | `--font-ui` (Inter), `--font-mono`, `--fs-2xs` ... `--fs-3xl` (each `px * var(--ui-scale)`), `--fw-regular/medium/semibold`, `--tracking-tight/display/caps` |
| Shape | `--radius-sm` 4, `--radius` 6, `--radius-md` 8, `--radius-lg` 12, `--radius-pill`; `--shadow-sm/md/lg` for floating layers |
| Space | `--space-1` ... `--space-8` (4px grid), `--control-h` 28, `--control-h-sm` 24, `--row-h` 26, `--header-h` 36 |
| Motion | `--dur-fast` 90ms, `--dur` 140ms, `--dur-slow` 220ms, `--ease-out`, `--ease-in-out` |

Dark: frame `#0e0f11`, panel `#131417`, editor `#17181b`, raised `#1c1d21`, text `#ececee` / `#a0a1a8`, accent `#6aa5ff`. Light: frame `#f3f3f4`, panel `#f8f8f9`, editor `#ffffff`, text `#18181b` / `#55565e`, accent `#1b58c9`. `test/designTokens.test.ts` still measures 4.5:1 for every text role on every surface in both themes.

### Preferences (wired by the Settings work of the same night)

| Attribute on `<html>` | Values | Effect |
|---|---|---|
| `data-accent` | `blue` (default), `teal`, `green`, `amber`, `rose`, `graphite` | accent and filled buttons in both themes (white on fill at 4.5:1) |
| `data-density` | `compact`, `comfortable` (default), `spacious` | control, row and header heights |
| `style="--ui-scale: N"` | e.g. 0.9, 1, 1.1, 1.2 | every type step |
| `data-reduce-motion` | present or not | every `--dur-*` is 0ms (the OS preference does the same) |

Monaco's built-in themes (`codexr-dark`, `codexr-light`, `editor/monaco.ts`) read the surface, line and accent tokens when they are applied and follow `data-accent`.

### Typeface

Inter 4 (variable weight axis, Latin and Latin Extended) is bundled in `src/renderer/fonts/` under the SIL Open Font License 1.1 (`Inter-OFL.txt`, `THIRD_PARTY_NOTICES.md`). The editor and terminal keep their monospace fonts.

### Shared controls

`controls.css`: `ui-button` (`is-primary`, `is-ghost`, `is-danger`, `is-sm`, `is-icon`), `ui-switch`, `ui-segmented`, `ui-card` (`is-interactive`, selected), `ui-badge` (`is-ok`, `is-warn`, `is-crit`, `is-accent`), `ui-dot` (`is-ok`, `is-warn`, `is-crit`, `is-idle`, `is-busy`), `ui-kbd`, `ui-field`, `ui-empty` (`is-error`), `ui-skeleton`, `ui-spinner`, `ui-section-label`, `ui-divider`.

### Screenshots of the real window

`acceptance/gallery/ideGallery.mjs` drives the real Tauri build (acceptance IDE layer) through the states a person sees most and saves a PNG per state and theme:

```bash
node acceptance/gallery/ideGallery.mjs --out output/gallery --theme both
```

## 3. Frame (R2, #718)

- Activity bar: 36 px items on a rounded hover fill, the active view marked by a 2 px accent bar on the left edge and `--active`; 20 px icons at a 1.5 stroke.
- Side bar titles and section headers are sentence case (`Explorer`, `Outline`, `Staged changes`); uppercase tracked labels are kept only for tiny kickers and status chips.
- Editor tabs sit on `--panel`; the active tab is the editor surface with a 1 px accent top line, never a filled colour block.
- The status bar is quiet: `--chrome` background, hairline on top, tabular numbers, hover fill only.
- The bottom panel and the scene header share `--panel`; panel titles are sentence case with a 2 px accent underline for the active one.
- The scene header carries a soft accent badge for the analysis kind, ghost buttons, and the "no WebXR" note on one line with the full text in the tooltip.

## 4. Chats column, transcript and composer (R3, #719)

- Agent / Classic is a `ui-segmented`; New chat is the only primary button of the column.
- Chat rows are inset and rounded, two lines (title + time, agent + status) with a status dot; Rename / Delete appear on hover in place of the time.
- Agents are one row each with a disclosure, a status dot and one quiet action; the details (manual install command as a mono line) open below.
- Transcript: centred column, user turns as a hairline block, assistant prose at 14 / 1.55, code blocks on `--inset` with a ghost Copy, tool calls as one muted line with the output indented under it.
- Composer: one bordered box (accent border and soft ring on focus), Mode and Model as small chips, a 28 px Send that is disabled until there is text.

## 5. Overlays, notifications, welcome and empty states (R4, #720)

- Command palette and menus are floating `--overlay` cards (`--radius-lg`, `--shadow-lg`) with inset rows; keybindings are `ui-kbd` chips.
- Notifications are compact cards with a severity icon or spinner; the stack rises above the chat composer instead of covering it; info toasts without actions close after 6 s.
- Welcome and Get started: display title, numbered steps on a rail with `ui-badge` states, one compact row per agent.
- Empty, loading and error states use the `ui-empty` pattern everywhere (scene, Search, Source Control, Extensions, Explorer, dock).

## 6. Changes review and agent board (R5, #723)

- The Changes view is a toolbar plus a list of inset rows; A / M / D letters are soft badges; row actions appear on hover or keyboard focus only.
- Hunks sit on an inset well; the comment box is a floating card.
- The board uses sentence-case lane headers, quiet cards without thick coloured borders (a tinted border marks "needs you" and "failed") and a display title.

## 7. Consistency sweep (R6, #738)

- Every shell transition reads `--dur-*` / `--ease-out`, so *Reduce motion* and `prefers-reduced-motion` reach them.
- Caps tracking reads `--tracking-caps`; debug line decorations and PDF selection derive from tokens through `color-mix()`.
- `--overlay-active` is the highlight on a floating layer (in the dark theme `--hover` equals `--overlay`, so a plain hover fill would be invisible there).

## 8. Second and third rounds (R7-R11, #850-#852, #859, #864)

A pixel-level review of the R1-R6 screenshots against the reference products found these, now fixed:

- **R7 details (#850)**: the Search include / exclude fields were squeezed to 16 px; panel tabs could hide under the panel toolbar (they scroll now, the active one stays in sight, a fade marks the overflow); a permanent scrollbar sat under the editor tabs (hover only now); tab close buttons also show on keyboard focus.
- **R8 Code-XR view and scene chrome (#851)**: one primary *Analyse project in XR* action with the other analyses as quiet rows, a scene card with the full project name, icon rows for the scene actions; the scene column header is two rows (36 + 32 px) whose labels fold to icons as the column narrows (it was five rows at 1024 x 700); the no-WebXR note lives behind an info button.
- **R9 accessibility and window sizes (#852)**: the `designTokens` test checks every text token on `--overlay` and `--inset` too and every accent preset in both themes (AA); the editor column keeps up to 440 px before the scene grows (R12: the scene's 320 px minimum comes first); checked at 1024 x 700, 1440 x 900, 2560 x 1440 and at device scale 2 (`GDK_SCALE=2`).
- **R10 board and transcript (#859)**: the folded *Idle* lane of the board has its disclosure chevron back; the per-turn health rail is quiet until hovered.
- **R11 Run and Debug, Source Control (#864)**: the debug sections show a chevron (their flex summaries had lost the native triangle); *Commit* rests disabled on a clean working tree.
- **R12 scene minimum (#936)**: on a small window the scene keeps its 320 px minimum (the README contract) and the editor takes what is left; R9's 440 px editor floor had pushed the scene to 275 px at 1024 x 700.

Not done, on purpose: a custom title bar (the native one already follows the theme on every OS, and a frameless window needs per-OS window controls); a pre-paint window background colour (a Rust change in `host.rs`, left for a session that can rebuild and test the binary on Windows and macOS).

## 9. Manual test

1. Start the IDE with the system in dark mode: the window is graphite, text is Inter, nothing is pure black or neon.
2. Switch the system (or *Settings > Theme*) to light: every view follows, including the editor and the terminal.
3. Change *Accent colour*, *Density* and *Reduce motion* in Settings: the accent, row heights and animations change at once.
4. Open a chat with an agent, send a prompt and look at the composer, the transcript and a tool call.
5. Let an agent edit a file: the permission card, then *Changes* (hover a row to see its actions) and the board.
6. Press F1 and right-click a file: palette and menu are floating cards with key chips.
7. Trigger a notification while a chat is open: it never covers the composer.
8. Open an empty Search, a clean Source Control and Extensions with nothing installed: each shows a centred empty state.
9. Make the window small (about 1024 x 700) with a scene open: the scene is still about 320 px wide, the code takes the rest, the scene header stays on two rows with icon buttons.
10. In Search, the *Files to include / exclude* fields are full height.
11. Open the bottom panel in a narrow window: every tab can be reached and the active one is visible.
12. In the Code-XR view: one blue *Analyse project in XR* button, the other analyses as quiet rows, the scene card with the full project name.
13. On the agent board, the *Idle* lane has a chevron and opens on click.
14. Try every accent colour in light and dark: links, focus rings and buttons stay readable.
15. Open Run and Debug: each section header has a chevron and folds on click. In Source Control with no changes, *Commit* is greyed out; edit a file and it turns blue.
