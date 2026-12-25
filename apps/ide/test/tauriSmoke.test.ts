import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';
import { WEBVIEW_EVAL_REPLY, WEBVIEW_EVAL_RESULT_CHANNEL, replyingEvalScript, toWebviewEvalResult, webviewEvalScript } from '../src/shared/webviewEval.ts';
import { evaluateNativeProbe, NATIVE_PROBE_MESSAGE_BOX, withThemeReport, type NativeProbe } from '../src/sidecar/smokeRun.ts';
import { messageBoxRequest } from '../src/sidecar/messageBox.ts';
import { VSIX_PROBE, answerVsixDialogs, evaluateVsix, vsixArgument, type VsixProbe } from '../src/main/vsixProbe.ts';
import { withProgramInput } from '../src/main/smokeProgramInput.ts';
import type { SmokeResult } from '../src/main/smoke.ts';

const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8');
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Sent {
    readonly id?: number;
    readonly method: string;
    readonly params: Record<string, unknown>;
}

function fakeCore(): Sent[] {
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
    return sent;
}

describe('Scripts run in an app page on Tauri (#489)', () => {
    it('wraps an expression and answers its awaited value through the bridge\'s reply', async () => {
        const replies: unknown[][] = [];
        const page = { [WEBVIEW_EVAL_REPLY]: (...args: unknown[]) => replies.push(args), document: { title: 'Code-XR' } };
        const context = vm.createContext({ window: page, document: page.document, Promise });
        const id = 'aaaaaaaa-2222-3333-4444-555555555555';
        vm.runInContext(webviewEvalScript(id, '(async () => document.title)()'), context);
        vm.runInContext(webviewEvalScript(id.replace('a', 'b'), "(location.href = 'x', true)"), context);
        await tick();
        assert.deepEqual(replies.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
            [id, true, 'Code-XR'],
            [id.replace('a', 'b'), false, 'location is not defined'],
        ]);
        assert.throws(() => webviewEvalScript('nope', '1'), /Not an evaluation id/);
        assert.throws(() => replyingEvalScript('a.b', id, '1'), /Not a reply function name/);
        assert.deepEqual(toWebviewEvalResult({ id, ok: true }), { id, ok: true, value: null });
        assert.equal(toWebviewEvalResult({ id: 'x', ok: true }), null);
        assert.equal(toWebviewEvalResult({ id, ok: 'yes' }), null);
    });

    it('executeJavaScript asks the core to evaluate in that window and resolves on that window\'s answer only', async () => {
        const sent = fakeCore();
        const win = tauriHost.TauriBrowserWindow.adopt('smoke-eval');
        const other = tauriHost.TauriBrowserWindow.adopt('smoke-other');
        const answered = win.webContents.executeJavaScript('1 + 1');
        await tick();
        const request = sent.find((message) => message.method === 'host.webview.eval');
        assert.equal(request?.params['window'], 'smoke-eval');
        const id = /reply\("([0-9a-f-]+)"/.exec(String(request?.params['script']))?.[1] ?? '';
        assert.match(id, /^[0-9a-f-]{36}$/);
        assert.match(String(request?.params['script']), /window\.__codexrEvalReply/);
        // Another window cannot answer it; a webview nobody knows is refused; neither reaches ipcMain.
        assert.equal(await tauriHost.handleInvoke({ window: other.label, url: 'codexr://app/index.html', channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: [{ id, ok: true, value: 'forged' }] }), null);
        await assert.rejects(tauriHost.handleInvoke({ window: 'nobody', url: 'codexr://app/index.html', channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: [{ id, ok: true, value: 3 }] }), /Malformed evaluation result/);
        await assert.rejects(tauriHost.handleInvoke({ window: win.label, url: 'codexr://app/index.html', channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: ['junk'] }), /Malformed evaluation result/);
        await tauriHost.handleInvoke({ window: win.label, url: 'codexr://app/index.html', channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: [{ id, ok: true, value: 2 }] });
        assert.equal(await answered, 2);

        const failing = win.webContents.executeJavaScript('missing.thing');
        await tick();
        const second = sent.filter((message) => message.method === 'host.webview.eval').at(-1);
        const secondId = /reply\("([0-9a-f-]+)"/.exec(String(second?.params['script']))?.[1] ?? '';
        await tauriHost.handleInvoke({ window: win.label, url: 'codexr://app/index.html', channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: [{ id: secondId, ok: false, value: 'missing is not defined' }] });
        await assert.rejects(failing, /missing is not defined/);
    });

    it('the bridge defines the reply and sends it on the result channel; the core has the three smoke operations', () => {
        const bridge = read('src/bridge/index.ts');
        assert.match(bridge, /defineProperty\(window, WEBVIEW_EVAL_REPLY/);
        assert.match(bridge, /calls\.send\(WEBVIEW_EVAL_RESULT_CHANNEL,/, 'stamped like every call (#497)');
        const host = read('src-tauri/src/host.rs');
        for (const op of ['webview.eval', 'stdout.line', 'smoke.native']) {
            assert.ok(host.includes(`"${op}" =>`), op);
        }
        // The result channel is never an ipcMain handler: the renderer's allow-list does not carry it.
        assert.ok(!read('src/main/security.ts').includes(WEBVIEW_EVAL_RESULT_CHANNEL));
        // The smoke run is a smoke run on Tauri too, and no longer a normal session.
        // #499: index.ts hands the run to session.ts, loaded once the window's policy is sent.
        const sidecar = read('src/sidecar/index.ts') + read('src/sidecar/session.ts');
        assert.ok(!sidecar.includes('not yet on Tauri (R11)'));
        assert.match(sidecar, /isSmoke,/);
    });
});

const healthyNative: NativeProbe = {
    menu: ['File', 'Edit', 'View', 'Go', 'Window', 'Help'],
    messageBox: { buttons: ['Alpha', 'Beta', 'Gamma', 'Cancel'], defaultId: 0, cancelId: 3, nativeReady: true },
    migration: { marker: {}, markerWritten: false, localStorageScript: false },
};

describe('The Tauri smoke run\'s native probe (#489: R9, R10)', () => {
    it('passes a healthy core and names what is wrong otherwise', () => {
        assert.deepEqual(evaluateNativeProbe(healthyNative), []);
        assert.deepEqual(evaluateNativeProbe({ ...healthyNative, menu: ['Code-XR IDE', ...healthyNative.menu] }), [], 'the macOS app menu comes first');
        assert.deepEqual(evaluateNativeProbe(null), ['the core did not answer the native probe']);
        assert.match(evaluateNativeProbe({ ...healthyNative, menu: [] })[0] ?? '', /lacks File, Edit, View, Help/);
        assert.match(evaluateNativeProbe({ ...healthyNative, messageBox: { ...healthyNative.messageBox, cancelId: 1 } })[0] ?? '', /message box/);
        assert.match(evaluateNativeProbe({ ...healthyNative, messageBox: { ...healthyNative.messageBox, nativeReady: false } })[0] ?? '', /not available/);
        for (const migration of [{ marker: { version: 1 }, markerWritten: false, localStorageScript: false }, { marker: {}, markerWritten: true, localStorageScript: false }, { marker: {}, markerWritten: false, localStorageScript: true }, { marker: null, markerWritten: false, localStorageScript: false }]) {
            assert.match(evaluateNativeProbe({ ...healthyNative, migration })[0] ?? '', /profile migration/, JSON.stringify(migration));
        }
    });

    it('adds what the core did to a failed theme check, and only to it (#489)', () => {
        const theme = { applied: [{ set: 'dark', window: 'dark', webviews: [{ webview: 'main', inPrivate: false, set: 'dark', reads: 'dark' }] }], window: 'light', webviews: null };
        const failures = ['the theme picker did not switch the theme ({"previewed":false}, saw {})', 'the Output panel did not show the logs ({})'];
        const reported = withThemeReport(failures, { ...healthyNative, theme });
        assert.equal(reported[0], `${failures[0]}; the core: ${JSON.stringify(theme)}`);
        assert.equal(reported[1], failures[1]);
        assert.match(withThemeReport(failures, null)[0] ?? '', /the core: "no report"$/);
        assert.deepEqual(withThemeReport([], null), []);
        // The prefix withThemeReport looks for is the one evaluateSmoke writes.
        assert.ok(read('src/main/smoke.ts').includes('`the theme picker did not switch the theme ('));
    });

    it('asks the core to parse the request the sidecar would send for a real dialog', () => {
        const request = messageBoxRequest(null, NATIVE_PROBE_MESSAGE_BOX);
        assert.equal(request.cancelId, 3, 'the default: the button labelled Cancel');
        assert.equal(request.defaultId, 0);
        assert.equal(request.kind, 'question');
    });
});

const healthyVsix: VsixProbe = {
    folderOpened: true,
    installed: { id: 'amontesl.code-xr', version: '1.2.1' },
    installError: null,
    treeRows: ['SERVERS Disabled', 'ANALYSIS Disabled'],
    extensionLog: ['[INFO] [amontesl.code-xr] Activated in 120 ms'],
    error: null,
};

describe('The Code-XR extension in the Tauri build (#262 on #489)', () => {
    it('waits until the extension says that it activated: its tree shows before', async () => {
        const page = globalThis as unknown as Record<string, unknown>;
        let asked = 0;
        page.document = { querySelector: () => ({ click: () => undefined }), querySelectorAll: () => healthyVsix.treeRows.map((row) => ({ getAttribute: () => row })) };
        page.window = {
            codexr: {
                workspace: { current: async () => ({}), setTrust: async () => undefined },
                extensions: { installVsix: async () => ({ ok: true, extension: healthyVsix.installed }) },
                output: { lines: async () => (++asked < 3 ? [] : healthyVsix.extensionLog) },
            },
        };
        try {
            const probe = await vm.runInThisContext(VSIX_PROBE) as VsixProbe;
            assert.deepEqual(evaluateVsix(probe, 'linux').failures, []);
        } finally {
            delete page.document;
            delete page.window;
        }
    });

    it('reads its flag and checks what vsixE2e.mjs reports', () => {
        assert.equal(vsixArgument(['--codexr-smoke', '--codexr-smoke-vsix=/tmp/x.vsix']), '/tmp/x.vsix');
        assert.equal(vsixArgument(['--codexr-smoke', '--codexr-smoke-vsix=']), null);
        assert.equal(vsixArgument(['--codexr-smoke']), null);
        assert.deepEqual(evaluateVsix(healthyVsix, 'linux').failures, []);
        assert.ok(evaluateVsix(healthyVsix, 'linux').ok);
        assert.deepEqual(evaluateVsix(null, 'linux').failures, ['the renderer probe did not run']);
        assert.deepEqual(evaluateVsix({ ...healthyVsix, treeRows: ['SERVERS'] }, 'linux').failures, ['the Code-XR tree has no ANALYSIS section']);
        assert.deepEqual(evaluateVsix({ ...healthyVsix, installed: null, installError: 'bad zip', treeRows: [] }, 'linux').failures, ['install failed: bad zip']);
        const log = [...healthyVsix.extensionLog, '[WARN] amontesl.code-xr uses vscode.env.foo, which the Code-XR IDE does not implement yet'];
        assert.deepEqual(evaluateVsix({ ...healthyVsix, extensionLog: log }, 'linux').failures, ['missing API: vscode.env.foo, which the Code-XR IDE does not implement yet']);
        assert.deepEqual(evaluateVsix({ ...healthyVsix, extensionLog: [] }, 'linux').failures, ['the extension did not activate']);
    });

    it('answers the file dialog with the package, yes to installing it, and no to anything about Python', async () => {
        const dialog = { showMessageBox: async () => ({ response: 9, checkboxChecked: false }), showOpenDialog: async () => ({ canceled: true, filePaths: [] as string[] }) };
        answerVsixDialogs(dialog, '/tmp/code-xr.vsix');
        assert.deepEqual(await dialog.showOpenDialog(), { canceled: false, filePaths: ['/tmp/code-xr.vsix'] });
        const show = dialog.showMessageBox as unknown as (first: unknown, second?: unknown) => Promise<{ response: number }>;
        assert.equal((await show({ id: 1 }, { message: 'Install Code-XR from code-xr.vsix?', cancelId: 1 })).response, 0);
        assert.equal((await show({ message: 'Set up the Python virtual environment?', cancelId: 2 })).response, 2);
    });
});

describe('The smoke verdict with typing into programs (both shells)', () => {
    const smoke: SmokeResult = { ok: true, failures: [], probe: null, terminal: null, navigationBlocked: true, platform: 'linux' };
    const answered = { name: 'native', prompted: true, answered: true, output: 'got:codexr-ping' };
    const silentNode = { name: 'node-in-ide', prompted: false, answered: false, output: '' };
    it('requires every case except the IDE\'s executable as Node on Windows', () => {
        assert.equal(withProgramInput(smoke, [answered, silentNode], 'linux').ok, false);
        assert.equal(withProgramInput(smoke, [answered, silentNode], 'win32').ok, true);
        assert.equal(withProgramInput(smoke, [{ ...answered, answered: false }], 'win32').failures.length, 1);
        assert.deepEqual(withProgramInput(smoke, [answered], 'linux').programInput, [answered]);
    });
});
