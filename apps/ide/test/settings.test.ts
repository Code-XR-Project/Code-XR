import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    COLOR_THEME_SETTING, cleanSettings, formatSettingsFile, isColorTheme, parseSettingsFile, resolveSettings, SETTINGS, settingOf, validSettingValue,
    type SettingDefinition,
} from '../src/shared/settings.ts';
import { fileStorage, FOLDER_SETTINGS_PATH, memoryStorage, SettingsService } from '../src/main/settings/settingsService.ts';
import { Workspace } from '../src/main/workspace/workspace.ts';
import {
    controlProblem, defaultAgentOptions, enumControl, highlightRanges, matchesFilter, parseControlValue, parseSettingsQuery, searchScore, settingCategories, settingRows, themeChoices,
} from '../src/renderer/settings/settingsModel.ts';
import { categoryIcon, categorySlug, orderCategories } from '../src/renderer/settings/settingsCategories.ts';
import { withHints } from '../src/renderer/settings/settingsHints.ts';
import { localizedSetting } from '../src/shared/i18n/settingsText.ts';

describe('settings schema (#18)', () => {
    it('has unique keys and defaults its own validator accepts', () => {
        assert.equal(new Set(SETTINGS.map((setting) => setting.key)).size, SETTINGS.length);
        for (const setting of SETTINGS) {
            assert.equal(validSettingValue(setting.key, setting.default), setting.default, setting.key);
        }
    });

    it('accepts only values of the right shape', () => {
        assert.equal(validSettingValue('editor.fontSize', 16), 16);
        assert.equal(validSettingValue('editor.fontSize', 16.5), undefined);
        assert.equal(validSettingValue('editor.fontSize', 500), undefined);
        assert.equal(validSettingValue('editor.fontSize', '16'), undefined);
        assert.equal(validSettingValue('editor.wordWrap', 'on'), 'on');
        assert.equal(validSettingValue('editor.wordWrap', 'sometimes'), undefined);
        assert.equal(validSettingValue('editor.minimap.enabled', 'false'), undefined);
        assert.equal(validSettingValue('editor.fontFamily', 'x'.repeat(301)), undefined);
        assert.equal(validSettingValue('no.such.setting', true), undefined);
        assert.deepEqual(cleanSettings({ 'editor.fontSize': 15, 'editor.wordWrap': 7, other: 1 }), { 'editor.fontSize': 15 });
        assert.deepEqual(cleanSettings([1, 2]), {});
    });

    it('resolves folder over user over default', () => {
        const snapshot = resolveSettings({ 'editor.fontSize': 15, 'editor.tabSize': 2 }, { 'editor.fontSize': 18 });
        assert.equal(settingOf<number>(snapshot, 'editor.fontSize'), 18);
        assert.equal(settingOf<number>(snapshot, 'editor.tabSize'), 2);
        assert.equal(settingOf<boolean>(snapshot, 'editor.minimap.enabled'), true);
    });

    it('reads files with comments and trailing commas, and says when it cannot', () => {
        const text = '{\n  // bigger\n  "editor.fontSize": 16, /* block */\n  "editor.fontFamily": "a // not a comment, }",\n}\n';
        assert.deepEqual(parseSettingsFile(text), { values: { 'editor.fontSize': 16, 'editor.fontFamily': 'a // not a comment, }' }, error: null });
        assert.deepEqual(parseSettingsFile('{ "editor.fontFamily": "a\\"//b", }').values, { 'editor.fontFamily': 'a"//b' });
        for (const comment of ['// why', '/* why */']) {
            assert.deepEqual(parseSettingsFile(`{\n  "editor.fontSize": 16, ${comment}\n}\n`), { values: { 'editor.fontSize': 16 }, error: null }, 'a comment after the last comma (IDE-B2)');
        }
        assert.notEqual(parseSettingsFile('{ nope').error, null);
        assert.deepEqual(parseSettingsFile('   ').values, {});
        assert.equal(formatSettingsFile({ b: 1, a: true }), '{\n    "a": true,\n    "b": 1\n}\n');
    });
});

describe('SettingsService (#18)', () => {
    let root = '';
    before(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-settings-'));
    });
    after(() => fs.rmSync(root, { recursive: true, force: true }));

    it('stores user values, keeps unknown keys and refuses bad values', async () => {
        const storage = memoryStorage();
        await storage.write('{ "future.setting": 1 }');
        const service = new SettingsService(storage);
        const report = await service.update(null, 'user', 'editor.fontSize', 17);
        assert.equal(report.effective['editor.fontSize'], 17);
        assert.equal(report.folder, null);
        assert.deepEqual(JSON.parse((await storage.read()) ?? ''), { 'editor.fontSize': 17, 'future.setting': 1 });
        await assert.rejects(service.update(null, 'user', 'editor.fontSize', 'big'));
        await assert.rejects(service.update(null, 'user', 'no.such', 1));
        await assert.rejects(service.update(null, 'elsewhere', 'editor.fontSize', 12));
        await assert.rejects(service.update(null, 'folder', 'editor.fontSize', 12));
        const removed = await service.update(null, 'user', 'editor.fontSize', null);
        assert.equal(removed.effective['editor.fontSize'], 13);
    });

    it('writes the folder file inside the folder and lets it win', async () => {
        const workspace = await Workspace.open(root);
        const service = new SettingsService(memoryStorage());
        await service.update(workspace, 'user', 'editor.tabSize', 8);
        const report = await service.update(workspace, 'folder', 'editor.tabSize', 2);
        assert.equal(report.effective['editor.tabSize'], 2);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.codexr', 'settings.json'), 'utf8')), { 'editor.tabSize': 2 });
        assert.equal(await service.ensureFolderFile(workspace), FOLDER_SETTINGS_PATH);
    });

    it('reports an unreadable folder file and does not overwrite it', async () => {
        const workspace = await Workspace.open(root);
        fs.writeFileSync(path.join(root, '.codexr', 'settings.json'), '{ broken');
        const service = new SettingsService(memoryStorage());
        const report = await service.snapshot(workspace);
        assert.equal(report.errors.length, 1);
        assert.equal(report.effective['editor.tabSize'], 4);
        await assert.rejects(service.update(workspace, 'folder', 'editor.tabSize', 2));
        assert.equal(fs.readFileSync(path.join(root, '.codexr', 'settings.json'), 'utf8'), '{ broken');
    });

    it('keeps both of two folder settings changed at once', async () => {
        const folder = path.join(root, 'two-at-once');
        fs.mkdirSync(folder);
        const workspace = await Workspace.open(folder);
        const service = new SettingsService(memoryStorage());
        await Promise.all([service.update(workspace, 'folder', 'editor.tabSize', 2), service.update(workspace, 'folder', 'editor.fontSize', 17)]);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, '.codexr', 'settings.json'), 'utf8')), { 'editor.tabSize': 2, 'editor.fontSize': 17 });
    });

    it('does not take a file that cannot be read for an empty one', async () => {
        // A folder in the file's place: it is there and reading it fails, as a file held by another program does.
        const file = path.join(root, 'held.json');
        fs.mkdirSync(file);
        const service = new SettingsService(fileStorage(file));
        assert.match((await service.snapshot(null)).errors[0] ?? '', /could not be read/);
        await assert.rejects(service.update(null, 'user', 'editor.fontSize', 17), /was not changed/);
        assert.deepEqual((await new SettingsService(fileStorage(path.join(root, 'none.json'))).snapshot(null)).errors, []);
    });

    it('refuses to write over a malformed user file and leaves it untouched (O2, #504)', async () => {
        const malformed = '{ "a": 1 "b": 2 }';
        const storage = memoryStorage(malformed);
        const service = new SettingsService(storage);
        await assert.rejects(service.update(null, 'user', 'editor.fontSize', 17), /not changed.*could not be read.*Fix settings\.json/s);
        assert.equal(await storage.read(), malformed);
        // Fixed outside the IDE: the next change goes through, from the fixed file.
        await storage.write('{ "a": 1, "b": 2 }');
        const report = await service.update(null, 'user', 'editor.fontSize', 17);
        assert.deepEqual(report.errors, []);
        assert.deepEqual(JSON.parse((await storage.read()) ?? ''), { a: 1, b: 2, 'editor.fontSize': 17 });
    });

    it('changes a file whose last comma has a comment after it, keeping the rest (IDE-B2)', async () => {
        const storage = memoryStorage('{\n  "editor.tabSize": 8,\n  "future.setting": true, // mine\n}\n');
        await new SettingsService(storage).update(null, 'user', 'editor.fontSize', 17);
        assert.deepEqual(JSON.parse((await storage.read()) ?? ''), { 'editor.tabSize': 8, 'future.setting': true, 'editor.fontSize': 17 });
    });

    it('starts each user change from the file on disk, keeping outside edits (O2, #504)', async () => {
        const storage = memoryStorage('{ "editor.tabSize": 8 }');
        const service = new SettingsService(storage);
        await service.snapshot(null);
        await storage.write('{ "editor.tabSize": 8, "future.setting": true }');
        await Promise.all([service.update(null, 'user', 'editor.fontSize', 17), service.update(null, 'user', 'editor.wordWrap', 'on')]);
        assert.deepEqual(JSON.parse((await storage.read()) ?? ''), { 'editor.tabSize': 8, 'future.setting': true, 'editor.fontSize': 17, 'editor.wordWrap': 'on' });
        // A malformed file written meanwhile is never overwritten, even though the service read a good one before.
        await storage.write('{ broken');
        await assert.rejects(service.update(null, 'user', 'editor.fontSize', 12));
        assert.equal(await storage.read(), '{ broken');
    });
});

describe('Settings view rows (#18)', () => {
    const snapshot = resolveSettings({ 'editor.fontSize': 15 }, { 'editor.tabSize': 2 });

    it('marks what each scope sets and explains what wins', () => {
        const user = settingRows(snapshot, 'user', '').flatMap((group) => group.rows);
        const fontSize = user.find((row) => row.setting.key === 'editor.fontSize');
        const tabSize = user.find((row) => row.setting.key === 'editor.tabSize');
        assert.deepEqual([fontSize?.value, fontSize?.modified, fontSize?.note], [15, true, null]);
        assert.equal(tabSize?.modified, false);
        assert.match(tabSize?.note ?? '', /folder sets its own value/);
        const folder = settingRows(snapshot, 'folder', '').flatMap((group) => group.rows);
        const inherited = folder.find((row) => row.setting.key === 'editor.fontSize');
        assert.deepEqual([inherited?.value, inherited?.modified], [15, false]);
        assert.match(inherited?.note ?? '', /user setting applies/);
    });

    it('filters on every word and groups by category', () => {
        const groups = settingRows(snapshot, 'user', 'font size');
        assert.deepEqual(groups.map((group) => group.category), ['Appearance', 'Editor', 'Chat', 'Terminal']);
        assert.equal(matchesFilter(SETTINGS[0] ?? SETTINGS[1]!, 'zzz'), false);
    });

    it('turns control text into a typed value', () => {
        const fontSize = SETTINGS.find((setting) => setting.key === 'editor.fontSize')!;
        assert.equal(parseControlValue(fontSize, '14'), 14);
        assert.equal(parseControlValue(fontSize, '14.5'), null);
        assert.equal(parseControlValue(fontSize, ''), null);
        assert.equal(parseControlValue(fontSize, '99'), null);
    });
});

describe('the colour theme setting (#171)', () => {
    it('is the user\'s alone: a folder value is ignored and cannot be written', async () => {
        const snapshot = resolveSettings({ [COLOR_THEME_SETTING]: 'light' }, { [COLOR_THEME_SETTING]: 'dark' });
        assert.equal(snapshot.effective[COLOR_THEME_SETTING], 'light');
        assert.equal(resolveSettings({}, null).effective[COLOR_THEME_SETTING], 'system');
        assert.equal(validSettingValue(COLOR_THEME_SETTING, 'solarized'), undefined);
        assert.equal(isColorTheme('dark'), true);
        assert.equal(isColorTheme('Dark'), false);
        const service = new SettingsService(memoryStorage());
        await assert.rejects(service.update(null, 'folder', COLOR_THEME_SETTING, 'dark'), /only be set for the user/);
        assert.equal((await service.update(null, 'user', COLOR_THEME_SETTING, 'dark')).effective[COLOR_THEME_SETTING], 'dark');
    });

    it('shows read-only on the Folder tab and lists the picker\'s choices', () => {
        const snapshot = resolveSettings({ [COLOR_THEME_SETTING]: 'light' }, { [COLOR_THEME_SETTING]: 'dark' });
        const folderRow = settingRows(snapshot, 'folder', 'theme').flatMap((group) => group.rows).find((row) => row.setting.key === COLOR_THEME_SETTING);
        assert.deepEqual([folderRow?.value, folderRow?.modified, folderRow?.readOnly], ['light', false, true]);
        assert.match(folderRow?.note ?? '', /every window/);
        const userRow = settingRows(snapshot, 'user', 'theme').flatMap((group) => group.rows).find((row) => row.setting.key === COLOR_THEME_SETTING);
        assert.deepEqual([userRow?.value, userRow?.modified, userRow?.readOnly, userRow?.note], ['light', true, false, null]);
        assert.deepEqual(themeChoices('dark').map((choice) => [choice.id, choice.description ?? '']), [['system', ''], ['dark', 'current'], ['light', '']]);
    });
});

describe('the Settings editor (#711)', () => {
    const snapshot = resolveSettings({ 'editor.fontSize': 15, 'files.autoSave': 'off' }, { 'editor.tabSize': 2 });
    const keys = (groups: ReturnType<typeof settingRows>): string[] => groups.flatMap((group) => group.rows.map((row) => row.setting.key));

    it('keeps the keyboard focus on Reset and the typing of a field across a redraw (review of #760)', () => {
        const source = fs.readFileSync(new URL('../src/renderer/settings/settingsEditor.ts', import.meta.url), 'utf8');
        assert.match(source, /id: domId\(setting\.key, '-reset'\)/, 'Reset has a stable id');
        assert.match(source, /focused\.endsWith\('-reset'\)/, 'a Reset gone hidden hands the focus to its control');
        assert.match(source, /const draft = /, 'the focused field keeps its draft');
    });

    it('orders the categories as the navigation does, unknown ones last', () => {
        assert.deepEqual(orderCategories(['Run', 'Mystery', 'Editor', 'Appearance', 'Workbench', 'Editor']), ['Appearance', 'Workbench', 'Editor', 'Run', 'Mystery']);
        assert.equal(categorySlug('XR Scene'), 'xr-scene');
        assert.notEqual(categoryIcon('Editor'), categoryIcon('Nothing known'));
        const ids = settingRows(snapshot, 'user', '').map((group) => group.id);
        assert.deepEqual(ids, orderCategories(ids));
        assert.ok(ids.indexOf('Workbench') < ids.indexOf('Editor') && ids.indexOf('Editor') < ids.indexOf('Application'));
    });

    it('counts what each scope changes, per category', () => {
        const user = settingCategories(snapshot, 'user');
        assert.equal(user.find((category) => category.id === 'Editor')?.modified, 1);
        assert.equal(user.find((category) => category.id === 'Files')?.modified, 1);
        assert.equal(user.find((category) => category.id === 'Git')?.modified, 0);
        // #1113: the Team settings are hidden while Code Forecast is paused.
        assert.equal(user.reduce((sum, category) => sum + category.total, 0), SETTINGS.filter((setting) => setting.category !== 'Team').length);
        const folder = settingCategories(snapshot, 'folder');
        assert.deepEqual(folder.filter((category) => category.modified > 0).map((category) => category.id), ['Editor']);
    });

    it('filters to the modified ones with the chip or with @modified', () => {
        assert.deepEqual(keys(settingRows(snapshot, 'user', '', { modifiedOnly: true })), ['editor.fontSize', 'files.autoSave']);
        assert.deepEqual(keys(settingRows(snapshot, 'user', '@modified')), ['editor.fontSize', 'files.autoSave']);
        assert.deepEqual(keys(settingRows(snapshot, 'user', '@modified save')), ['files.autoSave']);
        assert.deepEqual(keys(settingRows(snapshot, 'folder', '', { modifiedOnly: true })), ['editor.tabSize']);
        assert.deepEqual(parseSettingsQuery('  Font  @MODIFIED size '), { terms: ['font', 'size'], modifiedOnly: true });
    });

    it('finds settings by keyword, key, option label and category, best match first', () => {
        assert.ok(keys(settingRows(snapshot, 'user', 'indentation')).includes('editor.tabSize'), 'a keyword');
        assert.ok(keys(settingRows(snapshot, 'user', 'stickyScroll')).includes('editor.stickyScroll.enabled'), 'the key');
        assert.ok(keys(settingRows(snapshot, 'user', 'relative to the cursor')).includes('editor.lineNumbers'), 'an option label');
        assert.ok(keys(settingRows(snapshot, 'user', 'breadcrumbs')).includes('breadcrumbs.enabled'), 'the category');
        // A title match ranks over a description match in the same category.
        const editor = settingRows(snapshot, 'user', 'minimap').find((group) => group.id === 'Editor');
        assert.equal(editor?.rows[0]?.setting.key, 'editor.minimap.enabled');
        const tab = settingRows(snapshot, 'user', 'tab').find((group) => group.id === 'Editor');
        assert.equal(tab?.rows[0]?.setting.key, 'editor.tabSize');
        assert.deepEqual(settingRows(snapshot, 'user', 'zzqx'), []);
    });

    it('matches the English text in another display language', () => {
        const fontSize = SETTINGS.find((setting) => setting.key === 'editor.fontSize')!;
        const spanish = localizedSetting(fontSize, 'es');
        assert.notEqual(spanish.title, fontSize.title);
        assert.ok(searchScore(spanish, ['font'], fontSize) > 0);
        assert.ok(searchScore(spanish, ['fuente'], fontSize) > 0);
        assert.equal(searchScore(spanish, ['font', 'nothing'], fontSize), 0);
    });

    it('marks every match, merged and in order', () => {
        assert.deepEqual(highlightRanges('Font Size of the font', ['font']), [[0, 4], [17, 21]]);
        assert.deepEqual(highlightRanges('Tab Size', ['tab', 'ab s']), [[0, 5]]);
        assert.deepEqual(highlightRanges('Minimap', []), []);
    });

    it('picks the control from the options, and the schema can say otherwise', () => {
        const byKey = (key: string) => withHints(SETTINGS.find((setting) => setting.key === key)!);
        assert.equal(enumControl(byKey('editor.lineNumbers')), 'select', 'a label longer than a segment');
        assert.equal(enumControl(byKey('outline.sortBy')), 'select');
        assert.equal(enumControl(byKey('editor.renderWhitespace')), 'select', 'five options');
        assert.equal(enumControl(byKey('agents.claude.remoteControl')), 'segmented');
        assert.equal(enumControl(byKey('workbench.colorTheme')), 'segmented', 'three short labels');
        const custom = { ...byKey('editor.renderWhitespace'), control: 'segmented' } as SettingDefinition;
        assert.equal(enumControl(custom), 'segmented');
        assert.equal(enumControl({ key: 'x', title: 'X', description: '', category: 'Editor', type: 'enum', options: ['a', 'b'], default: 'a' }), 'segmented');
    });

    it('fills in the hints the schema leaves out, and the schema wins', () => {
        const fontSize = withHints(SETTINGS.find((setting) => setting.key === 'editor.fontSize')!);
        assert.equal(fontSize.type === 'number' ? fontSize.unit : null, 'px');
        assert.ok(fontSize.keywords?.includes('zoom'));
        assert.equal(withHints(SETTINGS.find((setting) => setting.key === 'locale')!).requiresReload, true);
        const own = withHints({ key: 'editor.fontSize', title: 'F', description: '', category: 'Editor', type: 'number', min: 1, max: 2, default: 1, unit: 'pt', keywords: ['mine'] });
        assert.deepEqual([own.type === 'number' ? own.unit : null, own.keywords], ['pt', ['mine']]);
    });

    it('says what is wrong with a typed value', () => {
        const fontSize = SETTINGS.find((setting) => setting.key === 'editor.fontSize')!;
        assert.equal(controlProblem(fontSize, '14'), null);
        assert.match(controlProblem(fontSize, '14.5') ?? '', /whole number from 6 to 72/);
        assert.match(controlProblem(fontSize, '500') ?? '', /from 6 to 72/);
        assert.match(controlProblem(fontSize, 'abc') ?? '', /from 6 to 72/);
        const family = SETTINGS.find((setting) => setting.key === 'editor.fontFamily')!;
        assert.equal(controlProblem(family, 'x'.repeat(301)), 'Too long.');
    });
});

describe('the Default Agent list (#713, #711)', () => {
    const agents = [{ ref: 'acp:claude-code', name: 'Claude Code' }, { ref: 'acp:codex', name: 'Codex' }];

    it('offers Automatic and the agents, and picks the agent a name or an id names', () => {
        const empty = defaultAgentOptions(agents, '');
        assert.deepEqual(empty.options.map((option) => option.value), ['', 'acp:claude-code', 'acp:codex']);
        assert.equal(empty.selected, '');
        assert.equal(defaultAgentOptions(agents, 'Claude Code').selected, 'acp:claude-code');
        assert.equal(defaultAgentOptions(agents, 'codex').selected, 'acp:codex');
    });

    it('keeps a stored agent that is not installed as an option of its own', () => {
        const kept = defaultAgentOptions(agents, 'gemini-cli');
        assert.equal(kept.selected, 'gemini-cli');
        assert.match(kept.options.at(-1)?.label ?? '', /gemini-cli \(not installed\)/);
        assert.equal(kept.options.length, 4);
    });

    it('has the hints of the new preferences', () => {
        const accent = withHints(SETTINGS.find((setting) => setting.key === 'workbench.accentColor')!);
        assert.equal(enumControl(accent), 'segmented');
        assert.ok(accent.keywords?.includes('color'));
        const chat = withHints(SETTINGS.find((setting) => setting.key === 'chat.fontSize')!);
        assert.equal(chat.type === 'number' ? chat.unit : null, 'px');
        assert.ok(settingRows(resolveSettings({}, null), 'user', 'zoom').some((group) => group.rows.some((row) => row.setting.key === 'workbench.interfaceSize')));
    });
});
