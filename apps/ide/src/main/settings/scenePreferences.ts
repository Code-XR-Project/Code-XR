import { setScenePreferences } from '@codexr/core/charts/scenePreferences';
import { SCENE_PREFERENCES, scenePreferencesPayload } from '@codexr/user-preferences/scenePreferences.js';
import type { SettingValues } from '../../shared/settings.ts';

/**
 * #714: the Voice settings (shared with the VS Code extension's codeXR.voice.*
 * through packages/user-preferences) handed to the core, which writes them
 * into every scene it generates. They are the person's (user only), so they
 * are read from the user's settings, once at start-up and after each change.
 * A scene already open keeps the values it was generated with until it is
 * analysed again.
 */
export function applyScenePreferences(userEffective: SettingValues): void {
    setScenePreferences(scenePreferencesPayload((key) => userEffective[key]));
}

export function isScenePreference(key: unknown): boolean {
    return typeof key === 'string' && SCENE_PREFERENCES.some((definition) => definition.key === key);
}
