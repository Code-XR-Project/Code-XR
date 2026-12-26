import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { getScenePreferences } from '../../charts/scenePreferences';

/**
 * #934: a scene that is already open follows a change of the host's scene
 * preferences (the IDE's Reduce motion, how Agent Flow starts #1154): every running analysis
 * server sends `scene-preferences` with the payload in force to its room,
 * where the common and the Agent Flow runtimes apply it. A scene
 * loaded later gets it in its page (`withCurrentScenePreferences`).
 * Returns how many servers were told.
 */
export const SCENE_PREFERENCES_MESSAGE = 'scene-preferences';

export function pushScenePreferences(payload: object = getScenePreferences()): number {
    let told = 0;
    for (const server of getActiveServerRegistry().getServersByStatus('running')) {
        if (server.serverInstance?.sendScenePreferences?.(payload)) {
            told++;
        }
    }
    return told;
}
