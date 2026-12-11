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

let current: Readonly<Record<string, unknown>> = {};

export function setScenePreferences(payload: Readonly<Record<string, unknown>>): void {
    current = payload;
}

export function getScenePreferences(): Readonly<Record<string, unknown>> {
    return current;
}

/** The payload as JSON that is safe inside a `<script>` element (no `<`, so no `</script>`). */
export function scenePreferencesJson(payload: Readonly<Record<string, unknown>> = current): string {
    return JSON.stringify(payload).replace(/</g, '\\u003c');
}
