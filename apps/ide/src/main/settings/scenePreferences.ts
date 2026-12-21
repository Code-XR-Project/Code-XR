import { setScenePreferences } from '@codexr/core/charts/scenePreferences';
import { pushScenePreferences } from '@codexr/core/server/analysis/scenePreferencesPush';
import type { SettingValues } from '../../shared/settings.ts';
import { ideScenePreferences } from './scenePayload.ts';

export { ideScenePreferences, isScenePreference, type IdeScenePreferences } from './scenePayload.ts';

/**
 * #714: the Voice settings (shared with the VS Code extension's codeXR.voice.*
 * through packages/user-preferences) handed to the core, which writes them
 * into every scene it generates. #934: with the workbench's Reduce motion,
 * which VS Code does not have (its scenes keep following the OS). They are
 * the person's (user only), so they are read from the user's settings, once
 * at start-up and after each change.
 *
 * A scene loaded after a change gets the new values (the server writes them
 * into the page it serves). With `live`, the scenes already open are told
 * too (`scene-preferences` to their rooms): the reduced motion follows at
 * once; the voice runtime reads its values when it mounts, so a change there
 * reaches the scene when it is next loaded.
 */
export function applyScenePreferences(userEffective: SettingValues, { live = false }: { readonly live?: boolean } = {}): void {
    const payload = ideScenePreferences(userEffective);
    setScenePreferences(payload);
    if (live) {
        pushScenePreferences(payload);
    }
}
