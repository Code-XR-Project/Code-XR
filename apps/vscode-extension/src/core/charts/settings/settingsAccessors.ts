import type { GlobalStateContext } from '../../host/hostPaths';
import * as fs from 'fs';
import { DEFAULT_VISUALIZATION_SETTINGS } from './settingsModel';
import {
    LEGACY_STORAGE_KEY,
    StoredVisualizationSettingsJson,
    getVisualizationSettingsFilePath,
} from './settingsFile';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('SETTINGS_ACCESSORS');

/**
 * Settings Accessors
 * Clean utility functions to access visualization settings for babia-templates integration
 */

// Module-level cache for context
let extensionContext: GlobalStateContext | null = null;

/**
 * Initialize the settings accessors with extension context
 * Must be called during extension activation
 */
export function initializeSettingsAccessors(context: GlobalStateContext): void {
    extensionContext = context;
    logger.debug('VISUALIZATION-SETTINGS: Settings accessors initialized');
}

/**
 * Get the settings file path (the storage's own location, see settingsFile.ts)
 */
function getSettingsFilePath(): string {
    if (!extensionContext) {
        throw new Error('Settings accessors not initialized. Call initializeSettingsAccessors() first.');
    }
    return getVisualizationSettingsFilePath(extensionContext.globalStorageUri);
}

/**
 * Read settings from the JSON file
 */
function readSettingsFromFile(): StoredVisualizationSettingsJson | null {
    try {
        const settingsFilePath = getSettingsFilePath();
        
        if (fs.existsSync(settingsFilePath)) {
            const fileContent = fs.readFileSync(settingsFilePath, 'utf8');
            const jsonSettings = JSON.parse(fileContent) as StoredVisualizationSettingsJson;
            
            logger.debug('VISUALIZATION-SETTINGS: Read settings from file:', jsonSettings);
            return jsonSettings;
        }
    } catch (error) {
        logger.error('VISUALIZATION-SETTINGS: Error reading settings file:', error);
    }
    
    return null;
}

type ColorField = 'backgroundColor' | 'groundColor';

const COLOR_LABELS: Record<ColorField, string> = {
    backgroundColor: 'background',
    groundColor: 'ground',
};

/**
 * A colour from the settings file, or from globalState for backward
 * compatibility (only the two colours have this fallback), or the default.
 */
function resolveColor(field: ColorField, fileSettings: StoredVisualizationSettingsJson | null): string {
    try {
        const fileValue = fileSettings?.[field];
        if (fileValue) {
            return fileValue;
        }

        // Fallback to globalState for backward compatibility
        if (extensionContext) {
            const legacySettings = extensionContext.globalState.get<any>(LEGACY_STORAGE_KEY);
            if (legacySettings?.[field]) {
                return legacySettings[field];
            }
        }
    } catch (error) {
        logger.error(`VISUALIZATION-SETTINGS: Error reading ${COLOR_LABELS[field]} color from storage:`, error);
    }

    return DEFAULT_VISUALIZATION_SETTINGS[field];
}

function resolveEnvironment(fileSettings: StoredVisualizationSettingsJson | null): string {
    return fileSettings?.environment || DEFAULT_VISUALIZATION_SETTINGS.environmentPreset;
}

function resolvePalette(fileSettings: StoredVisualizationSettingsJson | null): string {
    return fileSettings?.palette || DEFAULT_VISUALIZATION_SETTINGS.chartPalette;
}

/** The four settings, from one read of the settings file. */
export async function getAllSelectedSettings(): Promise<{
    backgroundColor: string;
    groundColor: string;
    environment: string;
    palette: string;
}> {
    logger.debug('VISUALIZATION-SETTINGS: Getting all selected settings');

    const settings = readSettingsFromFile();
    const allSettings = {
        backgroundColor: resolveColor('backgroundColor', settings),
        groundColor: resolveColor('groundColor', settings),
        environment: resolveEnvironment(settings),
        palette: resolvePalette(settings),
    };

    logger.debug('VISUALIZATION-SETTINGS: All settings:', allSettings);
    return allSettings;
}
