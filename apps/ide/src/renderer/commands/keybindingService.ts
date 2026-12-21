import type { CommandRegistry } from './commandRegistry.ts';
import { createKeyDispatcher, monacoStrokes, parseChord, routeMenuCommand, type KeyPlatform, type StrokeBinding } from './keybindings.ts';
import { canonicalKeybinding, menuAccelerator } from '../../shared/keybindings.ts';
import { keyOwner } from '../../shared/defaultKeybindings.ts';

/**
 * The workbench's own key handler (#18). It listens in the capture phase on
 * the window, so a binding wins over Monaco and xterm (as in VS Code, where
 * workbench shortcuts reach the workbench even from the terminal). Keys the
 * application menu owns are left to the menu: handling them here as well
 * would run the command twice.
 *
 * Chords (#169, `CmdOrCtrl+K Z`): the first stroke is never swallowed, so
 * Monaco still sees it and its own `Ctrl+K ...` chords keep working (Monaco
 * then drops the unknown second stroke instead of typing it). The second
 * stroke runs the command and is swallowed. A chord does not start from the
 * terminal, where `Ctrl+K` belongs to the shell. The logic is
 * `createKeyDispatcher` (keybindings.ts, unit-tested).
 *
 * User keys (#18, part 3) come from `registry.keybindings`. For a command the
 * menu owns, the menu listens for its first single-stroke key
 * (`menuAccelerator`, the same rule `main.ts` sends to the menu) and this
 * handler for the rest.
 *
 * CI14 (#406): Monaco listens for the keys of its own actions (the `editor`
 * commands of shared/defaultKeybindings.ts; editor/editorKeybindings.ts
 * hands it the user's changes), so this handler leaves them alone, except a
 * key Monaco's API cannot name. While an editor has the focus, a key one of
 * those actions has is the editor's (VS Code's `editorTextFocus`): the
 * workbench does not take it. Only commands that can run now are matched, so
 * two commands may share a key in different contexts.
 */
export interface KeybindingService {
    /**
     * #807: a command the application menu sends. When it came from the menu's
     * accelerator while a chord waits for that same key (Ctrl+K, then Ctrl+S,
     * which File > Save owns), the chord's command runs instead. Returns the
     * command to run, or null for none.
     */
    routeMenuCommand(id: string): string | null;
    dispose(): void;
}

export function installKeybindings(registry: CommandRegistry, platform: KeyPlatform, target: Window = window): KeybindingService {
    const dispatcher = createKeyDispatcher();
    // Rebuilt on each key press: a few dozen commands, and commands can come
    // and go (the AI agents register theirs later), so nothing goes stale.
    function bindings(inEditor: boolean): readonly StrokeBinding[] {
        const commands = registry.list();
        const editorKeys = new Set<string>();
        if (inEditor) {
            for (const command of commands) {
                if (keyOwner(command.id) === 'editor') {
                    for (const key of registry.keybindings(command.id)) {
                        editorKeys.add(canonicalKeybinding(key, platform) ?? key);
                    }
                }
            }
        }
        return commands.flatMap((command) => {
            if (!registry.isEnabled(command.id)) {
                return [];
            }
            const owner = keyOwner(command.id);
            let keys = registry.keybindings(command.id);
            if (owner === 'editor') {
                keys = keys.filter((key) => monacoStrokes(key, platform) === null);
            } else if (owner === 'menu') {
                const owned = menuAccelerator(keys);
                keys = keys.filter((key) => key !== owned);
            }
            if (editorKeys.size > 0 && owner !== 'editor') {
                keys = keys.filter((key) => !editorKeys.has(canonicalKeybinding(key, platform) ?? key));
            }
            return keys.map((key) => ({ id: command.id, strokes: parseChord(key, platform) }));
        });
    }

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.repeat || event.isComposing) {
            return;
        }
        // #18, part 3: the Keyboard Shortcuts view is recording a key; it is not a command.
        if (event.target instanceof Element && event.target.closest('[data-keybinding-recorder]') !== null) {
            return;
        }
        const inTerminal = event.target instanceof Element && event.target.closest('.xterm') !== null;
        const inEditor = event.target instanceof Element && event.target.closest('.monaco-editor') !== null;
        const hit = dispatcher.dispatch(event, bindings(inEditor), !inTerminal);
        if (!hit) {
            return;
        }
        if (hit.kind === 'chord') {
            event.preventDefault();
            event.stopPropagation();
            registry.execute(hit.id);
        } else if (registry.execute(hit.id)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    target.addEventListener('keydown', onKeyDown, true);
    return {
        // The key the menu listens for on this command: the one `menuAccelerators` hands the menu (main.ts).
        routeMenuCommand: (id) => routeMenuCommand(dispatcher, id, menuAccelerator(registry.keybindings(id)), platform),
        dispose: () => target.removeEventListener('keydown', onKeyDown, true),
    };
}
