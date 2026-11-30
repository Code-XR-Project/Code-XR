import { defaultKeybindingEntry, keyOwner } from '../../shared/defaultKeybindings.ts';
import { keysChanged } from '../../shared/keybindings.ts';
import { monacoStrokes, type KeyPlatform, type MonacoStroke } from '../commands/keybindings.ts';

/**
 * CI14 (#406): what Monaco must be told so the editor follows the user's
 * keys, as data (editorKeybindings.ts hands it to `monaco.editor.addKeybindingRules`).
 * Pure, unit-tested in Node.
 *
 * - A Monaco action whose keys the user changed loses all its built-in keys
 *   (`remove`) and gets the keys in force (`add`), so Monaco's own resolver,
 *   chords included, keeps running it.
 * - A workbench command that mirrors a Monaco action (`monacoAction`, Ctrl/Cmd+/
 *   is Toggle Line Comment and Monaco's comment action) takes that action's
 *   keys away once the user changes the command's keys: the old key would
 *   otherwise keep working inside the editor. The new keys stay the
 *   workbench's (the menu or its key handler).
 */

export type EditorKeybindingRule =
    | { readonly kind: 'remove'; readonly command: string }
    | { readonly kind: 'add'; readonly command: string; readonly strokes: readonly MonacoStroke[] };

export interface EditorKeybindingSource {
    list(): readonly { readonly id: string }[];
    keybindings(id: string): readonly string[];
    defaultKeybindings(id: string): readonly string[];
}

export function editorKeybindingRules(source: EditorKeybindingSource, platform: KeyPlatform): EditorKeybindingRule[] {
    const rules: EditorKeybindingRule[] = [];
    for (const { id } of source.list()) {
        const keys = source.keybindings(id);
        if (!keysChanged(source.defaultKeybindings(id), keys)) {
            continue;
        }
        if (keyOwner(id) === 'editor') {
            rules.push({ kind: 'remove', command: id });
            for (const key of keys) {
                const strokes = monacoStrokes(key, platform);
                if (strokes !== null) {
                    rules.push({ kind: 'add', command: id, strokes });
                }
            }
            continue;
        }
        const mirrored = defaultKeybindingEntry(id)?.monacoAction;
        if (mirrored !== undefined) {
            rules.push({ kind: 'remove', command: mirrored });
        }
    }
    return rules;
}
