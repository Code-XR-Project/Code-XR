import * as http from 'http';
import * as net from 'net';
import { isLoopbackAddress } from '../analysis/editorNavigation';
import { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';

/**
 * The only paths a remote guest may reach without a session cookie: the
 * pairing flow itself. Everything else requires a cookie minted by pairing.
 */
const COOKIE_FREE_REMOTE_PATHS = new Set([
    '/join',
    '/api/remote/identity',
    '/api/remote/pair/request',
    '/api/remote/pair/confirm',
    '/api/remote/browser',
    '/api/remote/profile',
]);

const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip'];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function hostKey(host: string): string {
    const lower = host.toLowerCase();
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(lower);
    if (!match) {
        return lower;
    }
    const name = LOOPBACK_HOSTS.has(match[1]) ? 'loopback' : match[1];
    return `${name}:${match[2] ?? ''}`;
}

/**
 * Whether a request comes from the scene itself and not from another site.
 * Browsers send `Origin` on every WebSocket upgrade, and nothing else stops a
 * page on another site, open in the host's browser, from connecting to
 * localhost and joining the room as the host (COLLAB-ROOM-6). Allowed: no
 * Origin (not a browser), the page's own origin (localhost and 127.0.0.1
 * count as one), and the VS Code webview schemes a web page cannot claim.
 */
export function isOwnOrigin(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) {
        return true;
    }
    let parsed: URL;
    try {
        parsed = new URL(String(origin));
    } catch {
        return false;
    }
    if (parsed.protocol === 'vscode-webview:' || parsed.protocol === 'vscode-file:') {
        return true;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
    }
    const host = String(req.headers.host || '');
    return !!host && hostKey(parsed.host) === hostKey(host);
}

/** Endings that only name something on this computer or its network. */
const PRIVATE_NAME = /\.(localhost|local|internal|lan|home|arpa|test)$/;

/**
 * A page behind a public name made to point at this computer (DNS
 * rebinding): for the browser the scene is then that site's own, so no
 * `Origin` tells it apart, and only the name it asked for does (#1256).
 * A proxy the person runs has a public name too, but not this server's port.
 * Over HTTPS the browser already refuses a name the certificate is not for.
 */
export function isReboundName(req: http.IncomingMessage): boolean {
    if ('encrypted' in req.socket || !isLoopbackAddress(req.socket.remoteAddress)) {
        return false;
    }
    const match = /^([^:[\]]+)(?::(\d+))?$/.exec(String(req.headers.host || '').toLowerCase().trim());
    const name = match?.[1].replace(/\.$/, '') ?? '';
    if (!name.includes('.') || net.isIP(name) || PRIVATE_NAME.test(name)) {
        return false;
    }
    return Number(match?.[2] ?? 80) === req.socket.localPort || !FORWARDING_HEADERS.some((header) => req.headers[header] !== undefined);
}

/**
 * Authorization policy for requests arriving through the public tunnel.
 * Local requests are always allowed; remote ones need a server-issued session.
 */
export class RemoteAccessPolicy {
    constructor(private readonly authority: RemoteSessionAuthority) {}

    /** The address the sender of `req` reaches this server at. */
    public originOf(req: http.IncomingMessage, publicUrl: string | null, port: number): string {
        const remote = this.isRemoteRequest(req);
        if (remote && publicUrl) {
            return publicUrl;
        }
        const forwardedProtocol = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
        return `${forwardedProtocol || (remote ? 'https' : 'http')}://${req.headers.host || `localhost:${port}`}`;
    }

    public isRequestAuthorized(req: http.IncomingMessage, requestUrl: string): boolean {
        if (!this.isRemoteRequest(req)) {
            return true;
        }
        const pathname = new URL(requestUrl, 'https://codexr.local').pathname;
        if (COOKIE_FREE_REMOTE_PATHS.has(pathname)) {
            return true;
        }
        return !!this.authority.resolveCookie(req.headers.cookie);
    }

    public isWebSocketAuthorized(req: http.IncomingMessage): boolean {
        if (!isOwnOrigin(req)) {
            return false;
        }
        return !this.isRemoteRequest(req) ? !isReboundName(req) : !!this.authority.resolveCookie(req.headers.cookie);
    }

    /**
     * The person on this machine: a loopback connection that did not come
     * through any proxy. cloudflared is told apart by its host name and
     * header; any other loopback proxy (ssh -L aside, which adds nothing)
     * announces itself with a forwarding header and is not the host
     * (COLLAB-ROOM-9).
     */
    public isLocalRequest(req: http.IncomingMessage, isLoopback: (address: string | undefined) => boolean): boolean {
        return !this.isRemoteRequest(req)
            && isLoopback(req.socket.remoteAddress)
            && FORWARDING_HEADERS.every((header) => req.headers[header] === undefined);
    }

    public isRemoteRequest(req: http.IncomingMessage): boolean {
        const hostname = String(req.headers.host || '').split(':')[0].toLowerCase();
        return hostname.endsWith('.trycloudflare.com')
            || typeof req.headers['cf-connecting-ip'] === 'string';
    }
}
