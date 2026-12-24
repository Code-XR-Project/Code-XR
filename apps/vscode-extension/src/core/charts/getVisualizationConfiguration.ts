import { getAllSelectedSettings } from './settings/settingsAccessors';

/** The look every template processor gives its scene. */
export interface TemplateVisualizationSettings {
    palette: string;
    environment: string;
    backgroundColor: string;
    groundColor: string;
}

/**
 * The visualization settings a template needs. A missing or damaged settings
 * file is already answered with the shipped defaults (settingsAccessors.ts).
 */
export async function getVisualizationConfiguration(): Promise<TemplateVisualizationSettings> {
    return getAllSelectedSettings();
}
