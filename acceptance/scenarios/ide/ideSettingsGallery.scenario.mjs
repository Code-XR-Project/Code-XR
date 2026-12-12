// #854: the Settings and Keyboard Shortcuts tabs, photographed for the
// second polish round. Each theme at 1600 px (the tab wide) and at 900 px
// (the tab in the editor column beside the side bar and the scene, as most
// people see it), with the search, the empty result and the error states;
// then the same in Spanish. No behaviour is asserted beyond what the shots
// need: ide-settings-editor and ide-keybindings-editor check the behaviour.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, xkey } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';

const BASE = { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'editor.fontSize': 15, 'files.autoSave': 'off' };

function settingsSearch(text) {
    const input = document.querySelector('[data-testid="settings-editor"] [data-testid="settings-filter"]');
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}
function keysSearch(text) {
    const input = document.querySelector('[data-testid="keybindings-editor"] [data-testid="keybindings-filter"]');
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}
/** The width of the tab on screen, and whether anything scrolls sideways. */
function tabWidth(testId) {
    const node = document.querySelector(`[data-testid="${testId}"]`);
    return node ? { width: Math.round(node.getBoundingClientRect().width), overflow: node.scrollWidth > node.clientWidth + 1 } : null;
}

export default {
    id: 'ide-settings-gallery',
    title: 'IDE: Settings and Keyboard Shortcuts photographed wide and narrow, dark, light and Spanish, with their empty and error states (#854)',
    layer: 'ide',
    issues: [854, 855],
    manual: [
        { name: 'The two tabs read as a professional editor\'s settings in every shot', why: 'a judgement of look' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        for (const [theme, locale] of [['dark', 'en'], ['light', 'en'], ['dark', 'es']]) {
            const tag = locale === 'es' ? `${theme}-es` : theme;
            const { ide } = await launchIsolated({ settings: { ...BASE, 'workbench.colorTheme': theme, ...(locale === 'es' ? { locale: 'es' } : {}) } });
            try {
                await ide.trustFolder().catch(() => undefined);
                await closeToasts(ide).catch(() => undefined);
                const shot = async (name, caption, keepFocus = false) => {
                    if (!keepFocus) {
                        await ide.exec(() => document.querySelector('[data-testid="af-dock-hide"]')?.click());
                        await closeToasts(ide).catch(() => undefined);
                    }
                    await sleep(500);
                    await evidence.shot(ide.page(), `${tag}-${name}`, `${caption} (${tag})`);
                };
                const openSettings = async () => {
                    await ide.exec(() => document.querySelector('.activity-item[data-view="settings"]')?.click());
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="settings-editor"]')?.offsetParent), { timeout: 20000, what: 'the Settings tab' });
                };
                const openKeys = async () => {
                    await ide.keys('Control', 'k');
                    await ide.keys('Control', 's');
                    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="keybindings-editor"]')?.offsetParent), { timeout: 20000, what: 'the Keyboard Shortcuts tab' });
                };

                for (const [size, width, height] of [['wide', 1600, 1000], ['narrow', 900, 900]]) {
                    await setWindowSize(ide, width, height).catch(() => undefined);
                    await openSettings();
                    await ide.exec(settingsSearch, '');
                    await ide.exec(() => { const body = document.querySelector('[data-testid="settings-editor"] .se-body'); if (body) { body.scrollTop = 0; } });
                    const settingsTab = await ide.exec(tabWidth, 'settings-editor');
                    evidence.note(`[${tag}] ${size}: Settings tab ${JSON.stringify(settingsTab)}`);
                    await shot(`settings-${size}`, `Settings, ${width} px window (tab ${settingsTab?.width} px)`);
                    if (size === 'narrow') {
                        // #855: the categories are one flat row that scrolls sideways, faded on the side
                        // with more, and Tab brings each entry into view.
                        await evidence.check(`[${tag}] narrow: the Settings categories are one scrolling row; Tab reaches every entry in view, with no scrollbar`, async () => {
                            const reach = await ide.exec(async () => {
                                const nav = document.querySelector('[data-testid="settings-nav"]');
                                const buttons = [...nav.querySelectorAll('.se-nav-item')];
                                const tops = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
                                const fadeEndAtStart = nav.classList.contains('has-more-end');
                                const hidden = [];
                                for (const button of buttons) {
                                    button.focus();
                                    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
                                    const box = nav.getBoundingClientRect();
                                    const r = button.getBoundingClientRect();
                                    if (r.left < box.left - 1 || r.right > box.right + 1) { hidden.push(button.dataset.category); }
                                }
                                const item = getComputedStyle(buttons[0]);
                                return {
                                    rows: tops.size, hidden, fadeEndAtStart, fadeStartAtEnd: nav.classList.contains('has-more-start'),
                                    radius: item.borderTopLeftRadius, border: item.borderTopWidth,
                                    scrollbar: nav.offsetHeight - nav.clientHeight - parseFloat(getComputedStyle(nav).borderBottomWidth || '0'),
                                };
                            });
                            assert.equal(reach.rows, 1);
                            assert.deepEqual(reach.hidden, []);
                            assert.ok(reach.fadeEndAtStart && reach.fadeStartAtEnd, 'the row fades on the side with more entries');
                            assert.equal(reach.border, '0px', 'flat entries, like the Connectors sections');
                            assert.ok(reach.scrollbar <= 0, `a scrollbar of ${reach.scrollbar} px`);
                            return JSON.stringify(reach);
                        });
                        await shot('settings-narrow-strip-end', 'Settings: the last category reached with Tab, the row faded at its start', true);
                        await ide.exec(() => { const first = document.querySelector('[data-testid="settings-nav"] .se-nav-item'); first?.focus(); first?.blur(); });
                    }
                    if (size === 'narrow' || locale === 'es') {
                        await ide.exec(settingsSearch, 'font');
                        await shot(`settings-${size}-search`, 'Settings: searching "font"');
                        await ide.exec(settingsSearch, 'zzqx');
                        await shot(`settings-${size}-empty`, 'Settings: no result');
                        await ide.exec(settingsSearch, 'tab size');
                        await ide.exec(() => {
                            const input = document.querySelector('[data-testid="settings-editor"] input[data-key="editor.tabSize"]');
                            input.scrollIntoView({ block: 'center' });
                            input.focus();
                            input.value = '99';
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                        });
                        await shot(`settings-${size}-invalid`, 'Settings: a number out of range', true);
                        await ide.exec(() => { const input = document.activeElement; if (input?.matches('input[data-key="editor.tabSize"]')) { input.value = '4'; input.dispatchEvent(new Event('input', { bubbles: true })); } });
                        await ide.exec(settingsSearch, '');
                    }
                    await openKeys();
                    await ide.exec(keysSearch, '');
                    const keysTab = await ide.exec(tabWidth, 'keybindings-editor');
                    evidence.note(`[${tag}] ${size}: Keyboard Shortcuts tab ${JSON.stringify(keysTab)}`);
                    await shot(`keys-${size}`, `Keyboard Shortcuts, ${width} px window (tab ${keysTab?.width} px)`);
                    if (size === 'narrow' || locale === 'es') {
                        await ide.exec(keysSearch, 'find');
                        await shot(`keys-${size}-search`, 'Keyboard Shortcuts: searching "find"');
                        await ide.exec(keysSearch, 'toggle zen');
                        await sleep(200);
                        xkey(ide, 'Down');
                        await sleep(150);
                        xkey(ide, 'Return');
                        await sleep(300);
                        xkey(ide, 'ctrl+s');
                        await sleep(300);
                        await shot(`keys-${size}-recording`, 'Keyboard Shortcuts: recording a key that File: Save holds', true);
                        xkey(ide, 'Escape');
                        await ide.exec(keysSearch, 'zzqx');
                        await shot(`keys-${size}-empty`, 'Keyboard Shortcuts: no result');
                        await ide.exec(keysSearch, '');
                        // A rule the IDE cannot read: the error state.
                        await ide.exec(() => window.codexr.keybindings.writeText('[\n  { "key": "Nope+X", "command": "file.save" }\n]\n'));
                        await sleep(600);
                        await shot(`keys-${size}-error`, 'Keyboard Shortcuts: keybindings.json has a rule it cannot read');
                        await ide.exec(() => window.codexr.keybindings.writeText('[]\n'));
                        await sleep(300);
                    }
                }
                assert.ok(true);
            } finally {
                await ide.close();
            }
        }
    },
};
