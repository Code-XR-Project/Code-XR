import * as vscode from 'vscode';
import { EXTENSION_SECTION, SCENE_PREFERENCES, scenePreferencesPayload, type ScenePreferencesPayload } from '../../../../../packages/user-preferences/src/scenePreferences.js';
import { setScenePreferences } from '../../core/charts/scenePreferences';
import { pushScenePreferences } from '../../core/server/analysis/scenePreferencesPush';

/**
 * #714: the XR scene and voice defaults (`codeXR.voice.*`) and how Agent Flow starts
 * (`codeXR.agentFlow.*`, #1154), defined once in
 * packages/user-preferences and shared with the Code-XR IDE. The extension
 * reads them on activation and on every change, and hands the validated
 * payload to the core, which writes it into each scene it generates; the
 * scene's runtimes read it when they mount. The open scenes are told of a
 * change too: Agent Flow follows it at once, voice when the page is reloaded.
 */

/** The payload for a configuration reader (a value outside the schema falls back to its default). */
export function readScenePreferences(configuration: Pick<vscode.WorkspaceConfiguration, 'get'>): ScenePreferencesPayload {
    return scenePreferencesPayload((key) => configuration.get<unknown>(key));
}

export function registerScenePreferences(context: vscode.ExtensionContext): void {
    const apply = (): void => {
        setScenePreferences(readScenePreferences(vscode.workspace.getConfiguration(EXTENSION_SECTION)));
    };
    apply();
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (SCENE_PREFERENCES.some((definition) => event.affectsConfiguration(`${EXTENSION_SECTION}.${definition.key}`))) {
            apply();
            pushScenePreferences();
        }
    }));
}
