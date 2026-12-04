/**
 * Extensions' webviews on the Tauri build (#484, R6 of epic #477): where
 * Electron answers `codexr-webview://` with `protocol.handle`
 * (src/main/extensions/webviewServer.ts), the sidecar answers in one of two
 * ways, both from the same registry (webviewRegistry.ts), so the rules (the
 * page with its bootstrap, files only inside `localResourceRoots`) do not
 * change:
 *
 * - Linux and macOS: the Rust core registers the `codexr-webview` scheme
 *   (src-tauri/src/webviews.rs) and asks `webview.resolve` here for each
 *   request. The origin is `codexr-webview://<id>`, as on Electron.
 * - Windows: WebView2 has no custom schemes; it reaches every one as a
 *   single `http://<scheme>.localhost` origin, which would put all webviews
 *   in one origin. So the sidecar serves them on a loopback port, one host
 *   name per webview: `http://<id>.localhost:<port>`. Chromium resolves
 *   `*.localhost` to loopback itself. The Host header must name a known
 *   webview on this port exactly, so a DNS-rebound page (Host: its own name)
 *   gets a 404.
 *
 * `CODEXR_WEBVIEW_LOOPBACK=1` uses the loopback server on any OS (to try the
 * Windows path where `*.localhost` resolves); `0` never uses it.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { configureWebviewOrigins, webviewHttpAnswer, type WebviewHttpAnswer } from '../main/extensions/webviewRegistry.ts';
import { SCHEME_ORIGINS, type WebviewOrigins } from '../shared/extensionWebviewProtocol.ts';

/** Whether this shell serves webviews on loopback (see above). */
export function wantsLoopbackWebviews(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
    const forced = env['CODEXR_WEBVIEW_LOOPBACK'];
    if (forced === '1' || forced === '0') {
        return forced === '1';
    }
    return platform === 'win32';
}

/** Answers one request of the loopback server. */
export function answerLoopbackRequest(request: http.IncomingMessage, response: http.ServerResponse, windows = process.platform === 'win32'): void {
    const host = request.headers.host;
    const target = request.url ?? '';
    let answer: WebviewHttpAnswer;
    if (!host || !target.startsWith('/') || target.startsWith('//')) {
        answer = webviewHttpAnswer('GET', 'about:blank', windows);
    } else {
        answer = webviewHttpAnswer(request.method ?? 'GET', `http://${host}${target}`, windows);
    }
    response.writeHead(answer.status, answer.headers);
    if (request.method === 'HEAD') {
        response.end();
    } else if (answer.file !== undefined) {
        fs.createReadStream(answer.file)
            .on('error', () => response.destroy())
            .pipe(response);
    } else {
        response.end(answer.body ?? '');
    }
}

/** Starts a loopback server on 127.0.0.1 (a free port) and answers webviews on it. */
export async function startLoopbackWebviewServer(windows = process.platform === 'win32'): Promise<{ server: http.Server; origins: WebviewOrigins }> {
    const server = http.createServer((request, response) => answerLoopbackRequest(request, response, windows));
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    // It never keeps the sidecar alive on its own.
    server.unref();
    return { server, origins: { kind: 'loopback', port: (server.address() as AddressInfo).port } };
}

/**
 * Sets up webview serving for this shell and answers how origins are spelt
 * (the workbench's `frame-src` and the extension host need it). Never throws:
 * if the loopback server cannot start, webviews stay on the scheme, which
 * Linux and macOS serve and Windows answers with 404 (logged).
 */
export async function startWebviewServing(loopback: boolean, warn: (message: string) => void): Promise<WebviewOrigins> {
    let origins: WebviewOrigins = SCHEME_ORIGINS;
    if (loopback) {
        try {
            origins = (await startLoopbackWebviewServer()).origins;
        } catch (error) {
            warn(`Extension webviews: the loopback server did not start (${String(error)}); they will not load.`);
        }
    }
    configureWebviewOrigins(origins);
    return origins;
}

/**
 * The core's `codexr-webview` scheme handler asks this for each request
 * (`{ method, url }`); it answers the status, the headers and either the
 * page (`body`) or a file the core reads (`file`).
 */
export function handleWebviewRequest(params: unknown): WebviewHttpAnswer {
    const { method, url } = (params ?? {}) as { method?: unknown; url?: unknown };
    return webviewHttpAnswer(typeof method === 'string' ? method : 'GET', typeof url === 'string' ? url : '');
}
