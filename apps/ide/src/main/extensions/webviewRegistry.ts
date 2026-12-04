import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isWebviewId, SCHEME_ORIGINS, webviewIdOfUrl, webviewDocument, webviewResourcePath, type WebviewOptionsData, type WebviewOrigins } from '../../shared/extensionWebviewProtocol.ts';

/**
 * #261: what extensions' webviews serve on `codexr-webview://<id>/`, one origin
 * per webview (#484: `http://<id>.localhost:<port>/` on Tauri for Windows,
 * see `configureWebviewOrigins`). The page is the extension's HTML with the bootstrap script in
 * front (`webviewDocument`); `/file/<path>` serves a file only when it lies,
 * after resolving links, inside one of the webview's `localResourceRoots`.
 * Anything else is a 404. Pure (no Electron), so the rules are unit-tested;
 * webviewServer.ts answers the requests.
 */

interface ServedWebview {
    readonly owner: number;
    html: string;
    version: number;
    options: WebviewOptionsData;
    /** The roots, resolved once (links followed). */
    roots: string[];
}

const served = new Map<string, ServedWebview>();

/** How this process spells webview origins: the scheme, unless the Tauri sidecar serves them on loopback (#484). */
let origins: WebviewOrigins = SCHEME_ORIGINS;

export function configureWebviewOrigins(value: WebviewOrigins): void {
    origins = value;
}

export function webviewOrigins(): WebviewOrigins {
    return origins;
}

function realRoots(roots: readonly string[]): string[] {
    return roots.flatMap((root) => {
        try {
            return [fs.realpathSync.native(root)];
        } catch {
            return [];
        }
    });
}

function inside(file: string, root: string): boolean {
    const rel = path.relative(root, file);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export const WEBVIEW_CONTENT_TYPES: Readonly<Record<string, string>> = {
    '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain', '.md': 'text/markdown',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

export const webviewServer = {
    create(owner: number, id: string, options: WebviewOptionsData): void {
        if (!isWebviewId(id)) {
            return;
        }
        served.set(id, { owner, html: '', version: 0, options, roots: realRoots(options.localResourceRoots) });
    },
    /** The new version number, or null for an unknown webview. */
    setHtml(owner: number, id: string, html: string): number | null {
        const entry = served.get(id);
        if (!entry || entry.owner !== owner) {
            return null;
        }
        entry.html = html;
        entry.version += 1;
        return entry.version;
    },
    setOptions(owner: number, id: string, options: WebviewOptionsData): boolean {
        const entry = served.get(id);
        if (!entry || entry.owner !== owner) {
            return false;
        }
        entry.options = options;
        entry.roots = realRoots(options.localResourceRoots);
        return true;
    },
    options(owner: number, id: string): WebviewOptionsData | null {
        const entry = served.get(id);
        return entry && entry.owner === owner ? entry.options : null;
    },
    dispose(owner: number, id: string): void {
        if (served.get(id)?.owner === owner) {
            served.delete(id);
        }
    },
    /** Every webview of a window (its host stopped or the window closed). */
    disposeOwner(owner: number): string[] {
        const ids = [...served].filter(([, entry]) => entry.owner === owner).map(([id]) => id);
        for (const id of ids) {
            served.delete(id);
        }
        return ids;
    },
    /** What a request is answered with: the page, a file, or nothing (404). The URL must be on this process's webview origins. */
    resolve(url: string, windows = process.platform === 'win32'): { kind: 'page'; html: string } | { kind: 'file'; file: string } | null {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return null;
        }
        const id = webviewIdOfUrl(parsed, origins);
        const entry = id === null ? undefined : served.get(id);
        if (!entry) {
            return null;
        }
        if (parsed.pathname === '/' || parsed.pathname === '/index.html') {
            return { kind: 'page', html: entry.html };
        }
        const requested = webviewResourcePath(parsed.pathname, windows);
        if (requested === null || !path.isAbsolute(requested)) {
            return null;
        }
        let real: string;
        try {
            real = fs.realpathSync.native(requested);
            if (!fs.statSync(real).isFile()) {
                return null;
            }
        } catch {
            return null;
        }
        return entry.roots.some((root) => inside(real, root)) ? { kind: 'file', file: real } : null;
    },
};


/**
 * #484: the status, headers and content of the answer to a request, for the
 * Tauri build, which answers outside Electron's `protocol.handle` (the core's
 * scheme handler, or the sidecar's loopback server). The same headers as
 * webviewServer.ts. `file` is a path the server reads itself.
 */
export interface WebviewHttpAnswer {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly file?: string;
}

export function webviewHttpAnswer(method: string, url: string, windows = process.platform === 'win32'): WebviewHttpAnswer {
    const answer = method === 'GET' || method === 'HEAD' ? webviewServer.resolve(url, windows) : null;
    if (!answer) {
        return { status: 404, headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' }, body: 'Not found' };
    }
    if (answer.kind === 'page') {
        return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: webviewDocument(answer.html, crypto.randomBytes(16).toString('base64')) };
    }
    const type = WEBVIEW_CONTENT_TYPES[path.extname(answer.file).toLowerCase()] ?? 'application/octet-stream';
    return { status: 200, headers: { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' }, file: answer.file };
}
