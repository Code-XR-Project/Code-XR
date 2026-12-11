// #535 (O32): keyboard completeness and the accessibility probe of the smoke run:
// the tab-list keys (Settings scopes, terminal tabs, panel views), Notifications:
// Focus Latest and its key, editor.accessibilitySupport, and the audit rules.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { tablistKeyTarget, tablistTabStop } from '../src/renderer/tablistKeyModel.ts';
import { auditA11y, hasAccessibleName, isInteractive, type A11yElement, type A11ySnapshot } from '../src/shared/a11yAudit.ts';
import { accessibilityModes, ACCESSIBILITY_SUPPORT_SETTING, settingDefinition, validSettingValue } from '../src/shared/settings.ts';
import { SETTINGS_ES } from '../src/shared/i18n/settings.es.ts';
import { defaultKeybindings, keyOwner } from '../src/shared/defaultKeybindings.ts';
import { canonicalKeybinding } from '../src/shared/keybindings.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import { A11Y_PROBE, evaluateSmoke } from '../src/main/smoke.ts';

describe('tablistKeyTarget', () => {
    it('moves with Right/Left, wrapping around, and jumps with Home/End', () => {
        assert.equal(tablistKeyTarget('ArrowRight', 3, 0), 1);
        assert.equal(tablistKeyTarget('ArrowRight', 3, 2), 0);
        assert.equal(tablistKeyTarget('ArrowLeft', 3, 0), 2);
        assert.equal(tablistKeyTarget('Home', 3, 2), 0);
        assert.equal(tablistKeyTarget('End', 3, 0), 2);
    });

    it('skips a disabled tab and does nothing where the move would stay put', () => {
        // Settings without a folder: the Folder tab is disabled.
        assert.equal(tablistKeyTarget('ArrowRight', 2, 0, [false, true]), null);
        assert.equal(tablistKeyTarget('End', 2, 0, [false, true]), null);
        assert.equal(tablistKeyTarget('ArrowRight', 3, 0, [false, true, false]), 2);
        assert.equal(tablistKeyTarget('Home', 3, 0), null);
        assert.equal(tablistKeyTarget('ArrowRight', 1, 0), null);
        assert.equal(tablistKeyTarget('ArrowRight', 0, -1), null);
    });

    it('leaves other keys to the view, and starts from an end without a current tab', () => {
        assert.equal(tablistKeyTarget('ArrowDown', 3, 0), null);
        assert.equal(tablistKeyTarget('Enter', 3, 0), null);
        assert.equal(tablistKeyTarget('ArrowRight', 3, -1), 0);
        assert.equal(tablistKeyTarget('ArrowLeft', 3, -1), 2);
    });

    it('keeps one Tab stop: the selected tab, else the first one that can be focused', () => {
        assert.equal(tablistTabStop(2, 1), 1);
        assert.equal(tablistTabStop(2, 1, [false, true]), 0);
        assert.equal(tablistTabStop(2, -1), 0);
        assert.equal(tablistTabStop(2, 0, [true, true]), -1);
        assert.equal(tablistTabStop(0, 0), -1);
    });

    it('is what the Settings scopes, the terminal tabs and the panel views use', () => {
        for (const file of ['src/renderer/settings/settingsEditor.ts', 'src/renderer/terminal/terminalPanel.ts', 'src/renderer/panel/panelHost.ts']) {
            assert.match(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /tablistKeyTarget\(/, file);
        }
    });
});

describe('Notifications: Focus Latest', () => {
    const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;

    it('is a command with a key on every OS that no other command has', () => {
        const command = workbenchCommands(targets).find((entry) => entry.id === 'notifications.focusLatest');
        assert.ok(command);
        assert.equal(command.title, 'Focus Latest');
        assert.equal(command.category, 'Notifications');
        assert.equal(keyOwner('notifications.focusLatest'), 'workbench');
        for (const platform of ['linux', 'win32', 'darwin']) {
            const [key] = defaultKeybindings('notifications.focusLatest', platform);
            assert.ok(key, platform);
            assert.equal(canonicalKeybinding(key, platform)?.includes(' '), true, `${platform}: a chord`);
        }
    });
});

describe('editor.accessibilitySupport', () => {
    it('is an auto/on/off setting, auto by default, with its Spanish text', () => {
        const setting = settingDefinition(ACCESSIBILITY_SUPPORT_SETTING);
        assert.ok(setting && setting.type === 'enum');
        assert.deepEqual(setting.options, ['auto', 'on', 'off']);
        assert.equal(setting.default, 'auto');
        assert.equal(validSettingValue(ACCESSIBILITY_SUPPORT_SETTING, 'maybe'), undefined);
        assert.ok(SETTINGS_ES[ACCESSIBILITY_SUPPORT_SETTING]);
    });

    it('passes the value to Monaco and turns xterm\'s screen-reader mode on only with "on"', () => {
        assert.deepEqual(accessibilityModes('on'), { monaco: 'on', terminalScreenReader: true });
        assert.deepEqual(accessibilityModes('off'), { monaco: 'off', terminalScreenReader: false });
        assert.deepEqual(accessibilityModes('auto'), { monaco: 'auto', terminalScreenReader: false });
        assert.deepEqual(accessibilityModes(undefined), { monaco: 'auto', terminalScreenReader: false });
    });
});

describe('the accessibility audit (smoke run)', () => {
    const clean: A11ySnapshot = {
        elements: [
            { tag: 'button', ariaLabel: 'Explorer', text: '' },
            { tag: 'button', text: 'Open Folder' },
            { tag: 'div', role: 'treeitem', text: 'src' },
            { tag: 'input', type: 'search', ariaLabel: 'Search settings' },
            { tag: 'input', type: 'checkbox', labelText: 'Minimap' },
            { tag: 'button', title: 'Close' },
            { tag: 'div', role: 'tab', labelledByText: 'package.json' },
        ],
        ids: ['outline-body', 'setting-editor-fontSize'],
        groups: [{ role: 'tablist', where: 'Open editors', itemTabIndexes: [-1, 0, -1] }, { role: 'tree', itemTabIndexes: [0, -1] }],
    };

    it('passes a page with names, unique ids and one Tab stop per list', () => {
        assert.deepEqual(auditA11y(clean), []);
    });

    it('finds an icon-only button, an unlabelled field and an option without text', () => {
        const failures = auditA11y({
            ...clean,
            elements: [
                { tag: 'button', text: '  ', where: 'outline-sort' },
                { tag: 'input', type: 'text', where: 'agents-url' },
                { tag: 'li', role: 'option', text: '' },
            ],
        });
        assert.equal(failures.length, 1);
        assert.match(failures[0] ?? '', /without an accessible name: button \(outline-sort\), input\[type=text\] \(agents-url\), li\[role=option\]/);
    });

    it('does not name a field by its content, but does name an input button by its value', () => {
        const select: A11yElement = { tag: 'select', text: 'OnOff' };
        assert.equal(hasAccessibleName(select), false);
        assert.equal(hasAccessibleName({ tag: 'textarea', text: 'typed' }), false);
        assert.equal(hasAccessibleName({ tag: 'input', type: 'submit', value: 'Send' }), true);
        assert.equal(isInteractive({ tag: 'input', type: 'hidden' }), false);
        assert.equal(isInteractive({ tag: 'span' }), false);
        assert.equal(isInteractive({ tag: 'li', role: 'menuitem' }), true);
    });

    it('finds duplicate ids and a tab list with two Tab stops', () => {
        const failures = auditA11y({
            elements: [],
            ids: ['chat-mention', 'chat-mention', 'a', ''],
            groups: [{ role: 'tablist', where: 'Settings scope', itemTabIndexes: [0, 0] }],
        });
        assert.deepEqual(failures, [
            'duplicate ids: chat-mention (x2)',
            'a tablist (Settings scope) has 2 items with tabindex=0 (one Tab stop expected)',
        ]);
    });

    it('runs in the page as one expression, and fails the smoke run with what it found', () => {
        // Compiled, not run: it needs a page.
        assert.doesNotThrow(() => new Script(A11Y_PROBE));
        assert.match(A11Y_PROBE, /\[role=\\"treeitem\\"\]/);
        const failed = evaluateSmoke(null, true, 'linux', null, ['duplicate ids: a (x2)']);
        assert.ok(failed.failures.includes('accessibility: duplicate ids: a (x2)'));
        assert.ok(evaluateSmoke(null, true, 'linux', null, null).failures.includes('accessibility probe did not run'));
    });
});
