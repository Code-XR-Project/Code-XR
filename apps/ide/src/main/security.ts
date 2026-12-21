/**
 * The IDE's security baseline, as pure functions with no host import so that
 * `npm test` can check every rule without starting the app: a strict
 * Content-Security-Policy, no navigation or new windows outside the app's own
 * origin, and IPC answered only for allow-listed channels from trusted frames.
 * The sidecar (src/sidecar/index.ts) hands them to the Rust core, which enforces them.
 */

/** The custom scheme the packaged renderer is served from: `codexr://app/`. */
export const APP_SCHEME = 'codexr';
export const APP_HOST = 'app';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

export interface CspOptions {
    /** Origin of the Vite dev server, e.g. `http://localhost:5174`. Development only. */
    readonly devServerOrigin?: string;
    /**
     * #480: what the Tauri build adds to `connect-src`: Tauri's IPC scheme,
     * which its `invoke` reaches with fetch.
     */
    readonly extraConnectSources?: readonly string[];
    /**
     * #484: where extensions' webviews are served (`webviewFrameSources`):
     * `codexr-webview:` unless given (the Tauri build on Windows serves them on loopback).
     */
    readonly frameSources?: readonly string[];
    /**
     * #646: `'sha256-…'` sources of inline scripts allowed by their exact
     * content: a `srcdoc` frame inherits this policy, so the Project
     * Briefing's sandboxed page (its one constant script) needs its hash here.
     */
    readonly scriptHashes?: readonly string[];
}

/**
 * The Content-Security-Policy for the renderer.
 *
 * Production allows nothing but the app's own files, with one relaxation for
 * styles: `'unsafe-inline'` in `style-src`, because Monaco (#14) builds its
 * theme and decorations as `<style>` elements and `style` attributes at run
 * time and has no nonce hook. VS Code ships the same relaxation. It is scoped
 * to styles only: scripts stay `'self'` with no `eval`, and `connect-src`,
 * `img-src` and `font-src` stay on the app, so injected CSS cannot load or
 * send anything off it. Development additionally allows the dev server's HMR
 * websocket.
 *
 * #258: `'wasm-unsafe-eval'` lets the page compile WebAssembly, which the
 * Oniguruma regex engine of TextMate grammars is (vscode-oniguruma, fetched
 * from the app itself). It does not allow `eval` or `new Function`; VS Code
 * ships the same source.
 */
export function buildContentSecurityPolicy(options: CspOptions = {}): string {
    const dev = options.devServerOrigin;
    const directives: Array<[string, string[]]> = [
        ['default-src', ["'none'"]],
        ['script-src', ["'self'", "'wasm-unsafe-eval'", ...(options.scriptHashes ?? []).filter((hash) => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(hash))]],
        ['style-src', ["'self'", "'unsafe-inline'"]],
        ['img-src', ["'self'", 'data:']],
        ['font-src', ["'self'"]],
        ['connect-src', [...(dev ? ["'self'", toWebSocketOrigin(dev)] : ["'self'"]), ...(options.extraConnectSources ?? [])]],
        ['worker-src', ["'self'"]],
        ['base-uri', ["'none'"]],
        ['form-action', ["'none'"]],
        ['frame-ancestors', ["'none'"]],
        // #261: extensions' webviews only, each in a sandboxed frame on its own origin.
        ['frame-src', [...(options.frameSources ?? ['codexr-webview:'])]],
        ['object-src', ["'none'"]],
    ];
    return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

function toWebSocketOrigin(httpOrigin: string): string {
    // http://host:port -> ws://host:port, https:// -> wss://
    return new URL(httpOrigin).origin.replace(/^http/, 'ws');
}

/**
 * The origins the renderer may be loaded from and that may call IPC: the
 * custom app scheme, plus the dev server while developing.
 */
export function trustedOrigins(devServerOrigin?: string): ReadonlySet<string> {
    const origins = new Set<string>([APP_ORIGIN]);
    if (devServerOrigin) {
        origins.add(new URL(devServerOrigin).origin);
    }
    return origins;
}

/**
 * Origin of a URL, also for the custom scheme. WHATWG URL reports `null` as
 * the origin of non-special schemes, so it is rebuilt from protocol and host.
 */
export function originOf(rawUrl: string): string | null {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return null;
    }
    if (url.protocol === `${APP_SCHEME}:`) {
        return `${APP_SCHEME}://${url.host}`;
    }
    return url.origin === 'null' ? null : url.origin;
}

/** In-window navigation is only allowed inside the app's own origin. */
export function isAllowedNavigation(targetUrl: string, origins: ReadonlySet<string>): boolean {
    const origin = originOf(targetUrl);
    return origin !== null && origins.has(origin);
}

/** IPC is answered only for allow-listed channels sent from a trusted frame. */
export function isTrustedIpcCall(
    channel: string,
    senderFrameUrl: string | undefined,
    allowedChannels: ReadonlySet<string>,
    origins: ReadonlySet<string>,
): boolean {
    if (!allowedChannels.has(channel) || !senderFrameUrl) {
        return false;
    }
    const origin = originOf(senderFrameUrl);
    return origin !== null && origins.has(origin);
}

/** #179: the only links the renderer may hand to the operating system: http, https and mailto. */
export function isOpenableExternalLink(url: unknown): url is string {
    if (typeof url !== 'string' || url.length > 8192) {
        return false;
    }
    try {
        return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol);
    } catch {
        return false;
    }
}
