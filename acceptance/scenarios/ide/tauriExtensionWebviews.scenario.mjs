// #484 (R6: VS Code extension webviews on Tauri). Two small extensions, each
// opening a webview panel from the command palette: every webview gets an
// origin of its own, cannot reach the workbench or the other webview, sees no
// window.codexr and no Tauri internals, and talks to its extension through
// postMessage both ways. The Windows path (a loopback server answering
// http://<id>.localhost:<port>) is forced on Linux with CODEXR_WEBVIEW_LOOPBACK=1.
// The Code-XR extension's own .vsix and the compat run close the story.
import assert from 'node:assert/strict';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import {
    IDE_ROOT, checkPluginGate, codeXrVsix, installTestExtensions, notificationTexts, runCommand, tail, typeInto,
} from '../../lib/tauriHelpers.mjs';

/** Runs a command from the palette (F1, its title, Enter), as a person would. */
async function runFromPalette(ide, title) {
    await ide.exec(() => { document.querySelector('.monaco-editor textarea')?.blur(); document.body.focus(); return true; });
    await ide.keys('F1');
    await ide.waitFor(() => document.querySelector('[data-testid="quick-input-field"]')?.offsetParent, { what: 'the command palette' });
    await ide.exec((text) => { const field = document.querySelector('[data-testid="quick-input-field"]'); field.value = `>${text}`.replace(/^>>/, '>'); field.dispatchEvent(new Event('input', { bubbles: true })); return true; }, title);
    await ide.waitFor((text) => [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].some((row) => row.textContent.includes(text)), { args: [title], what: `"${title}" in the palette` });
    await typeInto(ide, '[data-testid="quick-input-field"]', '');
}

/** Waits for a notification starting with `prefix`; returns its text after the prefix. */
async function notification(ide, prefix, timeout = 30000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const found = (await notificationTexts(ide)).find((text) => text.includes(prefix));
        if (found) { return found.slice(found.indexOf(prefix) + prefix.length).trim(); }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`no notification "${prefix}"`);
}

/** The JSON report a webview page sent its extension (inside the notification text). */
function report(text) {
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}

export default {
    id: 'ide-tauri-extension-webviews',
    title: 'IDE on Tauri: each extension webview on its own origin, isolated, with the postMessage bridge',
    layer: 'ide',
    issues: [484],
    manual: [
        { name: 'Windows (WebView2): an extension webview loads from http://<id>.localhost:<port> and its panel works (the Code-XR color picker: Apply Color reaches the extension)', why: 'WebView2 runs on Windows only; here the loopback path is forced on WebKitGTK', issues: [484] },
        { name: 'macOS (WKWebView): the same webview panels on the codexr-webview scheme', why: 'macOS only', issues: [484] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const project = new DemoProject(scratchDir('tauri-webviews'));
        const profile = scratchDir('tauri-webviews-profile');
        installTestExtensions(profile, ['webviewa', 'webviewb']);
        const ide = await context.shared('ide:tauri-webviews', async () => {
            const launched = await IdeDriver.launch({ folder: project.root, profile });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        await ide.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the workbench' });
        await ide.waitFor(() => window.codexr.extensions.list().then((list) => JSON.stringify(list).includes('acceptance.webviewa')), { timeout: 30000, what: 'the test extensions to be listed' });

        await runFromPalette(ide, 'Acceptance: open webviewa webview');
        const a = report(await notification(ide, 'WEBVIEW webviewa'));
        const aTrip = await notification(ide, 'ROUNDTRIP webviewa');
        await runFromPalette(ide, 'Acceptance: open webviewb webview');
        const b = report(await notification(ide, 'WEBVIEW webviewb'));
        const bTrip = await notification(ide, 'ROUNDTRIP webviewb');

        await evidence.check('Each webview page loads from a codexr-webview://<id> origin of its own (the scheme the core serves on Linux)', () => {
            assert.match(a.origin, /^codexr-webview:\/\/[0-9a-z-]{8,}$/i);
            assert.match(b.origin, /^codexr-webview:\/\/[0-9a-z-]{8,}$/i);
            assert.notEqual(a.origin, b.origin);
            return { a: a.origin, b: b.origin };
        });
        await evidence.check('A webview cannot read the workbench (parent document, top location)', () => {
            assert.equal(a.parent, 'blocked');
            assert.equal(a.top, 'blocked');
            assert.equal(b.parent, 'blocked');
            return { parent: a.parent, top: a.top };
        });
        await evidence.check('A webview sees no window.codexr and no Tauri internals', () => {
            assert.equal(a.codexr, 'undefined');
            assert.equal(a.tauri, 'undefined');
            assert.equal(b.codexr, 'undefined');
            assert.equal(b.tauri, 'undefined');
            return { codexr: a.codexr, tauri: a.tauri };
        });
        await evidence.check('postMessage works both ways: page -> extension -> page -> extension', () => {
            assert.equal(aTrip, 'pong-webviewa');
            assert.equal(bTrip, 'pong-webviewb');
            return { a: aTrip, b: bTrip };
        });
        await evidence.check('In the workbench each panel is a sandboxed iframe on its webview\'s origin, and the workbench cannot read inside it', async () => {
            const frames = await ide.exec(() => [...document.querySelectorAll('[data-testid^="webview-frame-"]')].map((frame) => {
                let readable = false;
                try { readable = !!frame.contentDocument; } catch { readable = false; }
                return { src: frame.getAttribute('src'), sandbox: frame.getAttribute('sandbox'), readable };
            }));
            assert.ok(frames.length >= 2, JSON.stringify(frames));
            const origins = frames.map((f) => new URL(f.src).origin === 'null' ? f.src.split('/').slice(0, 3).join('/') : new URL(f.src).origin);
            assert.ok(origins.includes(a.origin) && origins.includes(b.origin), JSON.stringify({ origins, a: a.origin, b: b.origin }));
            assert.ok(frames.every((f) => f.sandbox !== null && !f.readable));
            return frames;
        });
        await evidence.check('The workbench CSP lets frames come only from webview origins', async () => {
            const csp = await ide.exec(() => fetch('codexr://app/index.html').then((r) => r.headers.get('content-security-policy')));
            assert.match(csp, /frame-src codexr-webview:(;|$| )/);
            return /frame-src [^;]+/.exec(csp)?.[0];
        });
        await evidence.shot(ide.page(), 'webview-panel', 'Webview b open in the editor area: its page shows its own codexr-webview:// origin and the reply its extension sent back over postMessage', { issues: [484] });

        // The Windows code path, forced on Linux: a loopback server per webview origin.
        const loopProfile = scratchDir('tauri-webviews-loop-profile');
        installTestExtensions(loopProfile, ['webviewa']);
        const loop = await context.shared('ide:tauri-webviews-loopback', async () => {
            const launched = await IdeDriver.launch({ folder: project.root, profile: loopProfile, env: { CODEXR_WEBVIEW_LOOPBACK: '1' } });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        await loop.waitFor(() => document.querySelector('.workbench'), { timeout: 60000, what: 'the loopback workbench' });
        await loop.waitFor(() => window.codexr.extensions.list().then((list) => JSON.stringify(list).includes('acceptance.webviewa')), { timeout: 30000, what: 'the test extension' });
        await runFromPalette(loop, 'Acceptance: open webviewa webview');
        await evidence.check('With the loopback server (the Windows path), the webview loads from http://<id>.localhost:<port> and the round trip works', async () => {
            const looped = report(await notification(loop, 'WEBVIEW webviewa'));
            const trip = await notification(loop, 'ROUNDTRIP webviewa');
            assert.match(looped.origin, /^http:\/\/[0-9a-z-]{8,}\.localhost:\d+$/i);
            assert.equal(looped.parent, 'blocked');
            assert.equal(looped.codexr, 'undefined');
            assert.equal(trip, 'pong-webviewa');
            return { origin: looped.origin, roundtrip: trip };
        });
        await evidence.shot(loop.page(), 'webview-loopback', 'The same webview served by the loopback server (CODEXR_WEBVIEW_LOOPBACK=1, the Windows code path): its origin is http://<id>.localhost:<port>', { issues: [484] });

        const vsix = codeXrVsix();
        if (vsix) {
            const e2e = await runCommand('xvfb-run', ['-a', 'dbus-run-session', '--', process.execPath, path.join(IDE_ROOT, 'scripts', 'vsixE2e.mjs'), vsix], { env: { CODEXR_NODE: process.execPath }, timeout: 280000 });
            await evidence.check('The Code-XR extension\'s .vsix installs and runs in the IDE (vsix-in-ide)', () => {
                assert.equal(e2e.code, 0, tail(e2e.stdout + e2e.stderr, 6));
                return tail(e2e.stdout, 1);
            });
            const compat = await runCommand(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(IDE_ROOT, 'scripts', 'extensionCompat.mjs'), '--built', vsix], { cwd: IDE_ROOT, timeout: 120000 });
            await evidence.check('The compat run on the built extension host activates it', () => {
                assert.equal(compat.code, 0, tail(compat.stdout + compat.stderr, 6));
                assert.match(compat.stdout + compat.stderr, /activated/);
                return tail(compat.stdout + compat.stderr, 1);
            });
        } else {
            evidence.needsHuman('The Code-XR vsix in the IDE and the compat run', 'no Code-XR .vsix here (set CODEXR_ACCEPTANCE_VSIX): run `node apps/ide/scripts/vsixE2e.mjs <vsix>` and `npm run compat:built --workspace=code-xr-ide -- <vsix>`');
        }
        await checkPluginGate(evidence, [484]);
    },
};
