import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_METHODS, MAIN_METHODS, RpcEndpoint, type HostInitData } from '../src/shared/extensionHostProtocol.ts';
import {
    parseWebviewOrigins, SCHEME_ORIGINS, webviewFrameSources, webviewIdOfUrl, webviewOrigin, webviewResourcePath, webviewResourceUrl, type WebviewHostEvent, type WebviewOrigins,
} from '../src/shared/extensionWebviewProtocol.ts';
import { configureWebviewOrigins, webviewHttpAnswer, webviewOrigins, webviewServer } from '../src/main/extensions/webviewRegistry.ts';
import { buildContentSecurityPolicy } from '../src/main/security.ts';
import { handleWebviewRequest, startLoopbackWebviewServer, wantsLoopbackWebviews } from '../src/sidecar/webviews.ts';

/** #484: extensions' webviews on the Tauri build (the core's scheme on Linux and macOS, a loopback port on Windows). */

const ID = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const LOOPBACK: WebviewOrigins = { kind: 'loopback', port: 4123 };
const WINDOWS = process.platform === 'win32';
const uriPath = (file: string): string => (WINDOWS ? `/${file.replace(/\\/g, '/')}` : file);
const options = (roots: string[]) => ({ enableScripts: true, enableForms: true, enableCommandUris: false, localResourceRoots: roots });

let tmp = '';
before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-tauri-webviews-')));
});
after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => {
    configureWebviewOrigins(SCHEME_ORIGINS);
    webviewServer.disposeOwner(1);
});

describe('webview origins (#484)', () => {
    it('spells one origin per webview on the scheme and on loopback', () => {
        assert.equal(webviewOrigin(ID), `codexr-webview://${ID}`, 'the default is Electron\'s');
        assert.equal(webviewOrigin(ID, SCHEME_ORIGINS), `codexr-webview://${ID}`);
        assert.equal(webviewOrigin(ID, LOOPBACK), `http://${ID}.localhost:4123`);
        const url = webviewResourceUrl(ID, '/home/me/my ext/a#1.js', LOOPBACK);
        assert.equal(url, `http://${ID}.localhost:4123/file/home/me/my%20ext/a%231.js`);
        assert.equal(webviewResourcePath(new URL(url).pathname, false), '/home/me/my ext/a#1.js');
        assert.deepEqual(webviewFrameSources(SCHEME_ORIGINS), ['codexr-webview:']);
        assert.deepEqual(webviewFrameSources(LOOPBACK), ['http://*.localhost:4123']);
    });

    it('finds the webview of a request URL only on the configured origins', () => {
        const id = (text: string, origins: WebviewOrigins): string | null => webviewIdOfUrl(new URL(text), origins);
        assert.equal(id(`codexr-webview://${ID}/index.html`, SCHEME_ORIGINS), ID);
        assert.equal(id(`http://${ID}.localhost:4123/index.html`, LOOPBACK), ID);
        assert.equal(id(`http://${ID}.localhost:4123/index.html`, SCHEME_ORIGINS), null);
        assert.equal(id(`codexr-webview://${ID}/index.html`, LOOPBACK), null);
        assert.equal(id(`http://${ID}.localhost:4124/`, LOOPBACK), null, 'another port');
        assert.equal(id(`https://${ID}.localhost:4123/`, LOOPBACK), null);
        assert.equal(id(`http://${ID}.example.com:4123/`, LOOPBACK), null);
        assert.equal(id(`http://x.${ID}.localhost:4123/`, LOOPBACK), null);
        assert.equal(id(`http://u:p@${ID}.localhost:4123/`, LOOPBACK), null);
        assert.equal(id('http://127.0.0.1:4123/', LOOPBACK), null);
        assert.equal(id(`codexr-webview://${ID.toUpperCase()}/`, SCHEME_ORIGINS), null, 'a custom scheme keeps the host as written');
        assert.equal(id('codexr-webview://evil/', SCHEME_ORIGINS), null);
        assert.equal(id(`codexr-webview://${ID}:9/`, SCHEME_ORIGINS), null);
    });

    it('checks the origins handed to the extension host', () => {
        assert.deepEqual(parseWebviewOrigins({ kind: 'scheme' }), SCHEME_ORIGINS);
        assert.deepEqual(parseWebviewOrigins({ kind: 'loopback', port: 4123 }), LOOPBACK);
        for (const bad of [null, 'scheme', { kind: 'loopback' }, { kind: 'loopback', port: 0 }, { kind: 'loopback', port: 70000 }, { kind: 'loopback', port: 1.5 }, { kind: 'other' }]) {
            assert.equal(parseWebviewOrigins(bad), null, JSON.stringify(bad));
        }
    });

    it('frames webviews where the shell serves them', () => {
        assert.match(buildContentSecurityPolicy(), /frame-src codexr-webview:(;|$)/, 'Electron unchanged');
        assert.match(buildContentSecurityPolicy({ frameSources: webviewFrameSources(LOOPBACK) }), /frame-src http:\/\/\*\.localhost:4123(;|$)/);
    });

    it('serves on loopback only on Windows, unless forced', () => {
        assert.equal(wantsLoopbackWebviews('win32', {}), true);
        assert.equal(wantsLoopbackWebviews('linux', {}), false);
        assert.equal(wantsLoopbackWebviews('darwin', {}), false);
        assert.equal(wantsLoopbackWebviews('linux', { CODEXR_WEBVIEW_LOOPBACK: '1' }), true);
        assert.equal(wantsLoopbackWebviews('win32', { CODEXR_WEBVIEW_LOOPBACK: '0' }), false);
        assert.equal(wantsLoopbackWebviews('win32', { CODEXR_WEBVIEW_LOOPBACK: 'yes' }), true, 'anything else keeps the default');
    });
});

describe('webview answers outside Electron (#484)', () => {
    const setUp = (): string => {
        const root = path.join(tmp, 'ext');
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'a.css'), 'body{}');
        fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
        webviewServer.create(1, ID, options([root]));
        webviewServer.setHtml(1, ID, '<html><head></head><body>hi</body></html>');
        return root;
    };

    it('answers the page with its bootstrap, files inside the roots, and 404 for the rest, with Electron\'s headers', () => {
        const root = setUp();
        const page = webviewHttpAnswer('GET', `codexr-webview://${ID}/index.html?v=1`, WINDOWS);
        assert.equal(page.status, 200);
        assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
        assert.equal(page.headers['cache-control'], 'no-store');
        assert.equal(page.headers['x-content-type-options'], 'nosniff');
        assert.match(page.body ?? '', /^<html><head><style id="_defaultStyles">.*<script nonce="[^"]+">\(\(\) => \{/s);
        assert.equal(page.file, undefined);
        const file = webviewHttpAnswer('GET', webviewResourceUrl(ID, uriPath(path.join(root, 'a.css'))), WINDOWS);
        assert.equal(file.status, 200);
        assert.equal(file.headers['content-type'], 'text/css');
        assert.equal(file.headers['access-control-allow-origin'], '*');
        assert.equal(fs.realpathSync.native(file.file ?? ''), fs.realpathSync.native(path.join(root, 'a.css')));
        assert.equal(webviewHttpAnswer('GET', webviewResourceUrl(ID, uriPath(path.join(tmp, 'secret.txt'))), WINDOWS).status, 404, 'outside the roots');
        assert.equal(webviewHttpAnswer('POST', `codexr-webview://${ID}/index.html`, WINDOWS).status, 404);
        assert.equal(webviewHttpAnswer('GET', `codexr-webview://${OTHER}/index.html`, WINDOWS).status, 404);
        assert.equal(webviewHttpAnswer('GET', 'not a url', WINDOWS).status, 404);
    });

    it('answers the core\'s scheme handler from the same registry', () => {
        setUp();
        assert.equal((handleWebviewRequest({ method: 'GET', url: `codexr-webview://${ID}/` })).status, 200);
        assert.equal((handleWebviewRequest({ method: 'GET', url: `codexr-webview://${OTHER}/` })).status, 404);
        assert.equal((handleWebviewRequest(null)).status, 404);
        configureWebviewOrigins(LOOPBACK);
        assert.equal(webviewOrigins(), LOOPBACK);
        assert.equal((handleWebviewRequest({ method: 'GET', url: `codexr-webview://${ID}/` })).status, 404, 'on loopback the scheme serves nothing');
    });

    it('serves webviews on a loopback port, one host name per webview, refusing any other Host', async () => {
        const root = setUp();
        const { server, origins } = await startLoopbackWebviewServer(WINDOWS);
        try {
            assert.equal(origins.kind, 'loopback');
            const port = origins.kind === 'loopback' ? origins.port : 0;
            configureWebviewOrigins(origins);
            const get = (host: string, target: string, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
                new Promise((resolve, reject) => {
                    const request = http.request({ host: '127.0.0.1', port, path: target, method, headers: { host } }, (response) => {
                        let body = '';
                        response.setEncoding('utf8');
                        response.on('data', (chunk: string) => (body += chunk));
                        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
                    });
                    request.on('error', reject);
                    request.end();
                });
            const host = `${ID}.localhost:${port}`;
            const page = await get(host, '/index.html?v=1');
            assert.equal(page.status, 200);
            assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
            assert.ok(page.body.includes('acquireVsCodeApi') && page.body.includes('hi'));
            const css = new URL(webviewResourceUrl(ID, uriPath(path.join(root, 'a.css')), origins));
            assert.equal(css.host, host);
            const file = await get(host, css.pathname);
            assert.equal(file.status, 200);
            assert.equal(file.body, 'body{}');
            assert.equal(file.headers['content-type'], 'text/css');
            assert.equal((await get(host, css.pathname, 'HEAD')).body, '');
            assert.equal((await get(host, new URL(webviewResourceUrl(ID, uriPath(path.join(tmp, 'secret.txt')), origins)).pathname)).status, 404);
            assert.equal((await get(`attacker.example:${port}`, '/index.html')).status, 404, 'a DNS-rebound page names its own host');
            assert.equal((await get(`127.0.0.1:${port}`, '/index.html')).status, 404);
            assert.equal((await get(`${OTHER}.localhost:${port}`, '/index.html')).status, 404, 'an unknown webview');
            assert.equal((await get(`${ID}.localhost:${port + 1}`, '/index.html')).status, 404, 'another port');
            assert.equal((await get(host, '/index.html', 'POST')).status, 404);
        } finally {
            server.close();
        }
    });
});

describe('the extension host on loopback origins (#484)', () => {
    it('gives cspSource and asWebviewUri the origins of its init data', async () => {
        const hostEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'extensionHost', 'index.ts');
        const extensionFolder = path.join(tmp, 'extensions', 'acme.loop-1.0.0');
        fs.mkdirSync(extensionFolder, { recursive: true });
        const packageJSON = { publisher: 'acme', name: 'loop', version: '1.0.0', main: 'index.js', engines: { vscode: '^1.80.0' }, contributes: { commands: [{ command: 'loop.open', title: 'Open' }] } };
        fs.writeFileSync(path.join(extensionFolder, 'package.json'), JSON.stringify(packageJSON));
        fs.writeFileSync(path.join(extensionFolder, 'index.js'), `
const vscode = require('vscode');
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand('loop.open', () => {
    const panel = vscode.window.createWebviewPanel('loop', 'Loop', vscode.ViewColumn.One, { enableScripts: true });
    return { csp: panel.webview.cspSource, uri: panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'a.js')).toString(true) };
  }));
};`);
        const child = fork(hostEntry, [], { execArgv: ['--experimental-strip-types', '--no-warnings'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'advanced' });
        const main = new RpcEndpoint((message) => child.send(message));
        child.on('message', (message) => main.receive(message));
        const events: WebviewHostEvent[] = [];
        for (const method of [MAIN_METHODS.log, MAIN_METHODS.activation, MAIN_METHODS.notImplemented, MAIN_METHODS.uiNotify]) {
            main.handle(method, () => undefined);
        }
        main.handle(MAIN_METHODS.ui, () => null);
        main.handle(MAIN_METHODS.webview, (event) => {
            events.push(event as WebviewHostEvent);
        });
        try {
            const init: HostInitData = {
                extensions: [{ id: 'acme.loop', location: extensionFolder, main: 'index.js', packageJSON, activationEvents: ['onCommand:loop.open'], extensionDependencies: [] }],
                passive: [], workspaceFolder: null, trusted: true, configuration: {},
                globalStorageRoot: path.join(tmp, 'loop-storage'), workspaceStorageRoot: null, logRoot: path.join(tmp, 'loop-logs'),
                env: { appName: 'Code-XR IDE', appRoot: tmp, appHost: 'desktop', language: 'en', machineId: 'm', sessionId: 's', uriScheme: 'codexr', shell: '/bin/sh', version: '0.0.0' },
                isDevelopment: false, documents: [], activeEditor: null,
                webviewOrigins: LOOPBACK,
            };
            await main.request(HOST_METHODS.init, init);
            const result = await main.request(HOST_METHODS.executeCommand, 'loop.open', []) as { csp: string; uri: string };
            const create = events.find((event) => event.kind === 'create');
            assert.ok(create);
            assert.equal(result.csp, `http://${create.id}.localhost:4123`);
            assert.ok(result.uri.startsWith(`http://${create.id}.localhost:4123/file/`), result.uri);
            assert.ok(result.uri.endsWith('/acme.loop-1.0.0/a.js'), result.uri);
        } finally {
            child.kill();
        }
    });
});
