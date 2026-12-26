/**
 * The path a request asks for, or null when its address is not one ("//",
 * "/%"). Whoever reaches the port writes it, and `new URL` throws on it: in a
 * request or upgrade listener that ended the process that serves the scene.
 */
export function requestPath(url: string | undefined): string | null {
    try {
        const { pathname } = new URL(url || '/', 'http://codexr.local');
        decodeURIComponent(pathname);
        return pathname;
    } catch {
        return null;
    }
}
