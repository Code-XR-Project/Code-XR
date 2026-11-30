import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import {
    AUTO_SAVE_SETTING, isToggleOn, menuToggles, MINIMAP_SETTING, resolveSettings, SETTINGS, settingDefinition, toggledSetting, WORD_WRAP_SETTING,
    type SettingValues,
} from '../src/shared/settings.ts';
import { createClosedEditors } from '../src/renderer/editor/closedEditors.ts';
import { menuTemplate } from '../src/main/menuTemplate.ts';
import { menuKeybinding, MENU_KEYBINDINGS, MENU_SHOWN_KEYBINDINGS } from '../src/shared/keybindings.ts';
import { createCommandRegistry } from '../src/renderer/commands/commandRegistry.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import { IDE_COMMANDS, type IdeCommand } from '../src/shared/api.ts';
import { Workspace } from '../src/main/workspace/workspace.ts';

const snapshot = (user: SettingValues, folder: SettingValues | null = null) => resolveSettings(user, folder);

describe('auto save (CI9, #401)', () => {
    it('is on by default, after a 1 s delay, and can still be turned off or moved to focus changes', () => {
        assert.equal(settingDefinition(AUTO_SAVE_SETTING)?.default, 'afterDelay');
        assert.equal(settingDefinition('files.autoSaveDelay')?.default, 1000);
        const setting = SETTINGS.find((entry) => entry.key === AUTO_SAVE_SETTING);
        assert.ok(setting?.type === 'enum');
        assert.deepEqual(setting.options, ['off', 'afterDelay', 'onFocusChange']);
        assert.ok(isToggleOn(snapshot({}).effective, AUTO_SAVE_SETTING));
    });

    it('toggles off from either mode and back on after a delay, in the user scope', () => {
        // Default (after a delay) -> off, written to the user's file.
        assert.deepEqual(toggledSetting(snapshot({}), AUTO_SAVE_SETTING), { scope: 'user', value: 'off' });
        assert.deepEqual(toggledSetting(snapshot({ [AUTO_SAVE_SETTING]: 'onFocusChange' }), AUTO_SAVE_SETTING), { scope: 'user', value: 'off' });
        // Off -> back to the default, so the key is removed rather than written.
        assert.deepEqual(toggledSetting(snapshot({ [AUTO_SAVE_SETTING]: 'off' }), AUTO_SAVE_SETTING), { scope: 'user', value: null });
    });

    it('changes the folder\'s value when the folder sets it (a user value would be hidden)', () => {
        assert.deepEqual(toggledSetting(snapshot({}, { [AUTO_SAVE_SETTING]: 'off' }), AUTO_SAVE_SETTING), { scope: 'folder', value: 'afterDelay' });
        assert.deepEqual(toggledSetting(snapshot({ [AUTO_SAVE_SETTING]: 'off' }, { [AUTO_SAVE_SETTING]: 'afterDelay' }), AUTO_SAVE_SETTING), { scope: 'folder', value: 'off' });
        // A folder that says nothing about it leaves the user's scope in charge.
        assert.deepEqual(toggledSetting(snapshot({ [AUTO_SAVE_SETTING]: 'off' }, {}), AUTO_SAVE_SETTING), { scope: 'user', value: null });
    });

    it('gives the menu its checked state', () => {
        assert.deepEqual(menuToggles(snapshot({}).effective), { autoSave: true, wordWrap: false, minimap: true });
        assert.deepEqual(menuToggles(snapshot({ [AUTO_SAVE_SETTING]: 'off', [WORD_WRAP_SETTING]: 'bounded', [MINIMAP_SETTING]: false }).effective), { autoSave: false, wordWrap: true, minimap: false });
    });
});

describe('word wrap and minimap toggles (CI10, #402)', () => {
    it('flips word wrap between off and the viewport, and the minimap on and off', () => {
        assert.deepEqual(toggledSetting(snapshot({}), WORD_WRAP_SETTING), { scope: 'user', value: 'on' });
        assert.deepEqual(toggledSetting(snapshot({ [WORD_WRAP_SETTING]: 'on' }), WORD_WRAP_SETTING), { scope: 'user', value: null });
        assert.deepEqual(toggledSetting(snapshot({ [WORD_WRAP_SETTING]: 'bounded' }), WORD_WRAP_SETTING), { scope: 'user', value: null });
        assert.deepEqual(toggledSetting(snapshot({}), MINIMAP_SETTING), { scope: 'user', value: false });
        assert.deepEqual(toggledSetting(snapshot({ [MINIMAP_SETTING]: false }), MINIMAP_SETTING), { scope: 'user', value: null });
    });
});

describe('closed editors (CI10, #402)', () => {
    const entry = (path: string, group = 0) => ({ path, group, viewState: null });

    it('reopens the most recently closed first, skipping what is open again', () => {
        const closed = createClosedEditors();
        closed.push(entry('a.ts'), entry('b.ts'));
        closed.push(entry('c.ts', 1));
        assert.equal(closed.pop(() => false)?.path, 'c.ts');
        assert.equal(closed.pop((candidate) => candidate.path === 'b.ts')?.path, 'a.ts');
        assert.equal(closed.pop(() => false), null);
    });

    it('moves a tab closed twice to the top, forgets and clears, and keeps only the last ones', () => {
        const closed = createClosedEditors(3);
        closed.push(entry('a.ts'), entry('b.ts'), entry('a.ts', 1));
        assert.equal(closed.size, 2);
        assert.deepEqual(closed.pop(() => false), entry('a.ts', 1));
        closed.push(entry('c.ts'), entry('d.ts'), entry('e.ts'));
        assert.equal(closed.size, 3);
        closed.forget('d.ts');
        assert.deepEqual([closed.pop(() => false)?.path, closed.pop(() => false)?.path, closed.pop(() => false)], ['e.ts', 'c.ts', null]);
        closed.push(entry('x.ts'));
        closed.clear();
        assert.equal(closed.size, 0);
    });
});

/** Every item of a template, depth first. */
function items(template: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
    return template.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])]);
}

function build(platform: string, toggles = { autoSave: true, wordWrap: false, minimap: true }): MenuItemConstructorOptions[] {
    return menuTemplate({
        platform,
        isDevelopment: false,
        toggles,
        command: (label: string, id: IdeCommand): MenuItemConstructorOptions => {
            const accelerator = menuKeybinding(id, platform) ?? MENU_SHOWN_KEYBINDINGS[id];
            return { label, id, ...(accelerator ? { accelerator } : {}) };
        },
        recent: [],
        help: [],
    });
}

function submenu(template: readonly MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions[] {
    const found = template.find((item) => item.label === label)?.submenu;
    assert.ok(Array.isArray(found), `no ${label} menu`);
    return found;
}

describe('application menu (CI9, CI10)', () => {
    it('lists the file basics and Auto Save as a checkbox that follows the setting', () => {
        const file = submenu(build('linux'), 'File');
        const labels = file.map((item) => item.label).filter(Boolean);
        for (const label of ['Save As...', 'Auto Save', 'Revert File', 'Reopen Closed Editor', 'Close Folder']) {
            assert.ok(labels.includes(label), `File has no ${label}`);
        }
        const autoSave = file.find((item) => item.label === 'Auto Save');
        assert.equal(autoSave?.type, 'checkbox');
        assert.equal(autoSave?.checked, true);
        assert.equal(submenu(build('linux', { autoSave: false, wordWrap: true, minimap: false }), 'File').find((item) => item.label === 'Auto Save')?.checked, false);
    });

    it('has Word Wrap and Minimap checkboxes in View', () => {
        const view = items(submenu(build('win32', { autoSave: false, wordWrap: true, minimap: false }), 'View'));
        assert.deepEqual(view.filter((item) => item.type === 'checkbox').map((item) => [item.label, item.checked]), [['Minimap', false], ['Word Wrap', true]]);
        assert.equal(view.find((item) => item.label === 'Word Wrap')?.accelerator, 'Alt+Z');
    });

    it('keeps the standard Edit roles and adds find, replace and the comment toggles', () => {
        for (const platform of ['linux', 'win32', 'darwin']) {
            const edit = submenu(build(platform), 'Edit');
            const roles = edit.flatMap((item) => (item.role ? [item.role] : []));
            for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) {
                assert.ok(roles.includes(role as never), `${platform}: Edit has no ${role}`);
            }
            if (platform === 'darwin') {
                assert.ok(roles.includes('pasteAndMatchStyle'));
                assert.ok(edit.some((item) => item.label === 'Speech'));
            }
            const labels = edit.map((item) => item.label).filter(Boolean);
            for (const label of ['Find', 'Replace', 'Find in Files', 'Toggle Line Comment', 'Toggle Block Comment']) {
                assert.ok(labels.includes(label), `${platform}: Edit has no ${label}`);
            }
        }
        // No Selection menu: the basics live in Edit.
        assert.equal(build('linux').some((item) => item.label === 'Selection'), false);
    });

    it('leaves Ctrl/Cmd+W to Close Editor: no other item takes it', () => {
        for (const platform of ['linux', 'win32', 'darwin']) {
            const all = items(build(platform));
            const taking = all.filter((item) => item.accelerator === 'CmdOrCtrl+W' || (item.role === 'close' && item.accelerator === undefined));
            assert.deepEqual(taking.map((item) => item.label ?? item.role), ['Close Editor'], platform);
        }
    });

    it('uses VS Code\'s keys on each OS', () => {
        const key = (platform: string, label: string): unknown => items(build(platform)).find((item) => item.label === label)?.accelerator;
        assert.equal(key('linux', 'Replace'), 'Ctrl+H');
        assert.equal(key('win32', 'Replace'), 'Ctrl+H');
        assert.equal(key('darwin', 'Replace'), 'Cmd+Alt+F');
        assert.equal(key('win32', 'Toggle Block Comment'), 'Shift+Alt+A');
        assert.equal(key('darwin', 'Toggle Block Comment'), 'Shift+Alt+A');
        assert.equal(key('linux', 'Toggle Block Comment'), 'Ctrl+Shift+A');
        for (const platform of ['linux', 'win32', 'darwin']) {
            assert.equal(key(platform, 'Reopen Closed Editor'), 'CmdOrCtrl+Shift+T');
            assert.equal(key(platform, 'Save As...'), 'CmdOrCtrl+Shift+S');
            assert.equal(key(platform, 'Word Wrap'), 'Alt+Z');
            assert.equal(key(platform, 'Find'), 'CmdOrCtrl+F');
            assert.equal(key(platform, 'Toggle Line Comment'), 'CmdOrCtrl+/');
        }
    });

    it('sends only commands the renderer accepts, and the palette has each of them with the same key', () => {
        const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;
        for (const platform of ['linux', 'win32', 'darwin']) {
            const registry = createCommandRegistry(() => undefined, platform);
            for (const command of workbenchCommands(targets, platform)) {
                registry.register(command);
            }
            for (const item of items(build(platform))) {
                const id = item.id;
                if (id === undefined) {
                    continue;
                }
                assert.ok((IDE_COMMANDS as readonly string[]).includes(id), `${id} is not an IDE command`);
                assert.ok(registry.get(id), `${id} is not in the palette`);
                if (Object.hasOwn(MENU_KEYBINDINGS, id)) {
                    assert.equal(registry.get(id)?.keybinding, menuKeybinding(id, platform), `${platform}: ${id}`);
                } else if (Object.hasOwn(MENU_SHOWN_KEYBINDINGS, id)) {
                    // Shown in the menu, run by the workbench's own handler.
                    assert.equal(registry.get(id)?.keybinding, MENU_SHOWN_KEYBINDINGS[id], `${platform}: ${id}`);
                    assert.notEqual(registry.get(id)?.keybindingSource, 'menu', id);
                }
            }
            for (const id of Object.keys(MENU_KEYBINDINGS)) {
                assert.equal(registry.get(id)?.keybindingSource, 'menu', id);
            }
        }
    });

    it('names the palette commands as the stories say', () => {
        const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;
        const titles = new Map(workbenchCommands(targets).map((command) => [command.id, `${command.category}: ${command.title}`]));
        assert.equal(titles.get('file.toggleAutoSave'), 'File: Toggle Auto Save');
        assert.equal(titles.get('editor.reopenClosed'), 'View: Reopen Closed Editor');
        assert.equal(titles.get('editor.toggleWordWrap'), 'View: Toggle Word Wrap');
        assert.equal(titles.get('editor.toggleMinimap'), 'View: Toggle Minimap');
        assert.equal(titles.get('workspace.closeFolder'), 'File: Close Folder');
    });
});

describe('Save As (CI10, #402)', () => {
    let base: string;
    let root: string;
    let workspace: Workspace;

    before(async () => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-saveas-'));
        root = path.join(base, 'project');
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'old\n');
        workspace = await Workspace.open(root);
    });
    after(() => fs.rmSync(base, { recursive: true, force: true }));

    it('creates a new file inside the folder, or overwrites one the dialog confirmed', async () => {
        const created = await workspace.saveAs(path.join(root, 'src', 'b.ts'), 'new\n');
        assert.equal(created.path, 'src/b.ts');
        assert.equal(fs.readFileSync(path.join(root, 'src', 'b.ts'), 'utf8'), 'new\n');
        const replaced = await workspace.saveAs(path.join(root, 'src', 'a.ts'), 'replaced\n');
        assert.equal(replaced.path, 'src/a.ts');
        assert.equal(fs.readFileSync(path.join(root, 'src', 'a.ts'), 'utf8'), 'replaced\n');
    });

    it('refuses a path outside the folder, a missing parent folder and a relative path', async () => {
        await assert.rejects(workspace.saveAs(path.join(base, 'outside.ts'), 'x'), /inside the open folder/);
        await assert.rejects(workspace.saveAs(path.join(root, 'missing', 'c.ts'), 'x'));
        await assert.rejects(workspace.saveAs('src/c.ts', 'x'), /absolute path/);
        assert.equal(fs.existsSync(path.join(base, 'outside.ts')), false);
    });
});
