import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';
import { SCENE_EVAL_REPLY, SCENE_OPEN_IN_EDITOR_CHANNEL, sceneEvalScript, toSceneBridgeMessage } from '../src/shared/sceneBridge.ts';

interface Sent {
    readonly id?: number;
    readonly method: string;
    readonly params: Record<string, unknown>;
}

/** The sidecar's host, connected to a fake core that answers every request with null. */
function fakeCore(): { sent: Sent[]; peer: RpcPeer } {
    const sent: Sent[] = [];
    const peer = new RpcPeer({
        write: (line) => {
            const message = JSON.parse(line) as Sent;
            sent.push(message);
            if (message.id !== undefined) {
                queueMicrotask(() => peer.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: null })));
            }
        },
    });
    tauriHost.attachCore(peer);
    return { sent, peer };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('Tauri scene view (#483)', () => {
    it('parses only well-formed bridge messages', () => {
        assert.deepEqual(toSceneBridgeMessage({ type: 'open-in-editor', target: { path: 'src/a.ts', line: 3 } }), { type: 'open-in-editor', target: { path: 'src/a.ts', line: 3 } });
        const id = '0123456789abcdef0123';
        assert.deepEqual(toSceneBridgeMessage({ type: 'eval-result', id, ok: true, value: false }), { type: 'eval-result', id, ok: true, value: false });
        assert.deepEqual(toSceneBridgeMessage({ type: 'eval-result', id, ok: false }), { type: 'eval-result', id, ok: false, value: null });
        for (const value of [null, 'x', {}, { type: 'open-in-editor', target: { path: '' } }, { type: 'eval-result', id: 'short', ok: true }, { type: 'eval-result', id, ok: 'yes' }, { type: 'run', code: '1' }]) {
            assert.equal(toSceneBridgeMessage(value), null, JSON.stringify(value));
        }
    });

    it('runs an expression in the scene and answers its awaited value through the bridge', async () => {
        const replies: unknown[][] = [];
        const page = { [SCENE_EVAL_REPLY]: (...args: unknown[]) => replies.push(args), navigator: {} };
        const context = vm.createContext({ window: page, navigator: page.navigator, Promise });
        const id = '11111111-2222-3333-4444-555555555555';
        vm.runInContext(sceneEvalScript(id, 'navigator.xr ? navigator.xr.isSessionSupported("immersive-vr") : false'), context);
        vm.runInContext(sceneEvalScript(id.replace('1', '9'), 'Promise.resolve(41).then((n) => n + 1)'), context);
        vm.runInContext(sceneEvalScript(id.replace('1', '8'), 'missing.thing'), context);
        await tick();
        assert.deepEqual(replies.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
            [id, true, false],
            [id.replace('1', '8'), false, 'missing is not defined'],
            [id.replace('1', '9'), true, 42],
        ]);
        assert.throws(() => sceneEvalScript('"); evil("', '1'), /Not an evaluation id/);
    });

    it('drives a second webview of the window: made on first load, placed in order, closed', async () => {
        const { sent } = fakeCore();
        const win = tauriHost.TauriBrowserWindow.adopt('main');
        const view = new tauriHost.WebContentsView({});
        const label = view.webContents.label;
        assert.match(label, /^scene-\d+$/);
        view.setVisible(false);
        win.contentView.addChildView(view);
        view.setBounds({ x: 10, y: 20, width: 300, height: 200 });
        view.setVisible(true);
        assert.equal(sent.length, 0, 'nothing reaches the core before the webview exists');

        const loading = view.webContents.loadURL('http://127.0.0.1:3000/');
        await tick();
        const create = sent.find((message) => message.method === 'host.scene.create');
        assert.deepEqual(create?.params, { window: 'main', webview: label, url: 'http://127.0.0.1:3000/', bounds: { x: 10, y: 20, width: 300, height: 200 }, visible: true });
        tauriHost.handleWindowEvent({ window: label, event: 'loaded', url: 'http://127.0.0.1:3000/' });
        await loading;
        assert.equal(view.webContents.getURL(), 'http://127.0.0.1:3000/');

        sent.length = 0;
        view.setVisible(false);
        view.setBounds({ x: 0, y: 0, width: 50, height: 60 });
        view.setVisible(true);
        assert.deepEqual(sent.map((message) => [message.method, message.params['bounds']]), [
            ['host.scene.setBounds', null],
            ['host.scene.setBounds', null],
            ['host.scene.setBounds', { x: 0, y: 0, width: 50, height: 60 }],
        ]);

        view.webContents.focus();
        assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', method: 'host.webview.focus', params: { window: label } });
        view.webContents.close();
        assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', method: 'host.scene.close', params: { webview: label } });
    });

    it('hands the bridge\'s open-in-editor to ipcMain.on from the scene\'s main frame, and answers evaluations', async () => {
        const { sent } = fakeCore();
        const win = tauriHost.TauriBrowserWindow.adopt('main');
        const view = new tauriHost.WebContentsView({});
        win.contentView.addChildView(view);
        const loading = view.webContents.loadURL('http://127.0.0.1:3000/');
        await tick();
        tauriHost.handleWindowEvent({ window: view.webContents.label, event: 'loaded', url: 'http://127.0.0.1:3000/' });
        await loading;

        const heard: Array<{ sender: unknown; sameFrame: boolean; target: unknown }> = [];
        tauriHost.ipcMain.on(SCENE_OPEN_IN_EDITOR_CHANNEL, (event, target) => {
            heard.push({ sender: event.sender, sameFrame: event.senderFrame === event.sender.mainFrame, target });
        });
        const url = 'http://127.0.0.1:3000/';
        tauriHost.handleSceneMessage({ webview: view.webContents.label, url, message: { type: 'open-in-editor', target: { path: 'src/a.ts', line: 2 } } });
        tauriHost.handleSceneMessage({ webview: view.webContents.label, url, message: { type: 'open-in-editor', target: { path: '' } } });
        tauriHost.handleSceneMessage({ webview: 'main', url, message: { type: 'open-in-editor', target: { path: 'src/b.ts' } } });
        assert.deepEqual(heard, [{ sender: view.webContents, sameFrame: true, target: { path: 'src/a.ts', line: 2 } }]);

        const answer = view.webContents.executeJavaScript('1 + 1', true);
        await tick();
        const evaluation = sent.find((message) => message.method === 'host.scene.eval');
        const id = /reply\("([0-9a-f-]+)"/.exec(String(evaluation?.params['script']))?.[1] ?? '';
        assert.ok(id);
        // Another view cannot answer for this one.
        tauriHost.handleSceneMessage({ webview: 'scene-999', url, message: { type: 'eval-result', id, ok: true, value: 'forged' } });
        tauriHost.handleSceneMessage({ webview: view.webContents.label, url, message: { type: 'eval-result', id, ok: true, value: 2 } });
        assert.equal(await answer, 2);
    });
});

describe('the scene view leaves the keyboard where it is (#578)', () => {
    it('builds the scene webview unfocused (Tauri focuses a new webview by default)', () => {
        const rust = fs.readFileSync(path.join(import.meta.dirname, '..', 'src-tauri', 'src', 'scene.rs'), 'utf8');
        const builder = /WebviewBuilder::new\(&label[\s\S]*?;\r?\n/.exec(rust)?.[0] ?? '';
        assert.ok(builder.length > 0, 'scene.rs builds the scene with WebviewBuilder::new');
        assert.match(builder, /\.focused\(false\)/);
        assert.doesNotMatch(rust, /\.set_focus\(\)/, 'nothing in scene.rs moves the keyboard into the scene');
    });
});
