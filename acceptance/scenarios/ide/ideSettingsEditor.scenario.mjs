// #711 in the Code-XR IDE: Settings as a full editor tab. The gear of the
// activity bar opens it; the categories on the left carry the counts of what
// the user changed; the search finds by title, key and keyword and marks the
// matches; the Modified chip keeps only what differs from the default; a
// switch changes a setting and the row's reset takes it back; Ctrl/Cmd+,
// focuses the search; a narrow window turns the categories into a strip.
// Screenshots in dark and light, at 1600 and 900 pixels wide.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, xkey } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';

const USER_SETTINGS = { 'editor.fontSize': 15, 'files.autoSave': 'off', 'editor.wordWrap': 'on', 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };

/** Types into the search as a person does (the input event the view listens to). */
function search(text) {
    const input = document.querySelector('[data-testid="settings-editor"] [data-testid="settings-filter"]');
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}

export default {
    id: 'ide-settings-editor',
    title: 'IDE: Settings in an editor tab: categories with counts, search with highlights, the Modified filter, switches and reset, narrow and wide, dark and light',
    layer: 'ide',
    issues: [711],
    manual: [
        { name: 'The Settings tab reads as a professional settings page in both themes (hierarchy, spacing, controls)', why: 'a judgement of look; the run checks the behaviour and takes the screenshots' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        for (const theme of ['dark', 'light']) {
            const { ide } = await launchIsolated({ settings: { ...USER_SETTINGS, 'workbench.colorTheme': theme } });
            try {
                await ide.trustFolder().catch(() => undefined);
                await closeToasts(ide).catch(() => undefined);
                await setWindowSize(ide, 1600, 1000).catch(() => undefined);
                const shot = async (name, caption) => {
                    await sleep(500);
                    await evidence.shot(ide.page(), `${theme}-${name}`, `${caption} (${theme})`);
                };

                await evidence.check(`[${theme}] The gear opens Settings as an editor tab, with every category and the user's changes counted`, async () => {
                    await ide.exec(() => document.querySelector('.activity-item[data-view="settings"]')?.click());
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="settings-editor"]')?.offsetParent), { timeout: 20000, what: 'the Settings tab' });
                    const state = await ide.exec(() => ({
                        tab: [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].some((tab) => /Settings/.test(tab.textContent)),
                        rows: document.querySelectorAll('[data-testid="settings-editor"] [data-testid="settings-row"]').length,
                        nav: [...document.querySelectorAll('[data-testid="settings-nav"] .se-nav-item')].map((item) => item.dataset.category),
                        editorCount: document.querySelector('[data-testid="settings-nav"] [data-category="Editor"] .se-nav-count')?.textContent,
                        modifiedRows: [...document.querySelectorAll('[data-testid="settings-editor"] .se-row.is-modified')].map((row) => row.dataset.key),
                        searchFocused: document.activeElement?.matches('[data-testid="settings-filter"]'),
                        scrollTop: document.querySelector('[data-testid="settings-editor"] .se-body')?.scrollTop,
                    }));
                    assert.equal(state.tab, true, 'a Settings tab in the tab strip');
                    assert.ok(state.rows > 20, `rows: ${state.rows}`);
                    assert.ok(state.nav.indexOf('Workbench') < state.nav.indexOf('Editor'), state.nav.join(', '));
                    assert.equal(state.editorCount, '2', 'Editor: font size and word wrap changed');
                    // The run's own user settings (theme, tour, animation) count too.
                    assert.deepEqual(state.modifiedRows.filter((key) => !key.startsWith('workbench.')).sort(), ['editor.fontSize', 'editor.wordWrap', 'files.autoSave']);
                    assert.equal(state.searchFocused, true, 'the search has the focus');
                    return state;
                });
                await shot('wide-dock', 'The Settings tab in a 1600 px window, beside the chats and the live-analysis dock');
                // The dock hidden: the tab at its full width.
                await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                await closeToasts(ide).catch(() => undefined);
                await shot('wide', 'The Settings tab in a 1600 px window, the dock hidden');

                await evidence.check(`[${theme}] The search finds by keyword, counts the results, marks the matches and lights the category`, async () => {
                    await ide.exec(search, 'indent');
                    await sleep(200);
                    const state = await ide.exec(() => ({
                        keys: [...document.querySelectorAll('[data-testid="settings-editor"] [data-testid="settings-row"]')].map((row) => row.dataset.key),
                        count: document.querySelector('[data-testid="settings-count"]')?.textContent,
                        marks: document.querySelectorAll('[data-testid="settings-editor"] mark').length,
                        crumbs: document.querySelectorAll('[data-testid="settings-editor"] .se-crumb').length,
                        nav: [...document.querySelectorAll('[data-testid="settings-nav"] .se-nav-item')].map((item) => item.dataset.category),
                    }));
                    assert.ok(state.keys.includes('editor.tabSize') && state.keys.includes('editor.detectIndentation'), state.keys.join(', '));
                    assert.match(state.count ?? '', new RegExp(`^${state.keys.length} settings?$`));
                    assert.ok(state.marks > 0, 'the matches are marked');
                    assert.equal(state.crumbs, state.keys.length, 'each result names its category');
                    assert.deepEqual(state.nav, ['Editor'], 'the navigation keeps the categories with results');
                    return state;
                });
                await ide.exec(search, 'font');
                await shot('search', 'Searching "font"');

                await evidence.check(`[${theme}] The Modified chip keeps only what differs from the default`, async () => {
                    await ide.exec(search, '');
                    await ide.exec(() => document.querySelector('[data-testid="settings-modified-filter"]')?.click());
                    await sleep(200);
                    const state = await ide.exec(() => ({
                        pressed: document.querySelector('[data-testid="settings-modified-filter"]')?.getAttribute('aria-pressed'),
                        keys: [...document.querySelectorAll('[data-testid="settings-editor"] [data-testid="settings-row"]')].map((row) => row.dataset.key),
                        allModified: [...document.querySelectorAll('[data-testid="settings-editor"] [data-testid="settings-row"]')].every((row) => row.classList.contains('is-modified')),
                    }));
                    assert.equal(state.pressed, 'true');
                    assert.deepEqual(state.keys.filter((key) => !key.startsWith('workbench.')).sort(), ['editor.fontSize', 'editor.wordWrap', 'files.autoSave']);
                    assert.equal(state.keys.length, 6, 'and the run\'s three workbench settings');
                    assert.equal(state.allModified, true);
                    return state;
                });
                await shot('modified', 'The Modified filter');
                await ide.exec(() => document.querySelector('[data-testid="settings-modified-filter"]')?.click());

                await evidence.check(`[${theme}] Ctrl+, (Preferences: Open Settings) brings the tab back with the search focused`, async () => {
                    await ide.exec(() => { document.activeElement?.blur(); document.querySelector('[data-testid="editor-tabs"] .editor-tab')?.focus(); });
                    xkey(ide, 'ctrl+comma');
                    await ide.waitFor(() => document.activeElement?.matches('[data-testid="settings-editor"] [data-testid="settings-filter"]'), { timeout: 10000, what: 'the search focused' });
                    return ide.exec(() => document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab').length);
                });

                await evidence.check(`[${theme}] A switch changes its setting, the row is marked, and its reset takes it back`, async () => {
                    const key = 'editor.minimap.enabled';
                    await ide.exec((k) => document.querySelector(`[data-testid="settings-editor"] input[role="switch"][data-key="${k}"]`)?.click(), key);
                    await ide.waitFor((k) => document.querySelector(`[data-testid="settings-editor"] [data-testid="settings-row"][data-key="${k}"]`)?.classList.contains('is-modified'), { args: [key], what: 'the row marked as modified' });
                    const stored = await ide.exec((k) => window.codexr.settings.get().then((report) => report.user[k]), key);
                    assert.equal(stored, false);
                    await ide.exec((k) => document.querySelector(`[data-testid="settings-editor"] [data-testid="settings-row"][data-key="${k}"] .settings-reset`)?.click(), key);
                    await ide.waitFor((k) => !document.querySelector(`[data-testid="settings-editor"] [data-testid="settings-row"][data-key="${k}"]`)?.classList.contains('is-modified'), { args: [key], what: 'the row back to its default' });
                    return { stored, reset: await ide.exec((k) => window.codexr.settings.get().then((report) => report.user[k] ?? 'default'), key) };
                });

                await evidence.check(`[${theme}] A number out of range is refused inline and never stored`, async () => {
                    const state = await ide.exec(() => {
                        const input = document.querySelector('[data-testid="settings-editor"] input[data-key="editor.tabSize"]');
                        input.scrollIntoView({ block: 'center' });
                        input.focus();
                        input.value = '99';
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        const error = document.getElementById(input.getAttribute('aria-describedby').split(' ').at(-1));
                        return { invalid: input.getAttribute('aria-invalid'), message: error?.hidden ? '' : error?.textContent };
                    });
                    assert.equal(state.invalid, 'true');
                    assert.match(state.message, /1 to 16/);
                    return state;
                });
                await shot('invalid', 'Inline validation of a number');

                await evidence.check(`[${theme}] A category in the navigation scrolls to it and is marked current`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="settings-nav"] [data-category="Files"]')?.click());
                    await sleep(300);
                    const current = await ide.exec(() => document.querySelector('[data-testid="settings-nav"] [aria-current="true"]')?.dataset.category);
                    assert.equal(current, 'Files');
                    return current;
                });

                await evidence.check(`[${theme}] Appearance comes first, with segmented controls; Default Agent is a list of the agents`, async () => {
                    await ide.exec(() => document.querySelector('[data-testid="settings-nav"] [data-category="Appearance"]')?.click());
                    await sleep(300);
                    const state = await ide.exec(() => ({
                        first: document.querySelector('[data-testid="settings-nav"] .se-nav-item')?.dataset.category,
                        current: document.querySelector('[data-testid="settings-nav"] [aria-current="true"]')?.dataset.category,
                        segmented: document.querySelectorAll('[data-testid="settings-editor"] [data-category="Appearance"] .ui-segmented').length,
                        agentControl: document.querySelector('[data-testid="settings-editor"] [data-key="agents.defaultAgent"]:not([data-testid])')?.tagName,
                        agentOptions: [...document.querySelectorAll('[data-testid="settings-editor"] select[data-key="agents.defaultAgent"] option')].map((option) => option.textContent),
                    }));
                    assert.equal(state.first, 'Appearance');
                    assert.equal(state.current, 'Appearance');
                    assert.ok(state.segmented >= 3, `segmented controls: ${state.segmented}`);
                    assert.equal(state.agentControl, 'SELECT');
                    assert.match(state.agentOptions[0] ?? '', /Automatic/);
                    return state;
                });
                await closeToasts(ide).catch(() => undefined);
                await shot('appearance', 'The Appearance category');

                await evidence.check(`[${theme}] At 900 px the categories become a strip above the settings`, async () => {
                    await ide.exec(() => { document.querySelector('[data-testid="settings-editor"] .se-body').scrollTop = 0; });
                    const size = await setWindowSize(ide, 900, 900);
                    // The live-analysis dock comes back with the scene once the analysis is ready: hide it for the narrow picture.
                    await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                    // And the side bar (Ctrl+B), so the tab has the window's width.
                    xkey(ide, 'ctrl+b');
                    await sleep(400);
                    const state = await ide.exec(() => {
                        const editor = document.querySelector('[data-testid="settings-editor"]');
                        const nav = document.querySelector('[data-testid="settings-nav"]');
                        const list = nav.querySelector('.se-nav-list');
                        return { tab: editor.getBoundingClientRect().width, strip: getComputedStyle(list).flexDirection, overflow: editor.scrollWidth > editor.clientWidth + 1 };
                    });
                    if (state.tab < 720) {
                        assert.equal(state.strip, 'row');
                    }
                    assert.equal(state.overflow, false, 'no sideways scroll');
                    return { ...size, ...state };
                });
                await closeToasts(ide).catch(() => undefined);
                await shot('narrow', 'The Settings tab in a 900 px window');
                await ide.exec(search, 'zzqx');
                await shot('empty', 'No result, with Clear search');
                await ide.exec(() => document.querySelector('[data-testid="settings-clear-search"]')?.click());
            } finally {
                await ide.close();
            }
        }
    },
};
