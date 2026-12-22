import { randomInt, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import type { Duplex } from 'stream';
import { GeneratedHttpsCertificateManager } from './generatedHttpsCertificateManager';
import { buildTlsServerOptions } from './httpsTlsOptions';
import { PortManager } from './portManager';
import type { CoreContext } from '../host/hostPaths';

/**
 * A second door to a scene that is already served (#1151, `/code-xr vr`): an
 * HTTPS listener on every network interface that hands its requests and its
 * WebSocket upgrades to the scene's own HTTP server. The scene, its room and
 * the pages open on this computer stay as they are, and a headset joins them.
 *
 * It is HTTPS because WebXR needs a secure page, which plain HTTP is only on
 * this computer; and a listener of its own because the first one is bound to
 * 127.0.0.1 and a bound address cannot change.
 *
 * Only for who has the link (#1181): its path is a key, exchanged for a
 * cookie. Anybody else on the network, a café's included, finds a page that
 * says nothing about the project.
 */
interface NetworkListener {
    readonly port: number;
    close(): void;
}

interface NetworkListenerOptions {
    readonly context: CoreContext;
    /** Where the search for a free port starts. */
    readonly fromPort: number;
    /** The path of the link that lets in (`createNetworkKey`). */
    readonly key: string;
    onRequest(request: http.IncomingMessage, response: http.ServerResponse): void;
    onUpgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void;
}

/** Letters and digits nobody mistakes for another when they type the link in a headset. */
const KEY_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const KEY_LENGTH = 8;
const KEY_COOKIE = 'codexr_network';
/** What a page's open connections get to say goodbye when the network is closed. */
const CLOSE_GRACE_MS = 1000;

export const createNetworkKey = (): string => Array.from({ length: KEY_LENGTH }, () => KEY_LETTERS[randomInt(KEY_LETTERS.length)]).join('');

function sameKey(given: string, key: string): boolean {
    const [a, b] = [Buffer.from(given.toLowerCase()), Buffer.from(key)];
    return a.length === b.length && timingSafeEqual(a, b);
}

function hasCookie(request: http.IncomingMessage, key: string): boolean {
    return (request.headers.cookie ?? '').split(';').some((entry) => {
        const [name, value = ''] = entry.trim().split('=');
        return name === KEY_COOKIE && sameKey(value, key);
    });
}

/** Whether the request may go on to the scene; answered here when it may not. */
function letIn(request: http.IncomingMessage, response: http.ServerResponse, key: string): boolean {
    const path = (request.url ?? '/').split('?')[0].replace(/^\/|\/$/g, '');
    if (sameKey(path, key)) {
        response.writeHead(302, {
            Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': `${KEY_COOKIE}=${key}; Path=/; Secure; HttpOnly; SameSite=Lax`,
        });
        response.end();
        return false;
    }
    if (hasCookie(request, key)) {
        return true;
    }
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end('This Code-XR scene opens only with its whole link or its QR code. Ask the person who shares it.');
    return false;
}

async function openNetworkListener(options: NetworkListenerOptions): Promise<NetworkListener> {
    const { certPath, keyPath } = await new GeneratedHttpsCertificateManager(options.context).ensureDefaultCertificatePair();
    const [cert, key] = await Promise.all([fs.promises.readFile(certPath, 'utf8'), fs.promises.readFile(keyPath, 'utf8')]);
    const port = await PortManager.findPortNear(options.fromPort);
    const server = https.createServer(buildTlsServerOptions(cert, key), (request, response) => {
        if (letIn(request, response, options.key)) {
            options.onRequest(request, response);
        }
    });
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        if (hasCookie(request, options.key)) {
            options.onUpgrade(request, socket, head);
        } else {
            socket.destroy();
        }
    });
    // A WebSocket is not one of the server's connections any more: closeAllConnections would leave it open.
    const sockets = new Set<Duplex>();
    server.on('connection', (socket: Duplex) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => {
            server.off('error', reject);
            resolve();
        });
    });
    return {
        port,
        close: () => {
            server.close(() => undefined);
            server.closeAllConnections();
            setTimeout(() => sockets.forEach((socket) => socket.destroy()), CLOSE_GRACE_MS).unref();
        },
    };
}

/** A scene's own listener: open or not, and which requests came through it. */
export class NetworkAccess {
    private listener: NetworkListener | null = null;
    private readonly requests = new WeakSet<http.IncomingMessage>();

    /** The port; the one it already has when it is open. `running`: whether the scene is, asked again once the listener is ready. */
    public async open(options: Omit<NetworkListenerOptions, 'context'> & { context?: CoreContext }, running: () => boolean): Promise<number> {
        const { context } = options;
        if (!context || !running()) {
            throw new Error('SERVER: Only a running scene can be opened to the network');
        }
        const listener = this.listener ?? await openNetworkListener({
            ...options, context,
            onRequest: (request, response) => {
                this.requests.add(request);
                options.onRequest(request, response);
            },
            onUpgrade: (request, socket, head) => {
                this.requests.add(request);
                options.onUpgrade(request, socket, head);
            },
        });
        if (!running()) {
            listener.close();
            throw new Error('SERVER: The scene stopped while it was being opened to the network');
        }
        this.listener = listener;
        return listener.port;
    }

    public brought(request: http.IncomingMessage): boolean {
        return this.requests.has(request);
    }

    /** `goodbye` runs first, while who came in this way is still connected. False when it was not open. */
    public close(goodbye?: () => void): boolean {
        const listener = this.listener;
        this.listener = null;
        if (listener) {
            goodbye?.();
            listener.close();
        }
        return !!listener;
    }
}
