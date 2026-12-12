import * as http from 'http';
import * as net from 'net';
import { isLocalPreviewUrl } from '../../../core/agent-prompts/pageElements';
import { pagePickerScript } from '../../../core/agent-prompts/pagePicker';

/**
 * #949 (M9): the VS Code extension's local preview proxy. A webview panel
 * cannot put a script into a cross-origin <iframe>, so the panel's frame
 * shows the development server through this proxy, on a loopback port of its
 * own: every request goes to the dev server unchanged (WebSocket upgrades
 * too, for hot reload), and HTML pages get the shared core's element picker
 * (core/agent-prompts/pagePicker.ts) as their first script.
 *
 * The picker talks to the panel only: it takes "arm"/"disarm" from its
 * parent frame and posts each pick or cancel to it. The panel checks what
 * arrives (`toPageElementInput`) before anything is copied.
 *
 * What the proxy changes, on HTML responses only: the picker script, and no
 * Content-Security-Policy or X-Frame-Options header (the first would block
 * the picker's inline script, the second the panel's frame). Redirects to
 * the dev server come back through the proxy. Absolute URLs inside a page
 * still name the dev server and are loaded from it directly.
 */

/** The message type the picker and the panel exchange through `postMessage`. */
export const PICKER_MESSAGE = 'codexr-page-picker';

/** The picker as the proxy injects it: armed and disarmed by the panel, its messages posted to the panel. */
export function proxiedPickerScript(): string {
    const deliver = `(message) => window.parent.postMessage({ type: ${JSON.stringify(PICKER_MESSAGE)}, message }, '*')`;
    const listen = `window.addEventListener('message', (event) => {
  if (event.source !== window.parent || !event.data || event.data.type !== ${JSON.stringify(PICKER_MESSAGE)}) { return; }
  const picker = window.__codexrPagePicker;
  if (!picker) { return; }
  if (event.data.command === 'arm') { picker.arm(); } else if (event.data.command === 'disarm') { picker.disarm(); }
});`;
    return `${pagePickerScript(deliver)}\n${listen}`;
}

/** `html` with `script` as its first script: after `<head>`, or after `<html>`, or at the start. */
export function injectScript(html: string, script: string): string {
    const tag = `<script>${script.replace(/<\/script/gi, '<\\/script')}</script>`;
    const head = /<head\b[^>]*>/i.exec(html);
    if (head) {
        return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
    }
    const root = /<html\b[^>]*>/i.exec(html);
    if (root) {
        return html.slice(0, root.index + root[0].length) + tag + html.slice(root.index + root[0].length);
    }
    return tag + html;
}

/** A redirect's Location: one on the dev server comes back through the proxy. */
export function rewriteLocation(location: string, target: string, proxy: string): string {
    try {
        const resolved = new URL(location, target);
        return resolved.origin === new URL(target).origin ? `${proxy}${resolved.pathname}${resolved.search}${resolved.hash}` : location;
    } catch {
        return location;
    }
}

/** An address of the proxy as the same address on the dev server (what a picked element's page is). */
export function targetUrlOf(proxied: string, target: string): string | null {
    try {
        const url = new URL(proxied);
        const real = new URL(`${url.pathname}${url.search}${url.hash}`, new URL(target).origin);
        return isLocalPreviewUrl(real.href) ? real.href : null;
    } catch {
        return null;
    }
}

export interface LocalPreviewProxy {
    /** `http://127.0.0.1:<port>`, no trailing slash. */
    readonly origin: string;
    /** The dev server's origin. */
    readonly target: string;
    close(): Promise<void>;
}

const DROPPED_RESPONSE_HEADERS = new Set(['content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'content-length', 'content-encoding', 'transfer-encoding']);

/** Passes a WebSocket upgrade to the dev server byte for byte; the socket is tracked so the proxy can close it. */
function tunnelUpgrade(target: URL, tunnels: Set<net.Socket>, request: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    tunnels.add(socket);
    socket.on('close', () => tunnels.delete(socket));
    const upstream = net.connect(Number(target.port || 80), target.hostname.replace(/^\[|\]$/g, ''), () => {
        const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
        for (let i = 0; i < request.rawHeaders.length; i += 2) {
            const name = request.rawHeaders[i] ?? '';
            lines.push(`${name}: ${name.toLowerCase() === 'host' ? target.host : request.rawHeaders[i + 1] ?? ''}`);
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
        upstream.write(head);
        socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
}

/** Starts a proxy for the dev server at `targetUrl` (a page on this computer only). */
export function startLocalPreviewProxy(targetUrl: string): Promise<LocalPreviewProxy> {
    if (!isLocalPreviewUrl(targetUrl)) {
        return Promise.reject(new Error(`Only pages on this computer can be previewed (localhost, 127.0.0.1, [::1]): ${targetUrl}`));
    }
    const target = new URL(targetUrl);
    const script = proxiedPickerScript();
    let proxyOrigin = '';
    const server = http.createServer((request, response) => {
        const headers = { ...request.headers, host: target.host, 'accept-encoding': 'identity' };
        delete headers['origin'];
        delete headers['referer'];
        const upstream = http.request({ protocol: 'http:', hostname: target.hostname.replace(/^\[|\]$/g, ''), port: target.port || 80, method: request.method, path: request.url, headers }, (answer) => {
            const isHtml = /text\/html/i.test(String(answer.headers['content-type'] ?? ''));
            const out: http.OutgoingHttpHeaders = {};
            for (const [name, value] of Object.entries(answer.headers)) {
                if (value !== undefined && !(isHtml && DROPPED_RESPONSE_HEADERS.has(name)) && name !== 'location') {
                    out[name] = value;
                }
            }
            if (typeof answer.headers.location === 'string') {
                out['location'] = rewriteLocation(answer.headers.location, target.href, proxyOrigin);
            }
            if (!isHtml) {
                response.writeHead(answer.statusCode ?? 502, out);
                answer.pipe(response);
                return;
            }
            const chunks: Buffer[] = [];
            answer.on('data', (chunk: Buffer) => chunks.push(chunk));
            answer.on('end', () => {
                const body = Buffer.from(injectScript(Buffer.concat(chunks).toString('utf8'), script), 'utf8');
                response.writeHead(answer.statusCode ?? 200, { ...out, 'content-length': body.length, 'cache-control': 'no-store' });
                response.end(body);
            });
        });
        upstream.on('error', (error) => {
            if (!response.headersSent) {
                response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            }
            response.end(`Code-XR preview: ${target.origin} did not answer (${error.message}). Is the dev server running?`);
        });
        request.pipe(upstream);
    });
    // Hot reload: WebSocket upgrades go to the dev server byte for byte (closed with the proxy).
    const tunnels = new Set<net.Socket>();
    server.on('upgrade', (request: http.IncomingMessage, socket: net.Socket, head: Buffer) => tunnelUpgrade(target, tunnels, request, socket, head));
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address() as net.AddressInfo;
            proxyOrigin = `http://127.0.0.1:${address.port}`;
            resolve({
                origin: proxyOrigin,
                target: target.origin,
                close: () => new Promise((done) => {
                    server.close(() => done());
                    server.closeAllConnections?.();
                    for (const socket of tunnels) {
                        socket.destroy();
                    }
                }),
            });
        });
    });
}
