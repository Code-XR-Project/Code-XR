import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCommandRegistry } from '../src/renderer/commands/commandRegistry.ts';
import { formatKeybinding } from '../src/renderer/commands/keybindings.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import {
    keybindingCounts, keybindingRows, keyCaps, KEYBINDINGS_TAB_ID, sortKeybindingRows, whensOverlap,
    type KeybindingCommand, type KeybindingSource,
} from '../src/renderer/settings/keybindingsModel.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

const format = (key: string): string => formatKeybinding(key, 'linux');

/** A registry stand-in: the commands, their keys in force and their built-in keys. */
function fakeSource(commands: readonly (KeybindingCommand & { keys: readonly string[]; defaults?: readonly string[] })[]): KeybindingSource {
    return {
        list: () => commands,
        keybindings: (id) => commands.find((command) => command.id === id)?.keys ?? [],
        defaultKeybindings: (id) => {
            const command = commands.find((entry) => entry.id === id);
            return command?.defaults ?? command?.keys ?? [];
        },
    };
}

function registry(): ReturnType<typeof createCommandRegistry> {
    const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;
    const created = createCommandRegistry(undefined, 'linux');
    for (const command of workbenchCommands(targets)) {
        created.register(command);
    }
    return created;
}

describe('the Keyboard Shortcuts tab model (#765)', () => {
    it('splits a shown key into strokes and key caps, keeping a + key', () => {
        assert.deepEqual(keyCaps('Ctrl+K Z'), [['Ctrl', 'K'], ['Z']]);
        assert.deepEqual(keyCaps('Ctrl+Shift+P'), [['Ctrl', 'Shift', 'P']]);
        assert.deepEqual(keyCaps('Ctrl++'), [['Ctrl', '+']]);
        assert.deepEqual(keyCaps('F9'), [['F9']]);
        assert.deepEqual(keyCaps(''), []);
    });

    it('takes two contexts as apart only when both are written and differ', () => {
        assert.equal(whensOverlap(null, null), true);
        assert.equal(whensOverlap('editorFocus', null), true);
        assert.equal(whensOverlap('editorFocus', 'editorFocus'), true);
        assert.equal(whensOverlap('a && b', 'a&&b'), true);
        assert.equal(whensOverlap('editorFocus', 'terminalFocus'), false);
    });

    it('marks a key held by two commands in an overlapping context as a conflict', () => {
        const source = fakeSource([
            { id: 'a.one', title: 'One', keys: ['F7'] },
            { id: 'b.two', title: 'Two', keys: ['F7'] },
            { id: 'c.three', title: 'Three', keys: ['F8'] },
        ]);
        const rows = keybindingRows(source, '', format);
        assert.deepEqual(rows.map((row) => [row.id, row.conflicts]), [['a.one', [['b.two']]], ['c.three', [[]]], ['b.two', [['a.one']]]]);
        assert.deepEqual(keybindingCounts(rows), { modified: 0, conflicts: 2 });
        assert.deepEqual(keybindingRows(source, '', format, 'linux', { conflictsOnly: true }).map((row) => row.id), ['a.one', 'b.two']);
    });

    it('takes the context of a user rule, and searches it', () => {
        const source = fakeSource([
            { id: 'a.one', title: 'One', keys: ['F7'], defaults: [] },
            { id: 'b.two', title: 'Two', keys: ['F7'] },
        ]);
        const entries = [{ key: 'f7', command: 'a.one', when: 'terminalFocus' }];
        const rows = keybindingRows(source, '', format, 'linux', { entries });
        assert.deepEqual(rows[0]?.whens, ['terminalFocus']);
        assert.deepEqual(rows[0]?.conflicts, [['b.two']], 'the built-in key has no context: it overlaps');
        assert.deepEqual(keybindingRows(source, 'terminalfocus', format, 'linux', { entries }).map((row) => row.id), ['a.one']);
        assert.deepEqual(keybindingRows(source, '', format, 'linux', { entries, modifiedOnly: true }).map((row) => row.id), ['a.one']);
    });

    it('does not flag the built-in keys that are split by context (Find in the editor and in the terminal)', () => {
        const commands = registry();
        const rows = keybindingRows(commands, '', format);
        assert.deepEqual(rows.find((row) => row.id === 'terminal.find')?.whens, ['terminalFocus']);
        assert.equal(keybindingCounts(rows).conflicts, 0);
    });

    it('sorts by command, by key (keyless last) and by source (changed, built in, none)', () => {
        const source = fakeSource([
            { id: 'a.alpha', title: 'Alpha', keys: ['F9'] },
            { id: 'b.beta', title: 'Beta', keys: [] },
            { id: 'c.gamma', title: 'Gamma', keys: ['F2'], defaults: ['F3'] },
        ]);
        const rows = keybindingRows(source, '', format);
        const ids = (list: readonly { id: string }[]): string[] => list.map((row) => row.id);
        assert.deepEqual(ids(sortKeybindingRows(rows, 'command')), ['a.alpha', 'b.beta', 'c.gamma']);
        assert.deepEqual(ids(sortKeybindingRows(rows, 'command', true)), ['c.gamma', 'b.beta', 'a.alpha']);
        assert.deepEqual(ids(sortKeybindingRows(rows, 'key')), ['c.gamma', 'a.alpha', 'b.beta']);
        assert.deepEqual(ids(sortKeybindingRows(rows, 'source')), ['c.gamma', 'a.alpha', 'b.beta']);
    });
});

describe('the Keyboard Shortcuts tab (#765)', () => {
    const editor = readFileSync(new URL('../src/renderer/settings/keybindingsEditor.ts', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../src/renderer/main.ts', import.meta.url), 'utf8');
    const workbench = readFileSync(new URL('../src/renderer/workbench.ts', import.meta.url), 'utf8');

    it('is an editor tab restored by its id, and the side-bar pane is gone', () => {
        assert.equal(KEYBINDINGS_TAB_ID, 'keybindings:editor');
        assert.match(main, /registerCustomEditor\(\(id\) => \(id === KEYBINDINGS_TAB_ID \? keybindingsEditor\.input : null\)\)/);
        assert.match(main, /openKeybindings: openKeybindingsEditor/);
        assert.doesNotMatch(workbench, /keybindingsView|'keybindings'/);
    });

    it('draws keys as key caps and keeps the recorders out of the workbench keys', () => {
        assert.match(editor, /className: 'ui-kbd'/);
        assert.match(editor, /'data-keybinding-recorder'/);
        assert.match(editor, /aria-sort/);
    });

    it('has every string it uses in English and Spanish', () => {
        const keys = new Set([...editor.matchAll(/t\('([a-zA-Z.]+)'/g)].map((match) => match[1]!));
        assert.ok(keys.size > 20);
        for (const key of keys) {
            assert.ok(key in en, `${key} in English`);
            assert.ok(key in es, `${key} in Spanish`);
        }
    });
});
