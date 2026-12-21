import * as fs from 'fs';
import * as path from 'path';

/**
 * The scene's third-party libraries served by the analysis server itself,
 * from the copies in the repository, instead of their CDNs (Code-XR IDE,
 * #16 and #483).
 *
 * Generated scenes load A-Frame, BabiaXR and friends from CDNs (pinned
 * versions). The VS Code extension keeps doing so: nothing here is active
 * until a host calls `setLocalSceneLibraries`. The Code-XR IDE does, at
 * start-up: the project rule is no network access without consent, and a
 * scene beside the code must not depend on a CDN being up. Its Electron build
 * used to answer the CDN URLs by intercepting `https` in the scene view's
 * session; the system webviews of its Tauri build cannot intercept `https`,
 * so the server rewrites the pinned URLs of the pages it sends to this
 * machine into `LOCAL_SCENE_LIBRARIES_ROUTE`, and serves that route from
 * `test/vendor/scene-libraries/` (the same copies, and licences, the offline
 * browser harnesses use).
 *
 * Pages sent through the Cloudflare tunnel (a guest, a standalone headset)
 * are not rewritten: they keep loading the CDNs, as they always have.
 */

/** Where the vendored files are served, on the scene's own origin. */
export const LOCAL_SCENE_LIBRARIES_ROUTE = '/__codexr/scene-libraries/';

/** [URL pattern, vendored file]: the versions the templates pin (kept in step with test/helpers/harnessBrowser.cjs). */
export const SCENE_LIBRARIES: ReadonlyArray<readonly [RegExp, string]> = [
    [/^https:\/\/aframe\.io\/releases\/1\.7\.1\/aframe(?:\.min)?\.js(?:\?|$)/, 'aframe-1.7.1.min.js'],
    [/^https:\/\/unpkg\.com\/aframe-babia-components@1\.5\.0\//, 'aframe-babia-components-1.5.0.min.js'],
    [/^https:\/\/cdn\.jsdelivr\.net\/gh\/(?:c-frame|donmccurdy)\/aframe-extras@v?7\.5\.4\//, 'aframe-extras-7.5.4.min.js'],
    [/^https:\/\/unpkg\.com\/aframe-environment-component@1\.5\.0\//, 'aframe-environment-component-1.5.0.min.js'],
    [/^https:\/\/unpkg\.com\/aframe-geometry-merger-component@2\.0\.1\//, 'aframe-geometry-merger-component-2.0.1.min.js'],
    [/^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/html2canvas\/1\.4\.1\/html2canvas(?:\.min)?\.js(?:\?|$)/, 'html2canvas-1.4.1.min.js'],
    // A-Frame's default text font (its `text` component fetches it at run time).
    [/^https:\/\/cdn\.aframe\.io\/fonts\/Roboto-msdf\.json(?:\?|$)/, 'fonts/Roboto-msdf.json'],
    [/^https:\/\/cdn\.aframe\.io\/fonts\/Roboto-msdf\.png(?:\?|$)/, 'fonts/Roboto-msdf.png'],
];

/**
 * A-Frame builds its font URLs from this root at run time
 * (`window.AFRAME_CDN_ROOT || "https://cdn.aframe.io/"`); the vendored
 * folder mirrors its `fonts/` folder, so the root maps to the route.
 */
const AFRAME_CDN_ROOT = 'https://cdn.aframe.io/';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
};

/** The content type a vendored file is served with. */
export function contentTypeOf(file: string): string {
    const dot = file.lastIndexOf('.');
    return CONTENT_TYPES[dot >= 0 ? file.slice(dot) : ''] ?? 'application/octet-stream';
}

/** The vendored file name for a CDN URL, or null when the URL is not one of the pinned libraries. */
export function vendoredLibraryFor(url: string): string | null {
    return SCENE_LIBRARIES.find(([pattern]) => pattern.test(url))?.[1] ?? null;
}

/**
 * `text` with every pinned CDN URL (and A-Frame's CDN root) pointing at the
 * local route instead. Any other address is left as it is.
 */
export function rewriteSceneLibraryUrls(text: string): string {
    return text.replace(/https:\/\/[^\s"'`()<>]+/g, (url) => {
        if (url === AFRAME_CDN_ROOT) {
            return LOCAL_SCENE_LIBRARIES_ROUTE;
        }
        const file = vendoredLibraryFor(url);
        return file ? `${LOCAL_SCENE_LIBRARIES_ROUTE}${file}` : url;
    });
}

const SERVED_FILES: ReadonlySet<string> = new Set(SCENE_LIBRARIES.map(([, file]) => file));

/**
 * The vendored file a request path of the route names, or null: only the
 * files of the table are served, whatever else the folder holds.
 */
export function localLibraryFileOf(pathname: string): string | null {
    if (!pathname.startsWith(LOCAL_SCENE_LIBRARIES_ROUTE)) {
        return null;
    }
    const file = pathname.slice(LOCAL_SCENE_LIBRARIES_ROUTE.length);
    return SERVED_FILES.has(file) ? file : null;
}

let librariesDir: string | null = null;
const cache = new Map<string, Buffer>();

/** A host serves the vendored libraries from `dir` (null turns it off, the default). */
export function setLocalSceneLibraries(dir: string | null): void {
    librariesDir = dir;
    cache.clear();
}

/** Whether a host turned local libraries on. */
export function localSceneLibrariesEnabled(): boolean {
    return librariesDir !== null;
}

/**
 * The body of a vendored file, scripts with their own CDN URLs rewritten
 * (A-Frame's font root, BabiaXR's default font), or null when it cannot be read.
 */
export async function readLocalLibrary(file: string): Promise<Buffer | null> {
    if (!librariesDir || !SERVED_FILES.has(file)) {
        return null;
    }
    const cached = cache.get(file);
    if (cached) {
        return cached;
    }
    try {
        const raw = await fs.promises.readFile(path.join(librariesDir, ...file.split('/')));
        const body = file.endsWith('.js') ? Buffer.from(rewriteSceneLibraryUrls(raw.toString('utf8')), 'utf8') : raw;
        cache.set(file, body);
        return body;
    } catch {
        return null;
    }
}
