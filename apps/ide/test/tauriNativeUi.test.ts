import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { menuNodes, type MenuTemplateItem } from '../src/sidecar/menuModel.ts';
import { menuTemplate } from '../src/main/menuTemplate.ts';
import { menuToggles } from '../src/shared/settings.ts';
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_IPC_CHANNELS, IPC_CHANNELS } from '../src/shared/api.ts';
import { buildContentSecurityPolicy } from '../src/main/security.ts';
import { autosizeTextarea } from '../src/renderer/fieldSizing.ts';
import { defaultCancelId, messageBoxRequest, messageBoxResult } from '../src/sidecar/messageBox.ts';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';

/** A core that answers each host request with `answer(method, params)`; records what it was asked. */
function fakeCore(answer: (method: string, params: Record<string, unknown>) => unknown): { sent: { method: string; params: Record<string, unknown> }[]; peer: RpcPeer } {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    let peer: RpcPeer | null = null;
    peer = new RpcPeer({
        write: (line) => {
            const message = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
            if (!message.method) {
                return;
            }
            sent.push({ method: message.method, params: message.params ?? {} });
            if (message.id !== undefined) {
                const result = answer(message.method, message.params ?? {});
                queueMicrotask(() => peer?.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: result ?? null })));
            }
        },
    });
    tauriHost.attachCore(peer);
    return { sent, peer };
}

describe('Message boxes on Tauri (#487)', () => {
    it('picks the default cancel button', () => {
        assert.equal(defaultCancelId(['Save', 'Don\'t Save', 'Cancel'], undefined), 2);
        assert.equal(defaultCancelId(['Yes', 'NO'], undefined), 1);
        assert.equal(defaultCancelId(['Open', 'Later'], 0), 1);
        assert.equal(defaultCancelId(['Open', 'Later'], undefined), 0);
        assert.equal(defaultCancelId(['OK'], 0), 0);
    });

    it('passes every button, the default, the cancel button and the checkbox to the core', () => {
        const request = messageBoxRequest('main', {
            type: 'question', message: 'Share which screen?', buttons: ['Screen 1', 'Screen 2', 'Editor', 'Browser', 'Terminal', 'Cancel'],
            defaultId: 0, checkboxLabel: 'Share audio', checkboxChecked: true,
        });
        assert.deepEqual(request, {
            window: 'main', kind: 'question', title: 'Code-XR', message: 'Share which screen?', detail: null,
            buttons: ['Screen 1', 'Screen 2', 'Editor', 'Browser', 'Terminal', 'Cancel'],
            defaultId: 0, cancelId: 5, checkboxLabel: 'Share audio', checkboxChecked: true,
        });
        // Out-of-range ids fall back; no buttons is one OK.
        const bare = messageBoxRequest(null, { message: 'Hi', defaultId: 4, cancelId: 9 });
        assert.deepEqual([bare.buttons, bare.defaultId, bare.cancelId], [['OK'], null, 0]);
    });

    it('reads the answer, and treats a malformed one as the cancel button', () => {
        const request = messageBoxRequest(null, { message: 'M', buttons: ['a', 'b', 'c', 'd', 'Cancel'], checkboxChecked: true });
        assert.deepEqual(messageBoxResult(request, { response: 3, checkboxChecked: false }), { response: 3, checkboxChecked: false });
        assert.deepEqual(messageBoxResult(request, { response: 7 }), { response: 4, checkboxChecked: true });
        assert.deepEqual(messageBoxResult(request, null), { response: 4, checkboxChecked: true });
    });

    it('shows a five-button box through the core instead of answering Cancel', async () => {
        const { sent } = fakeCore((method) => (method === 'host.dialog.message' ? { response: 3, checkboxChecked: false } : null));
        const answer = await tauriHost.dialog.showMessageBox({ message: 'Pick', buttons: ['a', 'b', 'c', 'd', 'Cancel'] });
        assert.deepEqual(answer, { response: 3, checkboxChecked: false });
        assert.equal(sent[0]?.method, 'host.dialog.message');
        assert.equal((sent[0]?.params['buttons'] as string[]).length, 5);
    });
});

describe('The application menu on Tauri (#487)', () => {
    it('turns the template into nodes: commands by id, roles by name, hidden items dropped', () => {
        const clicks: MenuTemplateItem[] = [];
        const register = (item: MenuTemplateItem): string => {
            clicks.push(item);
            return `js:${clicks.length}`;
        };
        const nodes = menuNodes([
            { label: 'File', submenu: [
                { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => {} },
                { label: 'Find', accelerator: 'CmdOrCtrl+F', registerAccelerator: false, click: () => {} },
                { type: 'separator' },
                { label: 'Auto Save', type: 'checkbox', checked: true, click: () => {} },
                { label: 'Hidden', visible: false },
                { role: 'quit' },
                { role: 'close', label: 'Cerrar ventana', accelerator: 'CmdOrCtrl+Shift+W' },
            ] },
            { role: 'windowMenu' },
            { role: 'help', submenu: [{ label: 'About', click: () => {} }] },
        ], register);
        assert.deepEqual(nodes, [
            { type: 'submenu', label: 'File', enabled: true, role: null, items: [
                { type: 'normal', id: 'js:1', label: 'Save', accelerator: 'CmdOrCtrl+S', enabled: true, checked: false },
                // Only shown: the page keeps the key, so the native item listens for none.
                { type: 'normal', id: 'js:2', label: 'Find', accelerator: null, enabled: true, checked: false },
                { type: 'separator' },
                { type: 'checkbox', id: 'js:3', label: 'Auto Save', accelerator: null, enabled: true, checked: true },
                { type: 'role', role: 'quit', label: null, accelerator: null, enabled: true },
                { type: 'role', role: 'close', label: 'Cerrar ventana', accelerator: 'CmdOrCtrl+Shift+W', enabled: true },
            ] },
            { type: 'submenu', label: '', enabled: true, role: 'windowMenu', items: [] },
            { type: 'submenu', label: '', enabled: true, role: 'help', items: [{ type: 'normal', id: 'js:4', label: 'About', accelerator: null, enabled: true, checked: false }] },
        ]);
    });

    it('serializes the IDE\'s real template on every OS, every command with an id', () => {
        for (const platform of ['linux', 'win32', 'darwin']) {
            let count = 0;
            const template = menuTemplate({
                platform, isDevelopment: false, toggles: menuToggles({}),
                command: (label, id) => ({ label, accelerator: 'CmdOrCtrl+S', click: () => void id }),
                recent: [{ label: 'none', enabled: false }],
                help: [{ label: 'About', click: () => {} }],
            });
            const nodes = menuNodes(template as MenuTemplateItem[], () => `js:${++count}`);
            assert.ok(count > 30, `${platform}: ${count} commands`);
            const json = JSON.stringify(nodes);
            assert.ok(json.includes('"role":"copy"'));
            assert.equal(json.includes('"role":"appMenu"'), platform === 'darwin');
        }
    });

    it('sends the menu to the core and runs a click with (item, window, event)', async () => {
        const { sent } = fakeCore(() => null);
        let clicked: { checked?: boolean } | null = null;
        tauriHost.Menu.setApplicationMenu(tauriHost.Menu.buildFromTemplate([
            { label: 'View', submenu: [{ label: 'Word Wrap', type: 'checkbox', checked: false, click: (item: unknown) => { clicked = item as { checked?: boolean }; } }] },
        ]));
        await new Promise((resolve) => setImmediate(resolve));
        const set = sent.find((message) => message.method === 'host.menu.set');
        assert.ok(set, 'host.menu.set sent');
        const about = set.params['about'] as { name: string; version: string };
        assert.deepEqual(about, { name: 'Code-XR IDE', version: tauriHost.app.getVersion() });
        tauriHost.handleMenuClick({ id: 'js:1', window: 'main' });
        assert.deepEqual(clicked && { checked: (clicked as { checked?: boolean }).checked }, { checked: true });
    });
});

describe('Webview permissions on Tauri (#487)', () => {
    it('names Tauri\'s permissions as the session handlers do', () => {
        assert.deepEqual(tauriHost.sessionPermission('camera'), { permission: 'media', mediaTypes: ['video'] });
        assert.deepEqual(tauriHost.sessionPermission('microphone'), { permission: 'media', mediaTypes: ['audio'] });
        assert.deepEqual(tauriHost.sessionPermission('other'), { permission: 'unknown' });
        assert.deepEqual(tauriHost.sessionPermission('geolocation'), { permission: 'geolocation' });
    });

    it('denies the app\'s windows everything, as hardening.ts does', async () => {
        // A window the sidecar knows, with no permission handler on its (default) session.
        const win = tauriHost.TauriBrowserWindow.adopt('main-permissions');
        assert.equal(tauriHost.webContents.getAllWebContents().includes(win.webContents), true);
        for (const kind of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'display-capture', 'other']) {
            assert.equal(await tauriHost.handlePermissionRequest({ webview: 'main-permissions', kind, url: 'codexr://app/index.html' }), false, kind);
        }
        assert.equal(await tauriHost.handlePermissionRequest({ webview: 'nobody', kind: 'camera', url: 'x' }), false);
    });

    it('asks the scene session\'s handler, and lets a capture from the scene\'s own origin reach the system picker', async () => {
        const sceneSession = tauriHost.session.fromPartition('codexr-scene-test');
        assert.equal(tauriHost.session.fromPartition('codexr-scene-test'), sceneSession);
        const asked: string[] = [];
        sceneSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
            asked.push(`${permission} ${details.requestingUrl}`);
            callback(permission === 'unknown');
        });
        sceneSession.setDisplayMediaRequestHandler(() => {});
        const view = new tauriHost.WebContentsView({ webPreferences: { session: sceneSession } });
        view.webContents.didLoad('http://127.0.0.1:3000/index.html');
        const label = view.webContents.label;
        assert.equal(await tauriHost.handlePermissionRequest({ webview: label, kind: 'other', url: 'http://127.0.0.1:3000/index.html' }), true);
        assert.equal(await tauriHost.handlePermissionRequest({ webview: label, kind: 'camera', url: 'http://127.0.0.1:3000/index.html' }), false);
        assert.deepEqual(asked, ['unknown http://127.0.0.1:3000/index.html', 'media http://127.0.0.1:3000/index.html']);
        assert.equal(await tauriHost.handlePermissionRequest({ webview: label, kind: 'display-capture', url: 'http://127.0.0.1:3000/x' }), true);
        assert.equal(await tauriHost.handlePermissionRequest({ webview: label, kind: 'display-capture', url: 'http://127.0.0.1:4000/x' }), false);
        // The default session has no display-media handler: a scene made with it cannot capture.
        const plain = new tauriHost.WebContentsView();
        plain.webContents.didLoad('http://127.0.0.1:3000/');
        assert.equal(await tauriHost.handlePermissionRequest({ webview: plain.webContents.label, kind: 'display-capture', url: 'http://127.0.0.1:3000/' }), false);
    });
});

describe('A page that loads again', () => {
    it('is heard when it starts, also at the same address: the language servers of the old page stop', () => {
        const contents = new tauriHost.WebContentsView().webContents;
        const heard: string[] = [];
        contents.on('did-start-loading', () => heard.push('starts'));
        contents.on('did-finish-load', () => heard.push('done'));
        for (const event of ['loading', 'loaded', 'loading', 'loaded']) {
            tauriHost.handleWindowEvent({ window: contents.label, event, url: 'codexr://app/index.html' });
        }
        assert.deepEqual(heard, ['starts', 'done', 'starts', 'done']);
    });
});

describe('The renderer on WebKit and WebView2 (#487)', () => {
    const ide = path.join(import.meta.dirname, '..');

    it('builds for Chromium and for WebKit', () => {
        const configs = fs.readFileSync(path.join(ide, 'scripts', 'viteConfigs.mjs'), 'utf8');
        assert.match(configs, /export const RENDERER_TARGETS = \['chrome140', 'safari16'\];/);
        assert.match(configs, /target: RENDERER_TARGETS,/);
    });

    it('keeps Tauri from adding nonces to the policy, which would cancel Monaco\'s inline styles', () => {
        const conf = JSON.parse(fs.readFileSync(path.join(ide, 'src-tauri', 'tauri.conf.json'), 'utf8')) as { app: { security: { csp: unknown; dangerousDisableAssetCspModification: unknown } } };
        assert.equal(conf.app.security.csp, null);
        assert.equal(conf.app.security.dangerousDisableAssetCspModification, true);
        const csp = buildContentSecurityPolicy({ extraConnectSources: ['ipc:', 'http://ipc.localhost'] });
        assert.match(csp, /style-src 'self' 'unsafe-inline'/);
        assert.doesNotMatch(csp, /nonce-|sha256-/);
    });

    it('turns Tauri\'s file-drop handler off, so the page\'s drag and drop works on WebView2', () => {
        const host = fs.readFileSync(path.join(ide, 'src-tauri', 'src', 'host.rs'), 'utf8');
        assert.match(host, /\.disable_drag_drop_handler\(\)/);
    });

    it('copies through the host, with no navigator.clipboard left in the renderer', () => {
        assert.ok(ALLOWED_IPC_CHANNELS.has(IPC_CHANNELS.appWriteClipboard));
        const offenders: string[] = [];
        const walk = (dir: string): void => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const file = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(file);
                } else if (/\.ts$/.test(entry.name) && fs.readFileSync(file, 'utf8').includes('navigator.clipboard')) {
                    offenders.push(path.relative(ide, file));
                }
            }
        };
        walk(path.join(ide, 'src', 'renderer'));
        assert.deepEqual(offenders, []);
    });

    it('sizes the composer from script where the engine has no field-sizing', () => {
        const listeners: Array<() => void> = [];
        const area = { style: { height: '' }, scrollHeight: 120, addEventListener: (_type: string, listener: () => void) => listeners.push(listener) };
        const fit = autosizeTextarea(area, () => false);
        assert.equal(area.style.height, '');
        area.scrollHeight = 90;
        listeners[0]?.();
        assert.equal(area.style.height, '90px');
        area.scrollHeight = 40;
        fit();
        assert.equal(area.style.height, '40px');
        const native = { style: { height: '' }, scrollHeight: 120, addEventListener: () => assert.fail('no listener where field-sizing works') };
        autosizeTextarea(native, () => true)();
        assert.equal(native.style.height, '');
    });
});
