import { monaco } from './monaco.ts';
import type { KeyPlatform, MonacoStroke } from '../commands/keybindings.ts';
import { editorKeybindingRules, type EditorKeybindingSource } from './editorKeybindingsModel.ts';

/**
 * CI14 (#406): hands the user's keys for Monaco's actions to Monaco (the
 * rules come from editorKeybindingsModel.ts). Monaco keeps one keybinding
 * service for every editor, so the rules apply to all of them; each call
 * replaces the previous rules.
 */

let applied: monaco.IDisposable | null = null;

function encodeStroke(stroke: MonacoStroke): number {
    const code = (monaco.KeyCode as unknown as Record<string, number>)[stroke.keyCode] ?? monaco.KeyCode.Unknown;
    return (stroke.ctrlCmd ? monaco.KeyMod.CtrlCmd : 0)
        | (stroke.winCtrl ? monaco.KeyMod.WinCtrl : 0)
        | (stroke.alt ? monaco.KeyMod.Alt : 0)
        | (stroke.shift ? monaco.KeyMod.Shift : 0)
        | code;
}

export function applyEditorKeybindings(source: EditorKeybindingSource, platform: KeyPlatform): void {
    applied?.dispose();
    applied = null;
    const rules = editorKeybindingRules(source, platform).map((rule): monaco.editor.IKeybindingRule => {
        if (rule.kind === 'remove') {
            // No key: every built-in key of the command goes (Monaco's resolver, as VS Code's).
            return { keybinding: 0, command: `-${rule.command}` };
        }
        const [first, second] = rule.strokes.map(encodeStroke);
        return { keybinding: second === undefined ? first ?? 0 : monaco.KeyMod.chord(first ?? 0, second), command: rule.command };
    });
    if (rules.length > 0) {
        applied = monaco.editor.addKeybindingRules(rules);
    }
}
