import { SCENE_PREFERENCES, scenePreferencesPayload, type ScenePreferencesPayload } from '@codexr/user-preferences/scenePreferences.js';
import type { SettingValues } from '../../shared/settings.ts';
import { REDUCE_MOTION_SETTING } from '../../shared/workbenchPreferences.ts';

/** What the IDE writes into its scenes: the shared Voice settings, plus the workbench's Reduce motion (#934). */
export interface IdeScenePreferences extends ScenePreferencesPayload {
    /** `reduce`: Settings > Appearance > Reduce motion is On; Auto leaves the scene to the OS, as the workbench. */
    readonly motion: { readonly reduce: boolean };
}

export function ideScenePreferences(userEffective: SettingValues): IdeScenePreferences {
    return {
        ...scenePreferencesPayload((key) => userEffective[key]),
        motion: { reduce: userEffective[REDUCE_MOTION_SETTING] === 'on' },
    };
}

export function isScenePreference(key: unknown): boolean {
    return typeof key === 'string' && (key === REDUCE_MOTION_SETTING || SCENE_PREFERENCES.some((definition) => definition.key === key));
}
