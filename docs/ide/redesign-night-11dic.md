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
