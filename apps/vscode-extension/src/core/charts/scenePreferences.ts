/**
 * #714: the XR scene and voice defaults the host hands the core, written
 * into every scene the core generates (`<script id="codexr-scene-preferences">`
 * in templates/xr/file/xr-visualization.html), where the voice runtime reads
 * them when it mounts.
 *
 * The keys, defaults and validation are defined once in
 * packages/user-preferences (`scenePreferencesPayload`); each host (the VS
 * Code extension from its `codeXR.*` configuration, the Code-XR IDE from its
 * settings) builds the payload there and calls `setScenePreferences`. The
 * core keeps it opaque: it only serialises what it was given, so it does not
 * depend on the package. Until a host sets it, scenes get `{}` and the
 * runtime keeps its own behaviour (every preference on its default).
 */

let current: object = {};

export function setScenePreferences(payload: object): void {
    current = payload;
}

export function getScenePreferences(): object {
    return current;
}

/** The payload as JSON that is safe inside a `<script>` element (no `<`, so no `</script>`). */
export function scenePreferencesJson(payload: object = current): string {
    return JSON.stringify(payload).replace(/</g, '\\u003c');
}

const SCENE_PREFERENCES_ELEMENT = /(<script id="codexr-scene-preferences" type="application\/json">)[^<]*(<\/script>)/;

/**
 * #934: a scene page with the preferences in force now, as the server serves
 * it: a scene reloaded or reopened after a change gets the new values, not the
 * ones it was generated with. Nothing changes until a host has set them, nor
 * in a page without the element.
 */
export function withCurrentScenePreferences(html: string, payload: object = current): string {
    if (Object.keys(payload).length === 0) {
        return html;
    }
    return html.replace(SCENE_PREFERENCES_ELEMENT, (_match, open: string, close: string) => `${open}${scenePreferencesJson(payload)}${close}`);
}
