// #487 (R9: native UI pieces and WebKit fixes). On the real X display:
// Help > About from the GTK menu bar, a modal message with four items (five
// buttons in one native dialog) answered from the keyboard, the clipboard
// written through IPC and read by another X client, Monaco's copy, and the
// workbench in dark and light themes on WebKitGTK.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import {
    IDE_ROOT, checkPluginGate, clickElement, clickX, installTestExtensions, notificationTexts, pressXKeys, readXClipboard, runIdeUnitTests, sleep, typeInto,
} from '../../lib/tauriHelpers.mjs';

async function palette(ide, text) {
    await ide.exec(() => { document.activeElement?.blur?.(); return true; });
    await ide.keys('F1');
    await ide.waitFor(() => document.querySelector('[data-testid="quick-input-field"]')?.offsetParent, { what: 'the command palette' });
    await ide.exec((t) => { const field = document.querySelector('[data-testid="quick-input-field"]'); field.value = `>${t}`; field.dispatchEvent(new Event('input', { bubbles: true })); return true; }, text);
    await ide.waitFor((t) => [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].some((row) => row.textContent.includes(t)), { args: [text], what: `"${text}" in the palette` });
    await typeInto(ide, '[data-testid="quick-input-field"]', '');
}

async function waitNotification(ide, prefix, timeout = 20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const found = (await notificationTexts(ide)).filter((t) => t.includes(prefix)).at(-1);
        if (found) { return found.slice(found.indexOf(prefix) + prefix.length).trim(); }
        await sleep(300);
    }
    throw new Error(`no notification "${prefix}"`);
}

export default {
    id: 'ide-tauri-native-ui',
    title: 'IDE on Tauri: native About, many-button dialogs, clipboard, and both themes on WebKit',
    layer: 'ide',
    issues: [487],
    manual: [
        { name: 'Windows and macOS: the same dialogs (TaskDialog / NSAlert) show every button in order and answer Return/Escape; Help > About shows WebView2 / WKWebView versions', why: 'Windows/macOS only' },
        { name: 'Light and dark themes look right on WebView2 and WKWebView (and the menu bar follows the system theme on a real desktop)', why: 'two engines this Linux run does not have; the container has only GTK\'s default light theme, so the native menu stays light here' },
        { name: 'Windows: dragging a file from Explorer onto the IDE\'s explorer drops it (HTML5 drop with the Tauri drop handler off)', why: 'Windows only; Xvfb has no drag source' },
        { name: 'The virtual screen\'s screen picker (Share in a scene) shows the system picker and shares a screen', why: 'needs a desktop portal and PipeWire, absent in the container' },
        { name: 'The chat composer grows with its text on WebKit (field-sizing fallback)', why: 'needs an agent chat; the fallback is unit-tested here' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const project = new DemoProject(scratchDir('tauri-native'));
        const profile = scratchDir('tauri-native-profile');
        installTestExtensions(profile, ['dialogs']);
        const ide = await context.shared('ide:tauri-native', async () => {
            const launched = await IdeDriver.launch({ folder: project.root, profile });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        const display = ide.screen.display;
        await ide.waitFor(() => document.querySelector('.workbench') && document.querySelector('[data-testid="welcome"][data-ready="true"]'), { timeout: 60000, what: 'the workbench' });
        await sleep(1500);

        // Help > About, from the native menu bar.
        const info = await ide.exec(() => window.codexr.app.getInfo());
        clickX(display, 247, 12);
        await sleep(800);
        await evidence.shot(ide.screenTarget(), 'help-menu', 'The native GTK menu bar: Help opened (Start the Guided Tour, Check for Updates..., About Code-XR IDE)');
        clickX(display, 318, 89);
        await sleep(2500);
        await evidence.shot(ide.screenTarget(), 'about', 'Help > About Code-XR IDE: a native dialog with the IDE\'s version, Tauri\'s, the system webview\'s (WebKitGTK) and Node.js', { issues: [487] });
        await evidence.check('About names the shell\'s versions: Tauri, the system webview (WebKitGTK) and Node.js', () => {
            const names = info.runtime.map(([name]) => name).join(', ');
            assert.ok(info.runtime.some(([name]) => /Tauri/.test(name)), names);
            assert.ok(info.runtime.some(([name]) => /WebKitGTK|WebKit/.test(name)), names);
            assert.ok(info.versions?.node, `Node.js version: ${JSON.stringify(info.versions)}`);
            assert.ok(!info.runtime.some(([name]) => /Electron|Chromium/i.test(name)), names);
            return { runtime: info.runtime, node: info.versions.node };
        }, { issues: [487] });
        pressXKeys(display, ['Return'], { pointer: [640, 400] });
        await sleep(800);
        await evidence.check('The About dialog closes with Return and the window answers again', async () => {
            assert.ok(await ide.exec(() => !!document.querySelector('.workbench')));
        }, { issues: [487] });

        // A modal message with four items: five buttons in one native dialog.
        await ide.waitFor(() => window.codexr.extensions.list().then((list) => JSON.stringify(list).includes('acceptance.dialogs')), { timeout: 30000, what: 'the test extension' });
        await palette(ide, 'Acceptance: ask dialogs');
        await sleep(2500);
        await evidence.shot(ide.screenTarget(), 'five-buttons', 'An extension\'s modal message with four items: one native GTK dialog with Alpha, Beta, Gamma, Delta and Cancel, in that order', { issues: [487] });
        pressXKeys(display, ['Escape'], { pointer: [640, 400] });
        await evidence.check('Escape answers Cancel: the extension gets undefined', async () => {
            assert.equal(await waitNotification(ide, 'PICKED dialogs'), 'undefined');
        }, { issues: [487] });
        await palette(ide, 'Acceptance: ask dialogs');
        await sleep(2500);
        pressXKeys(display, ['Right', 'Right', 'space'], { pointer: [640, 400] });
        await evidence.check('Moving to the third button and pressing it answers "Gamma" (buttons in order, the index maps back to the item)', async () => {
            await sleep(1000);
            const texts = (await notificationTexts(ide)).filter((t) => t.includes('PICKED dialogs'));
            assert.ok(texts.length >= 2, JSON.stringify(texts));
            assert.match(texts.at(-1), /PICKED dialogs Gamma/);
        }, { issues: [487] });
        await palette(ide, 'Acceptance: ask dialogs');
        await sleep(2500);
        pressXKeys(display, ['Return'], { pointer: [640, 400] });
        await evidence.check('Return presses the default button: "Alpha"', async () => {
            await sleep(1000);
            const texts = (await notificationTexts(ide)).filter((t) => t.includes('PICKED dialogs'));
            assert.match(texts.at(-1), /PICKED dialogs Alpha/);
        }, { issues: [487] });

        // The clipboard through IPC: Copy Path in the explorer, read by another X client.
        await clickElement(ide, '.activity-item[data-view="explorer"]');
        await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [data-path="README.md"]')?.offsetParent, { what: 'README.md in the explorer' });
        await ide.exec(() => { const row = document.querySelector('[data-testid="explorer-tree"] [data-path="README.md"]'); const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 5, button: 2 })); return true; });
        await clickElement(ide, '[data-testid="explorer-menu-copy-path"]');
        await sleep(500);
        await evidence.check('Copy Path writes the host clipboard through IPC: another X program pastes the absolute path', () => {
            const pasted = readXClipboard(display);
            assert.equal(pasted, path.join(project.root, 'README.md'));
            return pasted;
        }, { issues: [487] });
        await ide.exec(() => document.querySelector('[data-testid="explorer-tree"] [data-path="README.md"]').click());
        await ide.waitFor(() => document.querySelector('.monaco-editor .view-line'), { timeout: 30000, what: 'Monaco' });
        await ide.exec(() => { document.querySelector('.monaco-editor textarea').focus(); return true; });
        await ide.keys('Control', 'a');
        await ide.keys('Control', 'c');
        await sleep(500);
        await evidence.check('Copying in the editor (Ctrl+A, Ctrl+C) reaches the system clipboard', () => {
            const pasted = readXClipboard(display);
            assert.equal(pasted.replace(/\r\n/g, '\n').trim(), project.read('README.md').trim());
            return pasted.split('\n')[0];
        }, { issues: [487] });

        // Dark and light, through Preferences: Color Theme.
        for (const theme of ['dark', 'light']) {
            await palette(ide, 'Color Theme');
            await ide.waitFor((t) => document.querySelector(`[data-testid="quick-input-list"] [data-id="${t}"]`), { args: [theme], what: `${theme} in the theme picker` });
            await ide.exec((t) => { document.querySelector(`[data-testid="quick-input-list"] [data-id="${t}"]`).click(); return true; }, theme);
            const applied = await ide.waitFor((t) => {
                const bg = getComputedStyle(document.body).backgroundColor;
                const [r, g, b] = bg.match(/\d+/g).map(Number);
                const lum = (r + g + b) / 3;
                const monaco = document.querySelector('.monaco-editor');
                const monacoDark = monaco?.classList.contains('vs-dark');
                return (t === 'dark' ? lum < 90 && monacoDark : lum > 160 && !monacoDark) ? { bg, monaco: monaco?.className.split(' ').filter((c) => /vs/.test(c)) } : null;
            }, { args: [theme], timeout: 10000, what: `the ${theme} theme` }).catch((error) => ({ error: error.message }));
            await evidence.check(`Preferences: Color Theme > ${theme}: the workbench and Monaco turn ${theme}`, () => {
                assert.ok(!applied.error, applied.error);
                return applied;
            }, { issues: [487] });
            await evidence.shot(ide.page(), `theme-${theme}`, `The workbench in the ${theme} theme on WebKitGTK, a file open in Monaco`, { issues: [487] });
        }

        await evidence.check('WebKit fixes are in the build: the renderer CSS carries -webkit- prefixes (Vite target safari16), no CSP nonce, field-sizing fallback and native dialogs unit-tested', async () => {
            const assets = path.join(IDE_ROOT, 'out', 'renderer', 'assets');
            const css = fs.readdirSync(assets).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
            assert.match(css, /-webkit-user-select/);
            assert.match(css, /-webkit-backdrop-filter/);
            const csp = await ide.exec(() => fetch('codexr://app/index.html').then((r) => r.headers.get('content-security-policy')));
            assert.doesNotMatch(csp, /nonce-/);
            const supports = await ide.exec(() => CSS.supports('field-sizing', 'content'));
            const tests = await runIdeUnitTests(['tauriNativeUi', 'confirmDialog']);
            assert.equal(tests.code, 0, tests.out);
            return { webkitPrefixes: true, fieldSizingNative: supports, unit: `${tests.pass}/${tests.tests}` };
        }, { issues: [487] });
        await checkPluginGate(evidence, [487]);
    },
};
