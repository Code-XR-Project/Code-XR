/**
 * The scene's third-party libraries, served from the copies in the repository
 * instead of their CDNs (#16, #483).
 *
 * Generated scenes load A-Frame, BabiaXR and friends from CDNs (pinned
 * versions). Inside the IDE they come from
 * `apps/vscode-extension/test/vendor/scene-libraries/` (the same copies, and
 * licences, the offline browser harnesses use): the IDE turns on the core's
 * local libraries at start-up (coreRuntime.ts), so the analysis server
 * rewrites the pinned URLs of the pages it sends to this machine and serves
 * them itself, on both shells. The Electron scene view also still answers any
 * CDN URL left from its own session and refuses every other request that
 * leaves the machine: the project rule is no network access without consent,
 * and a scene must not depend on a CDN being up.
 *
 * The table lives in the shared core (localSceneLibraries.ts). Packaging (#20)
 * has to ship that folder with the IDE.
 */
export { contentTypeOf, SCENE_LIBRARIES, vendoredLibraryFor } from '@codexr/core/server/http/localSceneLibraries';

/** Loopback requests (the scene's own server) go through untouched. */
export function isLoopbackUrl(url: string): boolean {
    try {
        const { hostname } = new URL(url);
        return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
    } catch {
        return false;
    }
}
