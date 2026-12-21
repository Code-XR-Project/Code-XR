// #765 in the Code-XR IDE: Keyboard Shortcuts as a full editor tab, beside
// the Settings tab (#711). Ctrl/Cmd+K Ctrl/Cmd+S opens it with the search
// focused; the table shows each command (title and ID), its keys as key caps,
// the context and the source; the columns sort; Record Keys searches by the
// pressed chord; the Modified and Conflicts chips filter; a key is changed in
// place (Escape cancels, Enter saves, the commands losing it are named), and
// reset takes it back. The table is driven with the keyboard alone. The tab
// comes back after a restart. Screenshots in dark and light, 1600 and 900 px.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, xkey } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';

const USER_SETTINGS = { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };
const EDITOR = '[data-testid="keybindings-editor"]';

/** Types into the search as a person does (the input event the view listens to). */
function search(text) {
    const input = document.querySelector('[data-testid="keybindings-editor"] [data-testid="keybindings-filter"]');
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}

/** The shown rows: command, keys (as their caps name them), source. */
function rows() {
    return [...document.querySelectorAll('[data-testid="keybindings-editor"] [data-testid="keybinding-row"]')].map((row) => ({
        id: row.dataset.command,
        keys: [...row.querySelectorAll('[data-testid="keybinding-key"] .kb-caps')].map((node) => node.getAttribute('aria-label')),
        caps: row.querySelectorAll('[data-testid="keybinding-key"] kbd.ui-kbd').length,
        source: row.querySelector('.kb-source')?.textContent ?? '',
        modified: row.classList.contains('is-modified'),
    }));
}

export default {
    id: 'ide-keybindings-editor',
    title: 'IDE: Keyboard Shortcuts in an editor tab: key caps, sort, Record Keys search, Modified and Conflicts filters, edit in place, keyboard only, restored on restart, narrow and wide, dark and light',
    layer: 'ide',
    issues: [765],
    manual: [
        { name: 'The Keyboard Shortcuts tab reads as a professional table in both themes (key caps, hierarchy, spacing)', why: 'a judgement of look; the run checks the behaviour and takes the screenshots' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        for (const theme of ['dark', 'light']) {
            const settings = { ...USER_SETTINGS, 'workbench.colorTheme': theme };
            let session = await launchIsolated({ settings });
            let ide = session.ide;
            try {
                await ide.trustFolder().catch(() => undefined);
                await closeToasts(ide).catch(() => undefined);
                await setWindowSize(ide, 1600, 1000).catch(() => undefined);
                // The live-analysis dock comes back once the analysis is ready: the tab at its full width.
                // Hiding it moves the focus, which ends a recording: done before one starts.
                const hideDock = async () => {
                    await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                    await closeToasts(ide).catch(() => undefined);
                };
                const shot = async (name, caption, { keepFocus = false } = {}) => {
                    if (!keepFocus) { await hideDock(); }
                    await sleep(500);
                    await evidence.shot(ide.page(), `${theme}-${name}`, `${caption} (${theme})`);
                };

                await evidence.check(`[${theme}] Ctrl+K Ctrl+S opens Keyboard Shortcuts as an editor tab, with the search focused and the keys as key caps`, async () => {
                    // The chord through WebDriver: a real X Ctrl+S is taken by the native menu's Save accelerator first.
                    await ide.keys('Control', 'k');
                    await ide.keys('Control', 's');
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="keybindings-editor"]')?.offsetParent), { timeout: 20000, what: 'the Keyboard Shortcuts tab' });
                    await sleep(300);
                    const list = await ide.exec(rows);
                    const page = await ide.exec(() => ({
                        tab: [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].some((tab) => /Keyboard Shortcuts/.test(tab.textContent)),
                        pane: Boolean(document.querySelector('[data-testid="keybindings-view"]')),
                        searchFocused: document.activeElement?.matches('[data-testid="keybindings-filter"]'),
                        headers: [...document.querySelectorAll('[data-testid="keybindings-editor"] thead th')].map((th) => th.textContent.trim()),
                        count: document.querySelector('[data-testid="keybindings-count"]')?.textContent,
                    }));
                    const state = { ...page, rows: list.length, palette: list.find((row) => row.id === 'workbench.commandPalette'), zen: list.find((row) => row.id === 'view.toggleZenMode') };
                    assert.equal(state.tab, true, 'a Keyboard Shortcuts tab in the tab strip');
                    assert.ok(state.rows > 100, `rows: ${state.rows}`);
                    assert.deepEqual(state.palette?.keys, ['Ctrl+Shift+P', 'F1']);
                    assert.equal(state.palette?.caps, 4, 'Ctrl, Shift, P and F1 as key caps');
                    assert.deepEqual(state.zen?.keys, ['Ctrl+K Z']);
                    assert.equal(state.pane, false, 'no side-bar pane any more');
                    assert.equal(state.searchFocused, true, 'the search has the focus');
                    assert.deepEqual(state.headers, ['Command', 'Keybinding', 'When', 'Source', 'Actions']);
                    return state;
                });
                await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                await closeToasts(ide).catch(() => undefined);
                await shot('wide', 'The Keyboard Shortcuts tab in a 1600 px window');

                await evidence.check(`[${theme}] The search finds by name, ID, key and context`, async () => {
                    const found = {};
                    for (const text of ['zen mode', 'workbench.commandPalette', 'ctrl+shift+p', 'terminalFocus']) {
                        await ide.exec(search, text);
                        await sleep(150);
                        found[text] = (await ide.exec(rows)).map((row) => row.id);
                    }
                    assert.deepEqual(found['zen mode'], ['view.toggleZenMode']);
                    assert.deepEqual(found['workbench.commandPalette'], ['workbench.commandPalette']);
                    assert.ok(found['ctrl+shift+p'].includes('workbench.commandPalette'), found['ctrl+shift+p'].join(', '));
                    assert.ok(found.terminalFocus.includes('terminal.find'), found.terminalFocus.join(', '));
                    return found;
                });
                await ide.exec(search, 'find');
                await shot('search', 'Searching "find": the context of each key in the When column');

                await evidence.check(`[${theme}] Record Keys searches by the pressed chord; Escape stops it`, async () => {
                    await hideDock();
                    await ide.exec(search, '');
                    // Record Keys ends when the search loses the focus (a toast or the analysis ending can take it): armed again if so.
                    const arm = () => ide.exec(() => {
                        const toggle = document.querySelector('[data-testid="keybindings-record-search"]');
                        if (toggle?.getAttribute('aria-pressed') !== 'true') { toggle?.click(); }
                        document.querySelector('[data-testid="keybindings-filter"]')?.focus();
                    });
                    await arm();
                    await sleep(800);
                    await arm();
                    await sleep(200);
                    xkey(ide, 'ctrl+shift+p');
                    await sleep(400);
                    const page = await ide.exec(() => ({
                        pressed: document.querySelector('[data-testid="keybindings-record-search"]')?.getAttribute('aria-pressed'),
                        value: document.querySelector('[data-testid="keybindings-filter"]')?.value,
                        palette: Boolean(document.querySelector('[data-testid="quick-input-field"]')?.offsetParent),
                    }));
                    const state = { ...page, ids: (await ide.exec(rows)).map((row) => row.id) };
                    assert.equal(state.pressed, 'true');
                    assert.equal(state.value, 'Ctrl+Shift+P');
                    assert.deepEqual(state.ids, ['workbench.commandPalette']);
                    assert.equal(state.palette, false, 'the key was recorded, not run');
                    return state;
                });
                await shot('record-keys', 'Record Keys: the table filtered by the pressed Ctrl+Shift+P', { keepFocus: true });
                await evidence.check(`[${theme}] Escape ends Record Keys and brings every command back`, async () => {
                    xkey(ide, 'Escape');
                    await sleep(300);
                    const state = { pressed: await ide.exec(() => document.querySelector('[data-testid="keybindings-record-search"]')?.getAttribute('aria-pressed')), rows: (await ide.exec(rows)).length };
                    assert.equal(state.pressed, 'false');
                    assert.ok(state.rows > 100);
                    return state;
                });

                await evidence.check(`[${theme}] The Keybinding and Source columns sort, and say so`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] .kb-sort[data-sort="key"]')?.click());
                    await sleep(200);
                    const sorted = await ide.exec(rows);
                    const byKey = {
                        sort: await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] th.kb-col-key')?.getAttribute('aria-sort')),
                        firstKeyless: sorted.findIndex((row) => row.keys.length === 0),
                        lastKeyed: sorted.map((row) => row.keys.length > 0).lastIndexOf(true),
                    };
                    assert.equal(byKey.sort, 'ascending');
                    assert.ok(byKey.firstKeyless > byKey.lastKeyed, 'the commands without a key come last');
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] .kb-sort[data-sort="key"]')?.click());
                    const descending = await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] th.kb-col-key')?.getAttribute('aria-sort'));
                    assert.equal(descending, 'descending');
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] .kb-sort[data-sort="command"]')?.click());
                    return { byKey, descending };
                });

                await evidence.check(`[${theme}] Keyboard only: Down from the search reaches the rows, Enter records in place, the conflict is named, Escape cancels`, async () => {
                    await hideDock();
                    await ide.exec(search, 'toggle zen');
                    await sleep(200);
                    xkey(ide, 'Down');
                    await sleep(150);
                    const focused = await ide.exec(() => document.activeElement?.dataset.command);
                    assert.equal(focused, 'view.toggleZenMode');
                    xkey(ide, 'Return');
                    await ide.waitFor(() => document.activeElement?.matches('[data-testid="keybinding-recorder"]'), { timeout: 5000, what: 'the recorder focused' });
                    xkey(ide, 'ctrl+s');
                    await sleep(300);
                    const recording = await ide.exec(() => ({
                        value: document.querySelector('[data-testid="keybinding-recorder"]')?.value,
                        conflict: document.querySelector('[data-testid="keybinding-conflict"]')?.textContent,
                        caps: document.querySelectorAll('[data-testid="keybindings-editor"] .kb-recorder-caps kbd').length,
                    }));
                    assert.equal(recording.value, 'Ctrl+S');
                    assert.match(recording.conflict ?? '', /Save/);
                    assert.equal(recording.caps, 2);
                    return recording;
                });
                await shot('recording', 'Changing a key in place: Ctrl+S pressed, the command that holds it named', { keepFocus: true });
                await evidence.check(`[${theme}] Escape cancels: nothing stored, the row keeps its key and the focus`, async () => {
                    xkey(ide, 'Escape');
                    await sleep(300);
                    const page = await ide.exec(() => ({
                        recorder: Boolean(document.querySelector('[data-testid="keybinding-recorder"]')),
                        focused: document.activeElement?.dataset.command,
                    }));
                    const state = { ...page, zen: (await ide.exec(rows)).find((row) => row.id === 'view.toggleZenMode') };
                    const stored = await ide.exec(() => window.codexr.keybindings.get().then((report) => report.entries.length));
                    assert.equal(state.recorder, false);
                    assert.deepEqual(state.zen?.keys, ['Ctrl+K Z']);
                    assert.equal(state.focused, 'view.toggleZenMode');
                    assert.equal(stored, 0);
                    return { ...state, stored };
                });

                await evidence.check(`[${theme}] Enter saves a new key: the row is marked User, the Modified chip counts it and Toggle Breakpoint, which held F9`, async () => {
                    xkey(ide, 'Return');
                    await ide.waitFor(() => document.activeElement?.matches('[data-testid="keybinding-recorder"]'), { timeout: 5000, what: 'the recorder focused' });
                    xkey(ide, 'F9');
                    await sleep(150);
                    xkey(ide, 'Return');
                    await ide.waitFor(() => document.querySelector('[data-testid="keybindings-editor"] [data-command="view.toggleZenMode"]')?.classList.contains('is-modified'), { timeout: 10000, what: 'the row marked as changed' });
                    const all = await ide.exec(rows);
                    const state = {
                        zen: all.find((row) => row.id === 'view.toggleZenMode'),
                        chip: await ide.exec(() => document.querySelector('[data-testid="keybindings-modified-filter"] .se-chip-count')?.textContent),
                    };
                    const stored = await ide.exec(() => window.codexr.keybindings.get().then((report) => report.entries));
                    assert.deepEqual(state.zen?.keys, ['F9']);
                    assert.equal(state.zen?.source, 'User');
                    assert.equal(state.chip, '2', 'Zen Mode, and Toggle Breakpoint without its F9');
                    assert.ok(stored.some((entry) => entry.command === 'view.toggleZenMode' && /f9/i.test(entry.key ?? '')), JSON.stringify(stored));
                    return { ...state, stored };
                });
                await evidence.check(`[${theme}] The Modified chip keeps the changed command; Conflicts shows none, and says why`, async () => {
                    await ide.exec(search, '');
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-modified-filter"]')?.click());
                    await sleep(200);
                    const modified = (await ide.exec(rows)).map((row) => row.id);
                    assert.deepEqual([...modified].sort(), ['editor.debug.action.toggleBreakpoint', 'view.toggleZenMode']);
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-modified-filter"]')?.click());
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-conflicts-filter"]')?.click());
                    await sleep(200);
                    const conflicts = await ide.exec(() => ({
                        pressed: document.querySelector('[data-testid="keybindings-conflicts-filter"]')?.getAttribute('aria-pressed'),
                        empty: document.querySelector('[data-testid="keybindings-empty"]')?.hidden === false ? document.querySelector('[data-testid="keybindings-empty"]').textContent : null,
                    }));
                    assert.equal(conflicts.pressed, 'true');
                    assert.match(conflicts.empty ?? '', /share a key/);
                    return { modified, conflicts };
                });
                await shot('conflicts-empty', 'The Conflicts filter: no two commands share a key in the same context');
                await ide.exec(() => document.querySelector('[data-testid="keybindings-clear-search"]')?.click());
                await ide.exec(() => document.querySelector('[data-testid="keybindings-modified-filter"]')?.click());
                await sleep(200);
                await shot('modified', 'The Modified filter: the changed command, marked User, with its reset');

                await evidence.check(`[${theme}] Reset brings the built-in key back`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-editor"] [data-command="view.toggleZenMode"] [data-testid="keybinding-reset"]')?.click());
                    await ide.waitFor(() => !document.querySelector('[data-testid="keybindings-editor"] [data-command="view.toggleZenMode"]')?.classList.contains('is-modified'), { timeout: 10000, what: 'the row back to its default' });
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-modified-filter"][aria-pressed="true"]')?.click());
                    const all = await ide.exec(rows);
                    const zen = all.find((row) => row.id === 'view.toggleZenMode');
                    const breakpoint = all.find((row) => row.id === 'editor.debug.action.toggleBreakpoint');
                    assert.deepEqual(zen?.keys, ['Ctrl+K Z']);
                    assert.deepEqual(breakpoint?.keys, ['F9'], 'F9 goes back to Toggle Breakpoint');
                    return { zen, breakpoint };
                });

                await evidence.check(`[${theme}] The Settings tab links to Keyboard Shortcuts, and back`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-back"]')?.click());
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="settings-editor"]')?.offsetParent), { timeout: 10000, what: 'the Settings tab' });
                    await ide.exec(() => document.querySelector('[data-testid="settings-open-keybindings"]')?.click());
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="keybindings-editor"]')?.offsetParent), { timeout: 10000, what: 'the Keyboard Shortcuts tab again' });
                    return ide.exec(() => [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].map((tab) => tab.textContent.trim()));
                });

                await evidence.check(`[${theme}] The keybindings.json link opens the file in a tab`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="keybindings-open-json"]')?.click());
                    await ide.waitFor(() => [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].some((tab) => /keybindings\.json/.test(tab.textContent)), { timeout: 10000, what: 'the keybindings.json tab' });
                    // Back to the Keyboard Shortcuts tab.
                    await ide.keys('Control', 'k');
                    await ide.keys('Control', 's');
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="keybindings-editor"]')?.offsetParent), { timeout: 10000, what: 'the Keyboard Shortcuts tab' });
                    return true;
                });

                await evidence.check(`[${theme}] At 900 px each row becomes a block, without sideways scroll`, async () => {
                    const size = await setWindowSize(ide, 900, 900);
                    await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                    xkey(ide, 'ctrl+b');
                    await sleep(400);
                    const state = await ide.exec(() => {
                        const editor = document.querySelector('[data-testid="keybindings-editor"]');
                        const row = editor.querySelector('[data-testid="keybinding-row"]');
                        return { tab: editor.getBoundingClientRect().width, display: getComputedStyle(row).display, overflow: editor.scrollWidth > editor.clientWidth + 1 };
                    });
                    if (state.tab < 720) {
                        assert.equal(state.display, 'grid');
                    }
                    assert.equal(state.overflow, false, 'no sideways scroll');
                    return { ...size, ...state };
                });
                await ide.exec(search, 'editor');
                await closeToasts(ide).catch(() => undefined);
                await shot('narrow', 'The Keyboard Shortcuts tab in a 900 px window');
                await ide.exec(search, 'zzqx');
                await shot('empty', 'No result, with Clear search');
                await ide.exec(search, '');

                if (theme === 'dark') {
                    await evidence.check('The Keyboard Shortcuts tab comes back after a restart', async () => {
                        await sleep(1500);
                        await ide.close();
                        session = await launchIsolated({ settings, project: session.project, xdg: session.xdg });
                        ide = session.ide;
                        await ide.trustFolder().catch(() => undefined);
                        await ide.waitFor(() => [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].some((tab) => /Keyboard Shortcuts/.test(tab.textContent)), { timeout: 30000, what: 'the restored Keyboard Shortcuts tab' });
                        return ide.exec(() => [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].map((tab) => tab.textContent.trim()));
                    });
                }
            } finally {
                await ide.close().catch(() => undefined);
            }
        }
    },
};
