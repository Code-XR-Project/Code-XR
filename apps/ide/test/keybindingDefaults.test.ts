import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    defaultKeybindingEntry, defaultKeybindings, DEFAULT_KEYBINDING_IDS, EDITOR_COMMANDS, EDITOR_INDEX_COMMANDS, isMenuOwned, keyOwner, MENU_OWNED_COMMANDS,
} from '../src/shared/defaultKeybindings.ts';
import {
    canonicalKeybinding, menuItemAccelerator, formatKeybindingsFile, isValidKeybinding, keySource, parseKeybindingsFile, resolveKeybindings,
    vscodeKeybinding, withCommandKey, withKeyAdded, withKeyRemoved,
} from '../src/shared/keybindings.ts';
import { IDE_COMMANDS } from '../src/shared/api.ts';
import { createCommandRegistry } from '../src/renderer/commands/commandRegistry.ts';
import { formatKeybinding, monacoStrokes, strokeFromEvent, type KeyEventLike } from '../src/renderer/commands/keybindings.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import { createKeyRecorder, keybindingRows, menuAccelerators } from '../src/renderer/settings/keybindingsModel.ts';
import { editorKeybindingRules } from '../src/renderer/editor/editorKeybindingsModel.ts';
import { memoryStorage } from '../src/main/settings/settingsService.ts';
import { KeybindingsService } from '../src/main/settings/keybindingsService.ts';

const PLATFORMS = ['linux', 'win32', 'darwin'] as const;
const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;

/** Commands with a built-in key that other modules register (debug, extensions, AI agents, the agent layout). */
const REGISTERED_ELSEWHERE = new Set([
    'workbench.view.debug', 'workbench.action.debug.start', 'workbench.action.debug.pause', 'workbench.action.debug.stepOver',
    'workbench.action.debug.stepInto', 'workbench.action.debug.stepOut', 'workbench.action.debug.stop', 'workbench.action.debug.restart',
    'editor.debug.action.toggleBreakpoint', 'workbench.debug.action.toggleRepl', 'extensions.showView', 'agents.newChat', 'chat.new',
    'layout.toggleAgentMode', 'chat.nextNeedingAttention', 'chat.previousChat', 'chat.nextChat', 'layout.toggleLiveAnalysis', 'chat.askSide', 'chat.dictate', 'chat.openAutomations', 'preview.open', 'preview.pickElement',
]);

function registry(platform = 'linux'): ReturnType<typeof createCommandRegistry> {
    const created = createCommandRegistry(undefined, platform);
    for (const command of workbenchCommands(targets)) {
        created.register(command);
    }
    return created;
}

function key(code: string, keyName: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
    return { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: keyName, code, ...mods };
}

describe('the built-in keys (CI14, #406)', () => {
    it('are valid keys on every OS', () => {
        for (const platform of PLATFORMS) {
            for (const id of DEFAULT_KEYBINDING_IDS) {
                for (const binding of defaultKeybindings(id, platform)) {
                    assert.ok(isValidKeybinding(binding), `${platform}: ${id} has "${binding}"`);
                }
            }
        }
    });

    it('never give one key to two commands on the same OS, unless VS Code does it with different contexts', () => {
        for (const platform of PLATFORMS) {
            const holders = new Map<string, string[]>();
            for (const id of DEFAULT_KEYBINDING_IDS) {
                for (const binding of defaultKeybindings(id, platform)) {
                    const canonical = canonicalKeybinding(binding, platform) ?? binding;
                    holders.set(canonical, [...(holders.get(canonical) ?? []), id]);
                }
            }
            for (const [binding, ids] of holders) {
                if (ids.length < 2) {
                    continue;
                }
                const contexts = ids.map((id) => defaultKeybindingEntry(id)?.when ?? '');
                assert.equal(new Set(contexts).size, ids.length, `${platform}: ${binding} is on ${ids.join(', ')} in the same context`);
            }
        }
    });

    it('never shadow a chord with a single key that is its first stroke', () => {
        for (const platform of PLATFORMS) {
            const all = DEFAULT_KEYBINDING_IDS.flatMap((id) => defaultKeybindings(id, platform).map((binding) => canonicalKeybinding(binding, platform) ?? binding));
            const singles = new Set(all.filter((binding) => !binding.includes(' ')));
            for (const chord of all.filter((binding) => binding.includes(' '))) {
                assert.equal(singles.has(chord.split(' ')[0] ?? ''), false, `${platform}: ${chord} starts with a key that runs a command`);
            }
        }
    });

    it('belong to commands the IDE registers', () => {
        const ids = new Set(workbenchCommands(targets).map((command) => command.id));
        for (const id of DEFAULT_KEYBINDING_IDS) {
            assert.ok(ids.has(id) || REGISTERED_ELSEWHERE.has(id), `${id} has a key but no command`);
        }
        for (const id of MENU_OWNED_COMMANDS) {
            assert.ok((IDE_COMMANDS as readonly string[]).includes(id), `the menu owns ${id} but cannot send it`);
            assert.ok(isMenuOwned(id));
        }
    });

    it('follow VS Code where the OSes differ', () => {
        assert.deepEqual(defaultKeybindings('workbench.output.show', 'linux'), ['Ctrl+K Ctrl+H', 'Ctrl+Shift+U']);
        assert.deepEqual(defaultKeybindings('workbench.output.show', 'win32'), ['CmdOrCtrl+Shift+U']);
        assert.deepEqual(defaultKeybindings('editor.action.copyLinesDownAction', 'linux'), ['Ctrl+Shift+Alt+Down']);
        assert.deepEqual(defaultKeybindings('editor.action.copyLinesDownAction', 'win32'), ['Shift+Alt+Down']);
        assert.deepEqual(defaultKeybindings('editor.action.insertCursorBelow', 'darwin'), ['Cmd+Alt+Down']);
        assert.deepEqual(defaultKeybindings('editor.formatDocument', 'linux'), ['Ctrl+Shift+I']);
        assert.deepEqual(defaultKeybindings('workbench.quickOpen', 'darwin'), ['CmdOrCtrl+P']);
        assert.deepEqual(defaultKeybindings('workbench.quickOpen', 'win32'), ['CmdOrCtrl+P', 'Ctrl+E']);
        assert.deepEqual(defaultKeybindings('workbench.action.openEditorAtIndex1', 'linux'), ['Alt+1']);
        assert.deepEqual(defaultKeybindings('workbench.action.openEditorAtIndex1', 'darwin'), ['Ctrl+1']);
        assert.deepEqual(defaultKeybindings('workbench.action.lastEditorInGroup', 'win32'), ['Alt+9']);
        assert.deepEqual(defaultKeybindings('workbench.openKeybindings', 'linux'), ['CmdOrCtrl+K CmdOrCtrl+S']);
        assert.deepEqual(defaultKeybindings('no.such.command', 'linux'), []);
        assert.equal(EDITOR_INDEX_COMMANDS.length, 9);
    });

    it('come from the table in the registry, while Code-XR commands stay unbound but bindable', () => {
        const commands = registry('darwin');
        assert.deepEqual(commands.keybindings('editor.replace'), ['Cmd+Alt+F']);
        assert.deepEqual(commands.keybindings('view.showScm'), ['Ctrl+Shift+G']);
        assert.deepEqual(commands.keybindings('codexr.revealInScene'), []);
        commands.setUserKeybindings([{ key: 'cmd+alt+r', command: 'codexr.revealInScene' }]);
        assert.deepEqual(commands.keybindings('codexr.revealInScene'), ['cmd+alt+r']);
        // Extension commands carry their own keys; the table never adds to them.
        commands.register({ id: 'ext.cmd', title: 'Extension', source: 'extension', run: () => undefined });
        assert.deepEqual(commands.defaultKeybindings('ext.cmd'), []);
    });

    it('list the Monaco actions as Editor commands owned by the editor', () => {
        const commands = registry();
        for (const { id } of EDITOR_COMMANDS) {
            assert.equal(keyOwner(id), 'editor', id);
            assert.equal(commands.get(id)?.category, 'Editor', id);
        }
        assert.deepEqual(commands.keybindings('editor.action.addSelectionToNextFindMatch'), ['CmdOrCtrl+D']);
    });
});

describe('VS Code\'s key syntax (CI14, #406)', () => {
    it('reads both syntaxes as the same key', () => {
        assert.equal(canonicalKeybinding('ctrl+shift+p', 'linux'), canonicalKeybinding('CmdOrCtrl+Shift+P', 'linux'));
        assert.equal(canonicalKeybinding('cmd+k cmd+s', 'darwin'), canonicalKeybinding('CmdOrCtrl+K CmdOrCtrl+S', 'darwin'));
        assert.equal(canonicalKeybinding('win+e', 'win32'), canonicalKeybinding('Super+E', 'win32'));
        assert.equal(canonicalKeybinding('ctrl+pagedown', 'linux'), canonicalKeybinding('Ctrl+PageDown', 'linux'));
        assert.equal(canonicalKeybinding('shift+alt+down', 'linux'), canonicalKeybinding('Alt+Shift+Down', 'linux'));
        assert.equal(formatKeybinding('ctrl+shift+[', 'linux'), 'Ctrl+Shift+[');
        assert.equal(formatKeybinding('escape', 'linux'), 'Esc');
    });

    it('writes keys as VS Code does on each OS', () => {
        assert.equal(vscodeKeybinding('CmdOrCtrl+Shift+K', 'linux'), 'ctrl+shift+k');
        assert.equal(vscodeKeybinding('CmdOrCtrl+K CmdOrCtrl+S', 'darwin'), 'cmd+k cmd+s');
        assert.equal(vscodeKeybinding('Shift+Alt+Down', 'win32'), 'shift+alt+down');
        assert.equal(vscodeKeybinding('Ctrl+Shift+Alt+Up', 'linux'), 'ctrl+shift+alt+up');
        assert.equal(vscodeKeybinding('Ctrl+PageUp', 'linux'), 'ctrl+pageup');
        assert.equal(vscodeKeybinding('Super+E', 'linux'), 'meta+e');
        assert.equal(vscodeKeybinding('Super+E', 'win32'), 'win+e');
        assert.equal(vscodeKeybinding('Ctrl+Esc', 'linux'), 'ctrl+escape');
        assert.equal(vscodeKeybinding('Hyper+X', 'linux'), null);
    });

    it('gives the menu native accelerators whatever the file used', () => {
        assert.equal(menuItemAccelerator('ctrl+shift+k', 'linux'), 'Ctrl+Shift+K');
        assert.equal(menuItemAccelerator('cmd+alt+f', 'darwin'), 'Cmd+Alt+F');
        assert.equal(menuItemAccelerator('CmdOrCtrl+S', 'win32'), 'Ctrl+S');
        assert.equal(menuItemAccelerator('ctrl+pagedown', 'linux'), 'Ctrl+PageDown');
        assert.equal(menuItemAccelerator('ctrl+`', 'linux'), 'Ctrl+`');
        assert.equal(menuItemAccelerator('ctrl+k ctrl+s', 'linux'), null);
    });

    it('keeps a rule\'s "when" and reads a VS Code file', () => {
        const text = `// copied from VS Code
[
    { "key": "ctrl+shift+alt+k", "command": "editor.action.deleteLines", "when": "editorTextFocus" },
    { "key": "ctrl+d", "command": "-editor.action.addSelectionToNextFindMatch", "when": "editorFocus" },
    { "key": "ctrl+k ctrl+r", "command": "workbench.action.keybindingsReference" },
    { "key": "ctrl+u", "command": "cursorUndo" },
]`;
        const { entries, errors } = parseKeybindingsFile(text);
        assert.deepEqual(errors, []);
        assert.equal(entries.length, 4);
        assert.equal(entries[0]?.when, 'editorTextFocus');
        assert.deepEqual(parseKeybindingsFile(formatKeybindingsFile(entries)).entries, entries);
    });

    it('applies a rule that names VS Code\'s ID of one of the IDE\'s commands', () => {
        const commands = registry();
        commands.setUserKeybindings([
            { key: 'ctrl+alt+f9', command: 'workbench.action.files.save' },
            { key: 'ctrl+/', command: '-editor.action.commentLine' },
            { key: 'ctrl+alt+g', command: 'workbench.view.scm' },
        ]);
        assert.deepEqual(commands.keybindings('file.save'), ['CmdOrCtrl+S', 'ctrl+alt+f9']);
        assert.deepEqual(commands.keybindings('editor.toggleLineComment'), []);
        assert.deepEqual(commands.keybindings('view.showScm'), ['Ctrl+Shift+G', 'ctrl+alt+g']);
    });
});

describe('changing keys from the editor (CI14, #406)', () => {
    it('adds a second key, removes one key, and says where each comes from', () => {
        const commands = registry();
        const defaults = commands.defaultKeybindings('workbench.commandPalette');
        let rules = withKeyAdded([], 'workbench.commandPalette', 'ctrl+alt+p', 'linux');
        commands.setUserKeybindings(rules);
        assert.deepEqual(commands.keybindings('workbench.commandPalette'), ['CmdOrCtrl+Shift+P', 'F1', 'ctrl+alt+p']);
        assert.equal(keySource('ctrl+alt+p', defaults, 'linux'), 'user');
        assert.equal(keySource('ctrl+shift+p', defaults, 'linux'), 'default');
        // Removing the user's key drops its rule; removing a built-in key writes "-command" with that key.
        rules = withKeyRemoved(rules, 'workbench.commandPalette', 'ctrl+alt+p', defaults, 'linux');
        assert.deepEqual(rules, []);
        rules = withKeyRemoved(rules, 'workbench.commandPalette', 'F1', defaults, 'linux');
        assert.deepEqual(rules, [{ key: 'F1', command: '-workbench.commandPalette' }]);
        commands.setUserKeybindings(rules);
        assert.deepEqual(commands.keybindings('workbench.commandPalette'), ['CmdOrCtrl+Shift+P']);
        // A command without built-in keys needs no "-command" rule.
        assert.deepEqual(withCommandKey([], 'view.showAnalysis', 'ctrl+alt+a', false), [{ key: 'ctrl+alt+a', command: 'view.showAnalysis' }]);
        assert.deepEqual(withCommandKey([{ key: 'ctrl+alt+a', command: 'view.showAnalysis' }], 'view.showAnalysis', null, false), []);
        // Adding the same key twice keeps one rule.
        assert.equal(withKeyAdded(withKeyAdded([], 'file.save', 'f4', 'linux'), 'file.save', 'F4', 'linux').length, 1);
    });

    it('lists every command, finds one by a recorded key, and marks the sources', () => {
        const commands = registry();
        const format = (binding: string): string => formatKeybinding(binding, 'linux');
        const all = keybindingRows(commands, '', format, 'linux');
        assert.equal(all.length, commands.list().length);
        assert.ok(all.some((row) => row.id === 'codexr.revealInScene' && row.keys.length === 0));
        assert.deepEqual(keybindingRows(commands, { key: 'CmdOrCtrl+K CmdOrCtrl+S' }, format, 'linux').map((row) => row.id), ['workbench.openKeybindings']);
        assert.deepEqual(keybindingRows(commands, '"ctrl+shift+e"', format, 'linux').map((row) => row.id), ['view.showExplorer']);
        // Two contexts, one key: Find and Find in Terminal.
        assert.deepEqual(keybindingRows(commands, { key: 'ctrl+f' }, format, 'linux').map((row) => row.id).sort(), ['editor.find', 'terminal.find']);
        commands.setUserKeybindings(withCommandKey([], 'codexr.revealInScene', 'ctrl+alt+r'));
        const reveal = keybindingRows(commands, 'reveal active file in xr', format, 'linux')[0];
        assert.deepEqual(reveal?.sources, ['user']);
        assert.deepEqual(reveal?.labels, ['Ctrl+Alt+R']);
    });

    it('shows the menu the key in force for every menu item', () => {
        const commands = registry();
        commands.setUserKeybindings([{ key: 'ctrl+alt+w', command: 'workspace.closeFolder' }, { key: 'ctrl+k ctrl+z', command: 'search.show' }, { command: '-search.show' }]);
        const menu = menuAccelerators(commands);
        assert.equal(menu['workspace.closeFolder'], 'ctrl+alt+w');
        assert.equal(menu['search.show'], null);
        assert.equal(menu['editor.toggleWordWrap'], 'Alt+Z');
    });
});

describe('recording a chord (CI14, #406)', () => {
    it('records two strokes and stores them in VS Code\'s syntax', () => {
        for (const [platform, mod, expected] of [['linux', { ctrlKey: true }, 'ctrl+k ctrl+s'], ['darwin', { metaKey: true }, 'cmd+k cmd+s']] as const) {
            const recorder = createKeyRecorder();
            for (const event of [key('KeyK', 'k', mod), key('ControlLeft', 'Control', mod), key('KeyS', 's', mod)]) {
                const stroke = strokeFromEvent(event, platform);
                if (stroke !== null) {
                    recorder.press(stroke);
                }
            }
            assert.equal(recorder.value(), 'CmdOrCtrl+K CmdOrCtrl+S');
            assert.equal(vscodeKeybinding(recorder.value() ?? '', platform), expected);
        }
    });
});

describe('Monaco follows the user\'s keys (CI14, #406)', () => {
    it('names keys the way Monaco\'s keybinding API does', () => {
        assert.deepEqual(monacoStrokes('CmdOrCtrl+D', 'linux'), [{ ctrlCmd: true, winCtrl: false, alt: false, shift: false, keyCode: 'KeyD' }]);
        assert.deepEqual(monacoStrokes('Ctrl+Space', 'darwin'), [{ ctrlCmd: false, winCtrl: true, alt: false, shift: false, keyCode: 'Space' }]);
        assert.deepEqual(monacoStrokes('shift+alt+down', 'win32')?.[0]?.keyCode, 'DownArrow');
        assert.deepEqual(monacoStrokes('ctrl+k ctrl+[', 'linux')?.map((stroke) => stroke.keyCode), ['KeyK', 'BracketLeft']);
        assert.equal(monacoStrokes('Ctrl+<', 'linux'), null);
    });

    it('tells Monaco only what changed', () => {
        const commands = registry();
        assert.deepEqual(editorKeybindingRules(commands, 'linux'), []);
        // Ctrl+D given to Save: Monaco's action loses it, keeps nothing else.
        commands.setUserKeybindings([{ key: 'ctrl+d', command: 'file.save' }, { key: 'alt+j', command: 'editor.action.moveLinesDownAction' }, { key: 'ctrl+shift+7', command: 'editor.toggleLineComment' }]);
        const rules = editorKeybindingRules(commands, 'linux');
        assert.deepEqual(rules.filter((rule) => rule.command === 'editor.action.addSelectionToNextFindMatch'), [{ kind: 'remove', command: 'editor.action.addSelectionToNextFindMatch' }]);
        assert.deepEqual(rules.filter((rule) => rule.command === 'editor.action.moveLinesDownAction').map((rule) => rule.kind), ['remove', 'add', 'add']);
        // A workbench command that mirrors a Monaco action takes the action's own key away.
        assert.ok(rules.some((rule) => rule.kind === 'remove' && rule.command === 'editor.action.commentLine'));
    });
});

describe('keybindings.json as text (CI14, #406)', () => {
    it('opens a template, writes what was typed and reports what it could not read', async () => {
        const service = new KeybindingsService(memoryStorage(), null);
        const first = await service.text();
        assert.match(first.text, /VS Code/);
        assert.deepEqual(parseKeybindingsFile(first.text), { entries: [], errors: [] });
        const report = await service.writeText('[{ "key": "ctrl+alt+z", "command": "view.toggleZenMode" }, { "key": "Hyper+Z", "command": "file.save" }]');
        assert.deepEqual(report.entries, [{ key: 'ctrl+alt+z', command: 'view.toggleZenMode' }]);
        assert.equal(report.errors.length, 1);
        assert.match((await service.text()).text, /ctrl\+alt\+z/);
        await assert.rejects(service.writeText(42), /text/);
        const resolved = resolveKeybindings(new Map([['view.toggleZenMode', ['CmdOrCtrl+K Z']]]), report.entries, 'linux');
        assert.deepEqual(resolved.get('view.toggleZenMode'), ['CmdOrCtrl+K Z', 'ctrl+alt+z']);
    });
});
