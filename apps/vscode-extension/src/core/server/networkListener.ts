import { randomInt, timingSafeEqual, X509Certificate } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import type { Duplex } from 'stream';
import * as tls from 'tls';
import { GeneratedHttpsCertificateManager } from './generatedHttpsCertificateManager';
import { buildTlsServerOptions } from './httpsTlsOptions';
import { PortManager } from './portManager';
import type { CoreContext } from '../host/hostPaths';

/**
 * A second door to a scene that is already served (#1151, `/code-xr share`): a
 * listener that hands its requests and its WebSocket upgrades to the scene's
 * own HTTP server. The scene, its room and the pages open on this computer
 * stay as they are, and a headset joins them.
 *
 * It is HTTPS, unless the person wants no certificate, because WebXR needs a
 * secure page, which plain HTTP is only on this computer. The port is the scene's own (#1186): the scene listens on
 * 127.0.0.1 and this one on the computer's network addresses, so one port
 * number answers without a certificate here and with it there, and closing it leaves nothing
 * listening for the network.
 *
 * Only for who has the link (#1181): its path is a key, exchanged for a
 * cookie. Anybody else on the network, a café's included, finds a page that
 * says nothing about the project.
 */
export type NetworkCertificate =
    /** The one Code-XR makes: browsers warn about it once. */
    | { readonly kind: 'generated' }
    | { readonly kind: 'own'; readonly certPath: string; readonly keyPath: string }
    /** Plain HTTP: a headset shows the scene, but cannot enter VR. */
    | { readonly kind: 'none' };

/** How the network reaches the scene. */
export interface NetworkOpening {
    /** The scene's own port, unless another program has it on the network. */
    readonly port: number;
    /** What it serves with: `generated` in place of `own` when that one cannot be used. */
    readonly certificate: NetworkCertificate['kind'];
    /** Why the person's own certificate is not used. */
    readonly problem?: string;
    /** The names the person's certificate is for, when it is not for the address: only through them there is no warning. */
    readonly names: readonly string[];
}

interface NetworkListener {
    readonly opening: NetworkOpening;
    /** Listens on those of `addresses` it does not yet: the computer may have changed network. */
    cover(addresses: readonly string[]): Promise<void>;
    close(): void;
}

interface NetworkListenerOptions {
    readonly context: CoreContext;
    readonly certificate: NetworkCertificate;
    /** The scene's port; the next free one only when another program has it on the network. */
    readonly port: number;
    /** This computer's addresses on its networks, the likeliest first. */
    readonly addresses: readonly string[];
    /** The path of the link that lets in (`createNetworkKey`). */
    readonly key: string;
    onRequest(request: http.IncomingMessage, response: http.ServerResponse): void;
    onUpgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void;
}

/** Letters and digits nobody mistakes for another when they type the link in a headset. */
const KEY_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const KEY_LENGTH = 8;
/** Two names: a browser refuses to replace the cookie of an HTTPS page from an HTTP one of the same address. */
const KEY_COOKIE = { secure: 'codexr_network', plain: 'codexr_network_http' };
/** What a page's open connections get to say goodbye when the network is closed. */
const CLOSE_GRACE_MS = 1000;

export const createNetworkKey = (): string => Array.from({ length: KEY_LENGTH }, () => KEY_LETTERS[randomInt(KEY_LETTERS.length)]).join('');

function sameKey(given: string, key: string): boolean {
    const [a, b] = [Buffer.from(given.toLowerCase()), Buffer.from(key)];
    return a.length === b.length && timingSafeEqual(a, b);
}

const isSecure = (request: http.IncomingMessage): boolean => request.socket instanceof tls.TLSSocket;

function hasCookie(request: http.IncomingMessage, key: string): boolean {
    const cookie = isSecure(request) ? KEY_COOKIE.secure : KEY_COOKIE.plain;
    return (request.headers.cookie ?? '').split(';').some((entry) => {
        const [name, value = ''] = entry.trim().split('=');
        return name === cookie && sameKey(value, key);
    });
}

/** Whether the request may go on to the scene; answered here when it may not. */
function letIn(request: http.IncomingMessage, response: http.ServerResponse, key: string): boolean {
    const path = (request.url ?? '/').split('?')[0].replace(/^\/|\/$/g, '');
    if (sameKey(path, key)) {
        const cookie = isSecure(request) ? `${KEY_COOKIE.secure}=${key}; Path=/; Secure` : `${KEY_COOKIE.plain}=${key}; Path=/`;
        response.writeHead(302, {
            Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': `${cookie}; HttpOnly; SameSite=Lax`,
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

interface CertificatePair {
    readonly cert: string;
    readonly key: string;
}

/** The person's own pair, or why it cannot be used: a file missing, not a certificate, a key of another one. */
async function readOwnPair({ certPath, keyPath }: { readonly certPath: string; readonly keyPath: string }): Promise<CertificatePair | string> {
    if (!certPath || !keyPath) {
        return `it needs two files, and ${certPath ? 'the key is not set' : keyPath ? 'the certificate is not set' : 'neither is set'}`;
    }
    try {
        const [cert, key] = await Promise.all([fs.promises.readFile(certPath, 'utf8'), fs.promises.readFile(keyPath, 'utf8')]);
        tls.createSecureContext({ cert, key });
        return { cert, key };
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** The names a certificate is for, when it is not for `address`. */
function otherNamesOf(cert: string, address: string): string[] {
    const certificate = new X509Certificate(cert);
    return certificate.checkIP(address) ? [] : [...(certificate.subjectAltName ?? '').matchAll(/DNS:([^,\s]+)/g)].map(([, name]) => name).filter((name) => !name.includes('*'));
}

/** What to serve with; no pair for plain HTTP. */
async function certificateFor(options: NetworkListenerOptions): Promise<{ readonly pair: CertificatePair | null } & Omit<NetworkOpening, 'port'>> {
    const { certificate, context, addresses } = options;
    if (certificate.kind === 'none') {
        return { pair: null, certificate: 'none', names: [] };
    }
    const own = certificate.kind === 'own' ? await readOwnPair(certificate) : null;
    if (own && typeof own !== 'string') {
        return { pair: own, certificate: 'own', names: otherNamesOf(own.cert, addresses[0]) };
    }
    const { certPath, keyPath } = await new GeneratedHttpsCertificateManager(context).ensureDefaultCertificatePair();
    const [cert, key] = await Promise.all([fs.promises.readFile(certPath, 'utf8'), fs.promises.readFile(keyPath, 'utf8')]);
    return { pair: { cert, key }, certificate: 'generated', names: [], ...(own ? { problem: own } : {}) };
}

async function openNetworkListener(options: NetworkListenerOptions): Promise<NetworkListener> {
    const { pair, ...served } = await certificateFor(options);
    const onRequest = (request: http.IncomingMessage, response: http.ServerResponse): void => {
        if (letIn(request, response, options.key)) {
            options.onRequest(request, response);
        }
    };
    const onUpgrade = (request: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
        if (hasCookie(request, options.key)) {
            options.onUpgrade(request, socket, head);
        } else {
            socket.destroy();
        }
    };
    // A WebSocket is not one of the server's connections any more: closeAllConnections would leave it open.
    const sockets = new Set<Duplex>();
    const track = (socket: Duplex): void => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    };
    const servers = new Map<string, http.Server | https.Server>();
    const listen = async (port: number, address: string): Promise<void> => {
        const server = pair ? https.createServer(buildTlsServerOptions(pair.cert, pair.key), onRequest) : http.createServer(onRequest);
        server.on('upgrade', onUpgrade);
        server.on('connection', track);
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, address, () => {
                server.off('error', reject);
                resolve();
            });
        });
        servers.set(address, server);
    };
    /** The first address has to work; another (a virtual adapter's) may not. */
    const listenOnAll = async (port: number, [first, ...others]: readonly string[]): Promise<void> => {
        await listen(port, first);
        await Promise.all(others.map((address) => listen(port, address).catch(() => undefined)));
    };
    let { port } = options;
    try {
        await listenOnAll(port, options.addresses);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
            throw error;
        }
        port = await PortManager.findPortNear(port + 1);
        await listenOnAll(port, options.addresses);
    }
    return {
        opening: { ...served, port },
        cover: async (addresses) => {
            await Promise.all(addresses.filter((address) => !servers.has(address)).map((address) => listen(port, address).catch(() => undefined)));
        },
        close: () => {
            for (const server of servers.values()) {
                server.close(() => undefined);
                server.closeAllConnections();
            }
            setTimeout(() => sockets.forEach((socket) => socket.destroy()), CLOSE_GRACE_MS).unref();
        },
    };
}

/** A scene's own listener: open or not, and which requests came through it. */
export class NetworkAccess {
    private listener: NetworkListener | null = null;
    private readonly requests = new WeakSet<http.IncomingMessage>();

    /** The same one when it is open already. `running`: whether the scene is, asked again once the listener is ready. */
    public async open(options: Omit<NetworkListenerOptions, 'context'> & { context?: CoreContext }, running: () => boolean): Promise<NetworkOpening> {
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
        await listener.cover(options.addresses);
        if (!running()) {
            listener.close();
            throw new Error('SERVER: The scene stopped while it was being opened to the network');
        }
        this.listener = listener;
        return listener.opening;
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
