import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AnalysisConfiguration, ChartType } from '@codexr/core/analysis/configuration/analysisConfiguration';
import { AnalysisConfigurationStorage } from '@codexr/core/analysis/configuration/analysisConfigurationStorage';
import { setExcludedFolders } from '@codexr/core/analysis/watchers/excludedFolders';
import { defaultDirectoryMapping } from '@codexr/core/charts/processing/mappingUiSchema';
import { setScenePreferences } from '@codexr/core/charts/scenePreferences';
import type { ChartPalette, EnvironmentPreset } from '@codexr/core/charts/settings/settingsModel';
import { VisualizationSettingsStorage } from '@codexr/core/charts/settings/settingsStorage';
import { CollaborationProfileManager } from '@codexr/core/collaboration/collaborationProfileManager';
import type { CoreContext } from '@codexr/core/host/hostPaths';
import { pushScenePreferences } from '@codexr/core/server/analysis/scenePreferencesPush';
import { ServerSettingsManager } from '@codexr/core/server/serverSettingsManager';
import { scenePreferencesPayload } from '../../../../packages/user-preferences/src/scenePreferences.js';
import { AVATAR_IDS, DEFAULT_KIT_SETTINGS, METRIC_FIELDS, normalizeSettings, REFRESH_DELAYS, sharedPreference, type KitSettings } from './kitSettings';

/**
 * Hands the person's settings (kitSettings.ts) to the core (#1154): the same
 * stores the extension's and the IDE's own settings views write, under
 * `~/.codexr`, so everything that makes a scene reads them as always.
 */

/** Which metric each dimension of a chart gets. */
export function cityMapping(settings: KitSettings): Record<string, string> {
    const mapping = defaultDirectoryMapping(String(settings['chart']));
    // The size of a building is the radius of a cylinder and the slice of a pie.
    for (const [key, dimensions] of [['height', ['height']], ['area', ['area', 'radius', 'size']], ['color', ['color']]] as const) {
        for (const dimension of dimensions) {
            // Left alone, each chart keeps the metric that suits it.
            if (mapping[dimension] && settings[key] !== DEFAULT_KIT_SETTINGS[key]) {
                mapping[dimension] = METRIC_FIELDS[String(settings[key])] ?? mapping[dimension];
            }
        }
    }
    return mapping;
}

function analysisUpdates(settings: KitSettings): Partial<AnalysisConfiguration> {
    return {
        chartTypeDirectory: settings['chart'] as ChartType,
        dimensionMappingDirectory: cityMapping(settings),
        autoAnalysisDelay: {
            type: REFRESH_DELAYS[settings['refreshDelay'] as keyof typeof REFRESH_DELAYS],
            autoAnalysisEnabled: settings['autoRefresh'] === true,
        },
    };
}

export async function applyToCore(context: CoreContext, settings: KitSettings): Promise<void> {
    setExcludedFolders(settings['excludedFolders']);
    await new VisualizationSettingsStorage(context).saveSettings({
        backgroundColor: String(settings['backgroundColor']),
        groundColor: String(settings['groundColor']),
        environmentPreset: settings['environment'] as EnvironmentPreset,
        chartPalette: settings['palette'] as ChartPalette,
    });
    await AnalysisConfigurationStorage.getInstance(context).updateConfiguration(analysisUpdates(settings));
    await ServerSettingsManager.getInstance(context).updateServerSettings({ defaultPort: Number(settings['port']) });
    const name = String(settings['name']);
    await CollaborationProfileManager.getInstance()?.updateProfile({
        identityMode: name ? 'custom' : 'anonymous', customName: name, avatarId: AVATAR_IDS[String(settings['avatar'])] ?? 'auto',
    });
    setScenePreferences(scenePreferencesPayload((key) => sharedPreference(settings, key)));
    pushScenePreferences();
}

const settingsFile = (storageDir: string): string => path.join(storageDir, 'claude-code-settings.json');

/** The last settings Claude Code gave, so `codexr` from a terminal looks the same; null when it never did. */
export function readStoredSettings(storageDir: string): KitSettings | null {
    try {
        return normalizeSettings(JSON.parse(fs.readFileSync(settingsFile(storageDir), 'utf8')));
    } catch {
        return null;
    }
}

export async function storeSettings(storageDir: string, settings: KitSettings): Promise<void> {
    await fs.promises.mkdir(storageDir, { recursive: true });
    await fs.promises.writeFile(settingsFile(storageDir), `${JSON.stringify(settings, null, 2)}\n`);
}
