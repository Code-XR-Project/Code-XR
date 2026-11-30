import type { CodeXRApi } from '../../shared/api.ts';
import type { CustomEditorInput } from '../editor/customEditor.ts';
import { monaco } from '../editor/monaco.ts';
import { el } from '../dom.ts';
import { KEYBINDINGS_JSON_TAB_ID } from './keybindingsModel.ts';

/**
 * CI14 (#406): "Open Keyboard Shortcuts (JSON)", keybindings.json in an
 * editor tab, as in VS Code. The file lives in the IDE's user-data folder,
 * outside any project, so it does not go through the workspace's files: the
 * tab reads and writes it through `api.keybindings` (main/settings/
 * keybindingsService.ts). Ctrl/Cmd+S or the Save button writes the text as
 * typed; every window then takes the rules in force, and rules that cannot
 * be read are listed under the bar (and in the Keyboard Shortcuts editor).
 * A change made elsewhere (the Keyboard Shortcuts editor, another window)
 * reloads the tab unless it holds unsaved edits.
 */

export interface KeybindingsJsonTabOptions {
    readonly api: CodeXRApi['keybindings'];
    /** The editor options of the groups (font, size). */
    editorOptions(): monaco.editor.IEditorOptions;
    /** The command IDs to complete in "command" (a schema for the JSON language service). */
    commandIds(): readonly string[];
}

let schemaSet = false;
/** The open tabs' save functions: File > Save reaches the tab through `saveKeybindingsJson`. */
const savers = new Set<() => Promise<void>>();

/** CI14: File > Save (Ctrl/Cmd+S from the menu) while the tab is the active one. */
export function saveKeybindingsJson(): void {
    for (const save of savers) {
        void save();
        return;
    }
}

/** Completion and hovers for the file: the rule shape and the command IDs, through Monaco's JSON schema support. */
function setSchema(commandIds: readonly string[]): void {
    const ids = [...commandIds];
    const schema = {
        type: 'array',
        items: {
            type: 'object',
            required: ['command'],
            properties: {
                key: { type: 'string', description: 'The key, as VS Code writes it: "ctrl+shift+k", or two strokes for a chord: "ctrl+k ctrl+s".' },
                command: { anyOf: [{ enum: ids }, { enum: ids.map((id) => `-${id}`) }, { type: 'string' }], description: 'The command ID; a "-" before it removes a key.' },
                when: { type: 'string', description: 'Kept as written; the IDE does not evaluate it.' },
            },
        },
    };
    const current = monaco.json.jsonDefaults.diagnosticsOptions;
    const others = (current.schemas ?? []).filter((entry) => entry.uri !== 'codexr://schemas/keybindings.json');
    monaco.json.jsonDefaults.setDiagnosticsOptions({
        ...current,
        validate: true,
        allowComments: true,
        trailingCommas: 'ignore',
        schemas: [...others, { uri: 'codexr://schemas/keybindings.json', fileMatch: ['codexr-user:/keybindings.json'], schema }],
    });
    schemaSet = true;
}

export function keybindingsJsonInput(options: KeybindingsJsonTabOptions): CustomEditorInput {
    return {
        id: KEYBINDINGS_JSON_TAB_ID,
        title: 'keybindings.json',
        iconName: 'keybindings.json',
        create(context) {
            if (!schemaSet) {
                setSchema(options.commandIds());
            }
            const model = monaco.editor.getModel(monaco.Uri.parse('codexr-user:/keybindings.json'))
                ?? monaco.editor.createModel('', 'json', monaco.Uri.parse('codexr-user:/keybindings.json'));
            const path = el('span', { className: 'muted small keybindings-json-path', attrs: { 'data-testid': 'keybindings-json-path' } });
            const errors = el('div', { className: 'settings-errors keybindings-json-errors', attrs: { role: 'status', 'data-testid': 'keybindings-json-errors' } });
            const save = el('button', { className: 'secondary-button', text: 'Save', attrs: { type: 'button', 'data-testid': 'keybindings-json-save' } });
            const host = el('div', { className: 'keybindings-json-host' });
            const element = el('div', { className: 'keybindings-json-view', attrs: { 'data-testid': 'keybindings-json-view' } }, [
                el('div', { className: 'keybindings-json-bar' }, [path, save]),
                errors,
                host,
            ]);
            const editor = monaco.editor.create(host, { ...options.editorOptions(), model, automaticLayout: true, scrollBeyondLastLine: false });
            let saved = model.getValue();
            let askedToDiscard = false;
            const dirty = (): boolean => model.getValue() !== saved;
            const changes = model.onDidChangeContent(() => {
                context.setDirty(dirty());
                askedToDiscard = false;
            });

            const showErrors = (messages: readonly string[]): void => {
                errors.replaceChildren(...messages.map((message) => el('p', { className: 'settings-error small', text: message })));
            };
            async function load(): Promise<void> {
                const { text, file } = await options.api.readText();
                path.textContent = file ?? 'keybindings.json (kept in memory for this run)';
                if (model.getValue() !== text) {
                    model.setValue(text);
                }
                saved = text;
                context.setDirty(false);
            }
            async function write(): Promise<void> {
                const text = model.getValue();
                try {
                    const report = await options.api.writeText(text);
                    saved = text;
                    context.setDirty(dirty());
                    showErrors(report.errors);
                    context.status(report.errors.length === 0 ? 'Keyboard shortcuts saved.' : 'Saved; some rules could not be read (see the list above the file).');
                } catch (error) {
                    context.status(`Could not save keybindings.json: ${String(error).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')}`);
                }
            }
            save.addEventListener('click', () => void write());
            editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void write());
            savers.add(write);
            const unsubscribe = options.api.onDidChange((report) => {
                showErrors(report.errors);
                if (!dirty()) {
                    void load().catch(() => undefined);
                }
            });
            load().catch((error: unknown) => context.status(`Could not read keybindings.json: ${String(error)}`));

            return {
                element,
                focus: () => editor.focus(),
                onShow: () => editor.layout(),
                canClose: () => {
                    if (!dirty() || askedToDiscard) {
                        return true;
                    }
                    askedToDiscard = true;
                    context.status('keybindings.json has unsaved changes: save them (Ctrl/Cmd+S) or close the tab again to discard them.');
                    return false;
                },
                dispose: () => {
                    unsubscribe();
                    changes.dispose();
                    editor.dispose();
                    savers.delete(write);
                    // The same tab in the other group shares the model.
                    if (!monaco.editor.getEditors().some((other) => other.getModel() === model)) {
                        model.dispose();
                    }
                },
            };
        },
    };
}
