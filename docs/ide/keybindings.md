# Code-XR IDE keyboard shortcuts: audit against VS Code

**Date:** 2026-11-30 · **Story:** CI14 (#406), epic #392 · **Scope:** `apps/ide`

The IDE's built-in keys follow VS Code's defaults, so muscle memory works, and
every command can be given other keys (or none). This page lists, for each
command the IDE has, VS Code's default key, what the IDE had before CI14 and
what it has now, on each OS. The table in code is
`apps/ide/src/shared/defaultKeybindings.ts`; `test/keybindingDefaults.test.ts`
checks it (valid keys, no key on two commands of the same context, no single
key shadowing a chord, every key on a real command).

Notation: `Ctrl+K Ctrl+S` is a chord (press the first, then the second). On
macOS VS Code and the IDE write `Cmd`, `Option`, `Ctrl`. "W/L" is Windows and
Linux when both have the same key. **Bold** marks a key CI14 added or changed.

## How keys work in the IDE

| Who listens | Commands | Why |
|---|---|---|
| Application menu | File, Edit, View and Go menu items marked `menu` in the table | A menu accelerator works while the terminal or the XR scene has the focus |
| Workbench key handler (`renderer/commands/keybindingService.ts`) | Everything else of the workbench | Capture phase on the window, so it wins over Monaco and xterm; only commands that can run now are matched |
| Monaco | Monaco's own actions (the "Editor" rows) | Monaco keeps them while an editor has the focus (VS Code's `editorTextFocus`); the workbench does not take a key one of them has while an editor has the focus |

A user change goes to all three: the registry resolves the keys, the menu is
rebuilt with the key in force (so every menu shows the new key), and Monaco is
given the change through `monaco.editor.addKeybindingRules`
(`renderer/editor/editorKeybindings.ts`).

## Files

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Open Folder (`workspace.openFolder`) | W/L `Ctrl+K Ctrl+O`; mac `Cmd+O` | `Ctrl+O` / `Cmd+O` | `Ctrl+O`, **`Ctrl+K Ctrl+O`** (W/L); `Cmd+O` (mac) |
| Close Folder (`workspace.closeFolder`) | `Ctrl+K F` / `Cmd+K F` | same | same |
| New File (`file.newFile`) | `Ctrl+N` / `Cmd+N` (untitled file) | same | same (creates a file in the folder: the IDE has no untitled files) |
| Save (`file.save`) | `Ctrl+S` / `Cmd+S` | same | same; also saves the keybindings.json tab |
| Save As (`file.saveAs`) | `Ctrl+Shift+S` / `Shift+Cmd+S` | same | same |
| Save All (`file.saveAll`) | W/L `Ctrl+K S`; mac `Option+Cmd+S` | `Ctrl+Alt+S` / `Option+Cmd+S` | `Ctrl+Alt+S`, **`Ctrl+K S`** (W/L); `Option+Cmd+S` (mac). `Ctrl+Alt+S` kept for existing users |
| Copy Path of Active File (`file.copyPath`) | `Ctrl+K P` / `Cmd+K P` | none | **`Ctrl+K P` / `Cmd+K P`** |
| Copy Relative Path of Active File (`file.copyRelativePath`) | `Ctrl+K Ctrl+Shift+C` / `Cmd+K Shift+Cmd+C` | none | **same as VS Code** |
| Compare Active File with Saved (`workbench.files.action.compareWithSaved`) | `Ctrl+K D` / `Cmd+K D` | same | same |
| Revert File, Toggle Auto Save, Reveal Active File in Explorer | none | none | none (bindable) |

## Editors and tabs

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Close Editor (`editor.close`) | `Ctrl+W`, `Ctrl+F4` / `Cmd+W` | `Ctrl+W` / `Cmd+W` | `Ctrl+W`, **`Ctrl+F4`** (W/L); `Cmd+W` (mac) |
| Reopen Closed Editor (`editor.reopenClosed`) | `Ctrl+Shift+T` / `Shift+Cmd+T` | same | same |
| Close Saved Editors (`editor.closeSaved`) | `Ctrl+K U` / `Cmd+K U` | same | same |
| Close All Editors (`editor.closeAll`) | `Ctrl+K Ctrl+W` (all groups); `Ctrl+K W` (this group) | `Ctrl+K W` | `Ctrl+K W`, **`Ctrl+K Ctrl+W`** (it closes the active group's editors) |
| Keep Editor (`editor.keep`) | `Ctrl+K Enter` / `Cmd+K Enter` | same | same |
| Open Next Editor (`editor.next`) | W/L `Ctrl+PageDown`; mac `Option+Cmd+Right`, `Shift+Cmd+]` | `Ctrl+PageDown`, `Ctrl+Tab` (every OS) | W/L same; mac **`Option+Cmd+Right`, `Shift+Cmd+]`**, `Ctrl+Tab` |
| Open Previous Editor (`editor.previous`) | W/L `Ctrl+PageUp`; mac `Option+Cmd+Left`, `Shift+Cmd+[` | `Ctrl+PageUp`, `Ctrl+Shift+Tab` | W/L same; mac **`Option+Cmd+Left`, `Shift+Cmd+[`**, `Ctrl+Shift+Tab` |
| (`Ctrl+Tab` in VS Code is the recently-used editor switcher; the IDE cycles the tabs instead) | | | |
| Open Editor at Index 1-8 (`workbench.action.openEditorAtIndex1`..`8`) | W/L `Alt+1`..`Alt+8`; mac `Ctrl+1`..`Ctrl+8` | command did not exist | **new command, VS Code's keys** |
| Open Last Editor in Group (`workbench.action.lastEditorInGroup`) | W/L `Alt+9`; mac `Ctrl+9` | did not exist | **new command, VS Code's keys** |
| Split Editor Right (`editor.splitRight`) | `Ctrl+\` / `Cmd+\` | same | same |
| Focus First / Second Editor Group | `Ctrl+1`, `Ctrl+2` / `Cmd+1`, `Cmd+2` | same | same (the IDE has two groups, so no `Ctrl+3`) |
| Close Other Editors, Close Editors to the Right | none | none | none (bindable) |

## Editing (Monaco)

The IDE's own editing commands:

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Find (`editor.find`) | `Ctrl+F` / `Cmd+F` | same | same |
| Replace (`editor.replace`) | W/L `Ctrl+H`; mac `Option+Cmd+F` | same | same |
| Toggle Line Comment (`editor.toggleLineComment`) | `Ctrl+/` / `Cmd+/` | same | same |
| Toggle Block Comment (`editor.toggleBlockComment`) | W `Shift+Alt+A`; L `Ctrl+Shift+A`; mac `Shift+Option+A` | same | same |
| Format Document (`editor.formatDocument`) | W `Shift+Alt+F`; **L `Ctrl+Shift+I`**; mac `Shift+Option+F` | `Shift+Alt+F` on every OS | **Linux `Ctrl+Shift+I`** (VS Code's Linux key); others same |
| Change Language Mode (`editor.changeLanguageMode`) | `Ctrl+K M` / `Cmd+K M` | none | **`Ctrl+K M` / `Cmd+K M`** |
| Toggle Word Wrap (`editor.toggleWordWrap`) | `Alt+Z` / `Option+Z` | same | same |
| Indent Using..., Change End of Line Sequence | none | none | none (bindable) |

Monaco's own actions. Before CI14 Monaco already answered these keys, but they
were not listed anywhere and could not be changed. They are now commands of the
registry (category "Editor"), in the palette and the Keyboard Shortcuts editor,
and a change is handed to Monaco. Keys are VS Code's (which are Monaco's):

| Action (ID) | Windows | Linux | macOS |
|---|---|---|---|
| Add Selection to Next Find Match (`editor.action.addSelectionToNextFindMatch`) | `Ctrl+D` | `Ctrl+D` | `Cmd+D` |
| Move Last Selection to Next Find Match (`editor.action.moveSelectionToNextFindMatch`) | `Ctrl+K Ctrl+D` | same | `Cmd+K Cmd+D` |
| Select All Occurrences of Find Match (`editor.action.selectHighlights`) | `Ctrl+Shift+L` | same | `Shift+Cmd+L` |
| Change All Occurrences (`editor.action.changeAll`) | `Ctrl+F2` | same | `Cmd+F2` |
| Find Next / Previous (`editor.action.nextMatchFindAction`, `previousMatchFindAction`) | `F3` / `Shift+F3` | same | `Cmd+G`, `F3` / `Shift+Cmd+G`, `Shift+F3` |
| Move Line Up / Down (`editor.action.moveLinesUpAction`, `moveLinesDownAction`) | `Alt+Up` / `Alt+Down` | same | `Option+Up` / `Option+Down` |
| Copy Line Up / Down (`editor.action.copyLinesUpAction`, `copyLinesDownAction`) | `Shift+Alt+Up` / `Down` | `Ctrl+Shift+Alt+Up` / `Down` | `Shift+Option+Up` / `Down` |
| Delete Line (`editor.action.deleteLines`) | `Ctrl+Shift+K` | same | `Shift+Cmd+K` |
| Insert Line Below / Above (`editor.action.insertLineAfter`, `insertLineBefore`) | `Ctrl+Enter` / `Ctrl+Shift+Enter` | same | `Cmd+Enter` / `Shift+Cmd+Enter` |
| Indent / Outdent Line (`editor.action.indentLines`, `outdentLines`) | `Ctrl+]` / `Ctrl+[` | same | `Cmd+]` / `Cmd+[` |
| Go to Bracket (`editor.action.jumpToBracket`) | `Ctrl+Shift+\` | same | `Shift+Cmd+\` |
| Add Cursor Above / Below (`editor.action.insertCursorAbove`, `insertCursorBelow`) | `Ctrl+Alt+Up` / `Down` | `Shift+Alt+Up` / `Down` | `Option+Cmd+Up` / `Down` |
| Add Cursors to Line Ends (`editor.action.insertCursorAtEndOfEachLineSelected`) | `Shift+Alt+I` | same | `Shift+Option+I` |
| Expand / Shrink Selection (`editor.action.smartSelect.expand`, `shrink`) | `Shift+Alt+Right` / `Left` | same | `Ctrl+Shift+Cmd+Right` / `Left` |
| Add / Remove Line Comment (`editor.action.addCommentLine`, `removeCommentLine`) | `Ctrl+K Ctrl+C` / `Ctrl+K Ctrl+U` | same | `Cmd+K Cmd+C` / `Cmd+K Cmd+U` |
| Format Selection (`editor.action.formatSelection`) | `Ctrl+K Ctrl+F` | same | `Cmd+K Cmd+F` |
| Trim Trailing Whitespace (`editor.action.trimTrailingWhitespace`) | `Ctrl+K Ctrl+X` | same | `Cmd+K Cmd+X` |
| Trigger Suggest (`editor.action.triggerSuggest`) | `Ctrl+Space` | same | `Ctrl+Space` |
| Trigger Parameter Hints (`editor.action.triggerParameterHints`) | `Ctrl+Shift+Space` | same | `Shift+Cmd+Space` |
| Quick Fix (`editor.action.quickFix`) | `Ctrl+.` | same | `Cmd+.` |
| Show or Focus Hover (`editor.action.showHover`) | `Ctrl+K Ctrl+I` | same | `Cmd+K Cmd+I` |
| Go to Definition (`editor.action.revealDefinition`) | `F12` | same | `F12` |
| Peek Definition (`editor.action.peekDefinition`) | `Alt+F12` | `Ctrl+Shift+F10` | `Option+F12` |
| Go to References (`editor.action.goToReferences`) | `Shift+F12` | same | `Shift+F12` |
| Rename Symbol (`editor.action.rename`) | `F2` | same | `F2` |
| Go to Next / Previous Problem in the file (`editor.action.marker.next`, `prev`) | `Alt+F8` / `Shift+Alt+F8` | same | `Option+F8` / `Shift+Option+F8` |
| Fold / Unfold (`editor.fold`, `editor.unfold`) | `Ctrl+Shift+[` / `]` | same | `Option+Cmd+[` / `]` |
| Fold / Unfold Recursively (`editor.foldRecursively`, `unfoldRecursively`) | `Ctrl+K Ctrl+[` / `]` | same | `Cmd+K Cmd+[` / `]` |
| Fold All / Unfold All (`editor.foldAll`, `editor.unfoldAll`) | `Ctrl+K Ctrl+0` / `Ctrl+K Ctrl+J` | same | `Cmd+K Cmd+0` / `Cmd+K Cmd+J` |

Monaco has more actions than these (Transpose, Sort Lines...); they keep
Monaco's keys but are not listed. `cursorUndo` (`Ctrl+U`) is left out because
its ID has no `area.action` form, which the registry requires; it can still be
rebound in `keybindings.json`, which accepts any VS Code command ID, but only a
command the registry knows runs from a key.

## Navigation and search

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Command Palette (`workbench.commandPalette`) | `Ctrl+Shift+P`, `F1` / `Shift+Cmd+P`, `F1` | same | same |
| Go to File (`workbench.quickOpen`) | W/L `Ctrl+P`, `Ctrl+E`; mac `Cmd+P` | `Ctrl+P` / `Cmd+P` | `Ctrl+P`, **`Ctrl+E`** (W/L); `Cmd+P` (mac) |
| Go to Symbol in Editor (`editor.goToSymbol`) | `Ctrl+Shift+O` / `Shift+Cmd+O` | same | same |
| Go to Symbol in Workspace (`workbench.action.showAllSymbols`) | `Ctrl+T` / `Cmd+T` | same | same |
| Go to Line/Column (`editor.goToLine`) | `Ctrl+G` (every OS) | same | same |
| Search in Files (`search.show`) | `Ctrl+Shift+F` / `Shift+Cmd+F` | same | same |

## Views and panels

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Show Explorer (`view.showExplorer`) | `Ctrl+Shift+E` / `Shift+Cmd+E` | same | same |
| Show Source Control (`view.showScm`) | `Ctrl+Shift+G` (every OS) | no command | **new command, `Ctrl+Shift+G`** |
| Show Run and Debug (`workbench.view.debug`) | `Ctrl+Shift+D` / `Shift+Cmd+D` | same | same |
| Show Extensions (`extensions.showView`) | `Ctrl+Shift+X` / `Shift+Cmd+X` | same | same |
| Show Problems (`workbench.problems.show`) | `Ctrl+Shift+M` / `Shift+Cmd+M` | same | same |
| Show Output (`workbench.output.show`) | W `Ctrl+Shift+U`; **L `Ctrl+K Ctrl+H`**; mac `Shift+Cmd+U` | `Ctrl+Shift+U` / `Shift+Cmd+U` | Linux **`Ctrl+K Ctrl+H`**, `Ctrl+Shift+U` (on Linux `Ctrl+Shift+U` is often taken by the input method for Unicode entry); others same |
| Debug Console (`workbench.debug.action.toggleRepl`) | `Ctrl+Shift+Y` / `Shift+Cmd+Y` | same | same |
| Toggle Side Bar (`view.toggleSideBar`) | `Ctrl+B` / `Cmd+B` | same | same |
| Toggle Panel (`view.togglePanel`) | `Ctrl+J` / `Cmd+J` | same | same |
| Toggle Zen Mode (`view.toggleZenMode`) | `Ctrl+K Z` / `Cmd+K Z` | same | same |
| Notifications: Focus Latest (`notifications.focusLatest`) | none (VS Code's Focus Notification Toast is unbound) | none | **`Ctrl+K Ctrl+Shift+N` / `Cmd+K Shift+Cmd+N`** (#535); Escape gives the focus back |
| Toggle Maximized Panel, Reset Layout, Show Analysis, Show XR Scene | none | none | none (bindable) |
| Zoom In / Out / Reset | `Ctrl+=` / `Ctrl+-` / `Ctrl+Numpad0` | Electron menu roles (`Ctrl++`, `Ctrl+-`, `Ctrl+0`) | unchanged: menu roles, not commands, so not rebindable |
| Toggle Full Screen | W/L `F11`; mac `Ctrl+Cmd+F` | Electron menu role | unchanged. While a debug session is paused `F11` is Step Into, as in VS Code: the workbench takes the key first, so the menu does not also go full screen |

## Terminal

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Toggle Terminal (`terminal.toggle`) | ``Ctrl+` `` (every OS) | same | same |
| Create New Terminal (`terminal.new`) | ``Ctrl+Shift+` `` (every OS) | same | same |
| Find in Terminal (`terminal.find`) | `Ctrl+F` / `Cmd+F` while the terminal has the focus | same | same (same key as Find, in another context) |
| Close Terminal Panel (`terminal.closePanel`) | none | none | none (bindable) |

## Run and debug

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Start Debugging (`workbench.action.debug.start`) | `F5` | same | same (also continues a paused session) |
| Pause (`workbench.action.debug.pause`) | `F6` | same | same |
| Step Over / Into / Out | `F10` / `F11` / `Shift+F11` | same | same |
| Stop Debugging (`workbench.action.debug.stop`) | `Shift+F5` | same | same |
| Restart Debugging (`workbench.action.debug.restart`) | `Ctrl+Shift+F5` / `Shift+Cmd+F5` | same | same |
| Toggle Breakpoint (`editor.debug.action.toggleBreakpoint`) | `F9` | same | same |
| Run Current File (`workbench.action.runCurrentFile`) | VS Code's Run Without Debugging: `Ctrl+F5` on every OS | `Ctrl+F5` / **`Cmd+F5`** | **`Ctrl+F5` on every OS** |
| Continue, Run Task, Configure Tasks, Open launch.json | none (`Ctrl+Shift+B` is Run Build Task, which the IDE does not have) | none | none (bindable) |

## Preferences

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| Open Settings (`workbench.openSettings`) | `Ctrl+,` / `Cmd+,` | same | same |
| Open Keyboard Shortcuts (`workbench.openKeybindings`) | `Ctrl+K Ctrl+S` / `Cmd+K Cmd+S` | `Ctrl+K S` (VS Code's Save All) | **`Ctrl+K Ctrl+S` / `Cmd+K Cmd+S`** |
| Open Keyboard Shortcuts (JSON) (`workbench.openKeybindingsFile`) | none | did not exist | **new command**, none (bindable) |
| Color Theme (`workbench.selectTheme`) | `Ctrl+K Ctrl+T` / `Cmd+K Cmd+T` | same | same |

## Code-XR and AI agents

| Command (ID) | VS Code default | IDE before | IDE now |
|---|---|---|---|
| The analysis kinds (`codexr.analyse.*`, one per kind of the catalogue) | n/a | none | none: bindable in the Keyboard Shortcuts editor |
| Reveal Active File in XR Scene (`codexr.revealInScene`) | n/a | none | none (bindable) |
| Analyze Active File in XR Scene (`codexr.analyzeInScene`), Close the XR Scene, Set Up the Python Environment | n/a | none | none (bindable) |
| Agents: New Chat (`agents.newChat`) | VS Code's chat: W/L `Ctrl+Alt+I`; mac `Ctrl+Cmd+I` | `Ctrl+Alt+I` / `Option+Cmd+I` | W/L same; mac **`Ctrl+Cmd+I`** |
| Chat: New Chat (`chat.new`, agent layout) | none | `Ctrl+Shift+L` / `Shift+Cmd+L` | same, but while an editor has the focus the key stays Monaco's Select All Occurrences (VS Code's) |
| Toggle Agent / Classic Layout (`layout.toggleAgentMode`) | n/a | `Ctrl+Alt+M` / `Option+Cmd+M` | same |
| Toggle Live Analysis Column (`layout.toggleLiveAnalysis`, agent layout) | Toggle Secondary Side Bar: `Ctrl+Alt+B` / `Option+Cmd+B` | none | **`Ctrl+Alt+B` / `Option+Cmd+B`** (#532) |
| Chat: Next Chat Needing Input (`chat.nextNeedingAttention`) | Claude Desktop: `Ctrl+Shift+J` / `Cmd+Shift+J`; VS Code gives the key only to the search view's details | none | **`Ctrl+Shift+J` / `Cmd+Shift+J`** (#942), and `Ctrl+K Ctrl+N` / `Cmd+K Cmd+N` (#508); off while the terminal has the focus |
| Chat: Previous Chat / Next Chat (`chat.previousChat`, `chat.nextChat`) | Grok Build: `Ctrl+[` / `Ctrl+]` | none | **`Ctrl+[` / `Ctrl+]`** on every OS (#942): the previous or next chat of this project's list as filtered and sorted, wrapping; while an editor has the focus the keys stay Monaco's Outdent / Indent Line (Windows, Linux), and the terminal keeps them |
| Chat: Open Agent Board (`chat.openBoard`) | n/a | none | none (bindable); also the Board button of the Chats view |
| Chat: Search Chats (`chat.searchChats`) | n/a | none | none (bindable); `Ctrl+F` / `Cmd+F` with the focus in the Chats view, Escape clears the box, Down moves into the list (#538) |
| Chat: Export Chat as Markdown (`chat.exportMarkdown`) | n/a | none | none (bindable); also the chat header's More actions menu (#538) |
| Chat: Ask Agent about the Top Hotspot (`chat.askAboutHotspot`, `.explain`, `.tests`) | n/a | none | none (bindable); in an editor, the context menu's Ask Agent about This Function (`Shift+F10` or the Menu key) (#514) |
| View: Toggle Files Touched by the Active Chat in Explorer (`explorer.toggleChatFilter`) | n/a | did not exist | **new command** (#540), none (bindable); shows the explorer, same as its filter button |

Keys inside the agent surfaces (not commands, so not rebindable):

| Where | Keys |
|---|---|
| Agent board tab (#530) | Arrow keys move between cards, `Home`/`End` to the column's first or last card (`Ctrl`/`Cmd`+`Home`/`End`: the board's), `Enter` opens the chat, `Tab` reaches the focused card's buttons (approval options, Open). Answering an approval keeps the focus on its card (#540) |
| Fork from here (#531) | `Enter`/`Space` on the button opens the box with the focus on Fork; `Escape` or Cancel closes it and gives the focus back to the button; pressing the button again also closes it (#540) |
| Changes tab, per-hunk review (#521) | `Tab` through each part's label (jumps the diff to it), Comment, Keep and Undo; after Keep or Undo the focus moves to the next part's label (#540) |
| Changes tab, line comments (#521) | Comment on This Line from the diff's context menu (`Shift+F10` or the Menu key); in the box `Ctrl+Enter` / `Cmd+Enter` saves and `Escape` cancels, and the focus goes back to that line of the diff (#540) |
| Chat composer (#522, #528) | `@` lists files and the context mentions (`@hotspots`, `@problems`, `@diff`, `@terminal`, `@metrics:`), `/` the agent's commands and the prompt library; `Up`/`Down` pick, `Enter` or `Tab` takes, `Escape` closes; pasting an image attaches it |

## VS Code keys the IDE does not have (no command yet)

`Ctrl+Shift+N` (New Window), `Ctrl+Shift+H` (Replace in Files: the Search view
has a replace field but no command to focus it), `Ctrl+Shift+B` (Run Build
Task), `Ctrl+Shift+C` (Open External Terminal), `Ctrl+K R` (Reveal in the OS
file manager; the explorer's context menu has it), `Ctrl+3` and `Ctrl+K
Ctrl+Left/Right` (a third group and moving between groups), `Ctrl+K O` (open
the active file in a new window), `F8` / `Shift+F8` (next problem across files).
`Ctrl+Shift+J` (VS Code's search details) went to Next Chat Needing Input (#942). Each becomes bindable as soon as its command exists.

## keybindings.json

The rules live in `keybindings.json` in the IDE's user-data folder, in VS
Code's format, so a VS Code file can be copied in. **Preferences: Open
Keyboard Shortcuts (JSON)** (or the `{ }` button in the Keyboard Shortcuts
editor) opens it in an editor tab with completion of the command IDs; `Ctrl/Cmd+S`
saves it as typed and the rules it cannot read are listed above the text.

- `key`: VS Code's syntax (`ctrl+shift+k`, `cmd+k cmd+s`; the OS key is `cmd`
  on macOS, `win` on Windows, `meta` on Linux). The editor writes this syntax.
  The IDE's earlier Electron accelerators (`CmdOrCtrl+Shift+K`) are still read.
- `command`: a command ID; `-` before it removes a key (all of the command's
  keys when `key` is left out). VS Code's IDs of the IDE's commands are read
  too (`workbench.action.files.save` is `file.save`, `editor.action.commentLine`
  is `editor.toggleLineComment`; the list is `VSCODE_COMMAND_ALIASES` in
  `renderer/extensions/hostBridgeModel.ts`, shared with the extensions' command bridge).
- `when`: kept as written, not evaluated: a key works wherever its command can run.
- Keys VS Code names that the IDE cannot (`numpad_add`, `oem_102`...) are
  reported as unreadable rules and skipped.
