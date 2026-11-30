# Code-XR IDE: display language (CI13, #405)

The IDE speaks the user's language the way VS Code does: it follows the
operating system on first run, the user can pick a different language at any
time, and the change applies on a window reload. This document records how VS
Code does it, the design chosen here, and what is still English.

## How VS Code does it

- **First run follows the OS.** VS Code reads the OS UI language
  (`app.getPreferredSystemLanguages()` / `app.getLocale()` in Electron). If a
  language pack for it is installed it uses it, otherwise English. When the OS
  language has a Marketplace pack that is not installed, it suggests installing
  it once.
- **The choice lives in `argv.json`**, under `"locale"`, not in `settings.json`:
  the language must be known before the workbench (and the settings service)
  starts, because the main process builds native menus and dialogs and
  Chromium's own locale is fixed at startup.
- **"Configure Display Language"** (palette, and in VS Code also the gear menu)
  opens a quick pick of the installed languages plus "Install additional
  languages...". Picking one writes `argv.json` and offers **Restart**: nothing
  changes in place.
- **Language packs** are extensions (`ms-ceintl.vscode-language-pack-es`) that
  contribute translation bundles. Core strings are compiled with `nls.localize(key, default)`
  calls; the build extracts them into NLS bundles (`nls.messages.json`) and the
  pack supplies a translated bundle. A string missing from the pack **falls back
  to the English default**, so a partial pack is never broken, only partly English.
- **Extensions localize themselves**: `package.nls.<lang>.json` for their
  manifest strings and `l10n/bundle.l10n.<lang>.json` (via `vscode.l10n.t`) for
  runtime strings. The core does not translate them.
- Spanish packs use "Paleta de comandos", "Área de trabajo", "Explorador",
  "Control de código fuente", "Configuración", "Idioma de visualización",
  "Recargar ventana", "Modo restringido". This IDE uses the same vocabulary.

## Design chosen here

Two languages ship in the box, English (`en`) and Spain Spanish (`es`). There is
no language-pack mechanism yet: with two catalogues compiled into the bundle, a
pack would add a download (against the "no network without consent" principle)
for no gain. The catalogue shape keeps that door open.

### Catalogues (`apps/ide/src/shared/i18n/`)

| File | Role |
|---|---|
| `i18n.ts` | `LOCALES`, `resolveLocale`, `setLocale`/`getLocale`, `t(key, values?)`, `formatMessage`, `translate`, `placeholdersOf`, `localeFromQuery` |
| `messages.en.ts` | The English catalogue. Its keys **define** `MessageKey` |
| `messages.es.ts` | `Readonly<Record<MessageKey, string>>`: a missing key is a compile error |
| `settings.es.ts` | Spanish titles, descriptions and option labels for every setting, keyed by setting key |
| `settingsText.ts` | `localizedSetting(setting)`: English stays in the schema (`shared/settings.ts`), the other languages overlay it |

`t()` looks the key up in the current language and **falls back to English**,
exactly like an NLS bundle. Placeholders are named (`{count}`, `{name}`) and the
test suite checks that every translation keeps the English placeholder set.
The module is pure and dependency-free, so main, preload and renderer share it.

### Choosing the language

- Setting **`locale`**: `auto` (default) | `en` | `es`, user scope only
  (`userOnly`), shown as "Display Language" / "Idioma de visualización" in the
  Workbench category. It lives in the user `settings.json` rather than an
  `argv.json`: this IDE already reads user settings in main before creating the
  window (the theme does the same), so a second file would buy nothing.
- `auto` resolves through `resolveLocale('auto', app.getPreferredSystemLanguages())`:
  the **first** OS language decides (as in VS Code; `fr-FR, es-ES` gives English),
  `es-ES`, `es-419`, `es_ES.UTF-8` all map to `es`, anything else to `en`.
- `main/displayLanguage.ts` (`decideDisplayLanguage`) runs before the menu and
  the window are built. **The smoke run is forced to English** so its checks
  stay language-independent.

### Getting it to the renderer

The window URL carries the language: `codexr://app/index.html?locale=es`
(`withLocale`). `renderer/locale.ts` is the first import of `renderer/main.ts`;
it calls `setLocale` and sets `<html lang>` before any module builds UI, so the
first paint is already translated. No IPC round-trip and no change to the
sandbox, the CSP or the preload surface beyond one method.

Module-level label tables (activity bar, analysis kinds, tour strings, palette
hints, the Code-XR sections) became getters or functions so they are read at
render time, not at import time.

### Changing it

- **Preferences: Configure Display Language** (palette, and File > Preferences >
  Display Language in the native menu). A quick pick lists `Auto` (with the
  language it resolves to), then each language in its own name, marking the
  current one. Picking writes the `locale` setting.
- Any change of the setting (picker, Settings view, `settings.json` edited by
  hand) is noticed by `createLanguageReloadTracker` and raises **one**
  notification with **Reload Window**. Reload asks about unsaved files first,
  then calls `codexr:app:reload-window`: main decides the language again,
  rebuilds the native menu and reloads the window with the new `?locale=`.
- Nothing is translated in place, as in VS Code: strings are read once at
  render time and the menu is native.

### Native menus and dialogs

`main/menuTemplate.ts` builds every label through `t()`. Electron draws role
items (`undo`, `copy`, `minimize`, the macOS app menu...) in English whatever
the OS language, so in a non-English locale each role item gets an explicit
`label`; in English the roles keep Electron's labels. The About box, the close
prompt ("Do you want to save the changes..."), the update check and the
workspace dialogs use the catalogue too.

## What is translated (first batch)

Menus (all of them, roles included), activity bar, side-bar titles and section
headers, the Code-XR view (sections, analyses, scene, servers static texts,
Python), the welcome page and Get started, the guided tour, the launch
animation, the status bar, the IDE's own notifications and confirmations,
workspace trust, the Keyboard Shortcuts editor and its JSON tab, palette
commands and categories, pickers, the tab and explorer
context menus, analysis kinds, and every setting's title, description and
option labels.

## What is still English

- **Messages produced by the extension core or by the main process at run time**
  (analysis progress, Python environment status, "Downloading cloudflared",
  server errors, agent CLI output). They come from `apps/vscode-extension` code
  shared with the VS Code extension, which has no localization of its own yet;
  translating them belongs to that package (`vscode.l10n` there), not here.
- **Keyboard shortcuts**: the Keyboard Shortcuts editor and the
  keybindings.json tab are translated (`keybindings.*`, `keybindingsJson.*`),
  but the titles of Monaco's own editor actions listed there (the "Editor"
  category, `EDITOR_COMMANDS` in `shared/defaultKeybindings.ts`) stay English:
  they are Monaco's names, and switching Monaco to its own NLS bundles is a
  separate step. Key labels (`Ctrl+Shift+P`) are not translated, as in VS Code.
- Inner texts of some views: the Code-XR Settings section bodies, parts of the
  scene and servers sections, the Chats/agent detail texts, extension details,
  search/SCM/debug internals, and a few agent command titles ("Chat: Show
  Getting Started").
- **Monaco's UI** (find widget, hovers, context menu) and **Chromium's own
  strings** (spell-check, native input menus): Chromium's locale is not switched
  (`--lang` is not passed), so these follow the OS.
- Dates and numbers are formatted with the runtime default.

## Migration plan for the rest

1. Each remaining renderer string moves to `messages.en.ts` with a dotted key
   named after its surface (`servers.*`, `keybindings.*`), and gets its Spanish
   line in `messages.es.ts` in the same commit. The compiler refuses a missing
   Spanish key; `test/i18n.test.ts` refuses a broken placeholder.
2. **A new setting needs a `SETTINGS_ES` entry** or the test fails, on purpose.
3. Strings formatted in main and sent to the renderer: send a key plus values
   rather than a sentence, and let the renderer call `t()`.
4. Strings from the extension core: introduce a message-id contract in the
   shared core (or `vscode.l10n` bundles) and map ids in the IDE.
5. Monaco: load Monaco's Spanish NLS bundle when `getLocale() === 'es'`.
6. A third language means a new `messages.<lang>.ts` and `settings.<lang>.ts`
   and one entry in `LOCALES`; nothing else changes.

## Tests

`apps/ide/test/i18n.test.ts`: catalogue parity and placeholders for every
language, no banned symbol characters in Spanish, settings coverage,
`t()` fallback, `resolveLocale` on OS tags, the Spanish native menu (role labels
included), commands, analysis kinds, settings and the close prompt in Spanish,
the language picker and reload tracker, the tour strings. Every test restores
English, which the other suites assume.

## Manual check

1. Command palette (F1) > "Preferences: Configure Display Language" > Español >
   **Reload Window** in the notification. Menus, activity bar, welcome page and
   palette are Spanish; `<html lang="es">`.
2. Or Settings > filter "locale" > Display Language > Español, then reload.
3. Or keep `Auto` and start the IDE with `LANG=es_ES.UTF-8` (Linux) or a Spanish
   OS language: it opens in Spanish. Back to English: pick English or Auto on an
   English OS.
