import { TemplateVisualizationSettings } from '../../getVisualizationConfiguration';
import { generateNonce } from '../../../../shared/nonceGenerator';
import {
    BOATS_BASE_COMPONENT_ATTRIBUTES,
    CHART_PRESENTATION_PROFILES,
    XR_BOATS_TREE_FIELDS,
} from '../../chartPresentation';
import { getLogger } from '../../../../platform/logging/sink';
import type { CoreContext } from '../../../host/hostPaths';
import { scenePreferencesJson } from '../../../analysis/scene-assets/scenePreferences';

const logger = getLogger('CREATE_STRUCTURE');

/**
 * Structure Creator Module - Specialized for General Structure Placeholders
 * Handles background, environment, tree_builder, and other structural elements
 * Part of the modular restructuring for cleaner architecture
 */
export class CreateStructure {

    /**
     * Main method to create structural placeholders for complete XR template
     * Returns placeholders for background, environment, tree builder, etc.
     */
    public static createStructuralPlaceholders(
        title: string,
        dataSource: string,
        visualizationSettings: TemplateVisualizationSettings,
        analysisType: 'xr' | 'dom' | 'none' = 'none',
        _context: CoreContext,
        chartType?: string,
        isDirectoryAnalysis?: boolean
    ): { success: boolean; placeholders?: Map<string, string>; error?: string } {
        
        logger.debug(() => `Creating structural placeholders for analysis type: ${analysisType}, chart type: ${chartType}`);

        try {
            const placeholders = new Map<string, string>();

            // Basic structural placeholders
            placeholders.set('TITLE', title);
            placeholders.set('DATA_SOURCE', dataSource);
            
            // Environment and visualization settings
            placeholders.set('ENVIRONMENT_PRESET', visualizationSettings.environment);
            placeholders.set('BACKGROUND_COLOR', visualizationSettings.backgroundColor);
            placeholders.set('GROUND_COLOR', visualizationSettings.groundColor);
            placeholders.set('CHART_PALETTE', visualizationSettings.palette);

            // Generate unique nonce for security
            const nonce = generateNonce();
            placeholders.set('NONCE', nonce);
            placeholders.set('nonce', nonce); // lowercase for template compatibility

            // Template-specific placeholders for backwards compatibility
            placeholders.set('scriptUri', './main.js');
            placeholders.set('SCRIPT_URI', './main.js');

            // Tree builder - only for hierarchical boats charts in XR analysis
            const treeBuilder = this.getTreeBuilder(analysisType, chartType, isDirectoryAnalysis);
            placeholders.set('TREE_BUILDER', treeBuilder);

            // Canonical chart construction, exposed to the in-scene runtimes
            // (chart switch, historical duals, evolution movie) so every chart
            // is built from the same base as the generated one: rotation,
            // base component attributes and row budget per chart. The legacy
            // `boats` key is kept for older consumers of the injected config.
            placeholders.set('CHART_BASE_CONFIG', JSON.stringify({
                boats: BOATS_BASE_COMPONENT_ATTRIBUTES,
                presentation: CHART_PRESENTATION_PROFILES,
                treeFields: XR_BOATS_TREE_FIELDS,
            }));

            // #714: the host's XR scene and voice defaults (codeXR.voice.* / the IDE's settings).
            placeholders.set('SCENE_PREFERENCES', scenePreferencesJson());

            // Icon path (optional)
            placeholders.set('ICON_PATH', '');

            // Additional metadata
            placeholders.set('TIMESTAMP', new Date().toISOString());
            placeholders.set('ANALYSIS_TYPE', analysisType);
            placeholders.set('BABIA_UI_COMPONENT', '');
            placeholders.set('BABIA_UI_SCRIPT', '');

            logger.debug(() => `Created ${placeholders.size} structural placeholders`);
            return { 
                success: true, 
                placeholders 
            };

        } catch (error) {
            logger.error(`Error creating structural placeholders:`, error);
            return { 
                success: false, 
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /**
     * Get tree builder entity for boats chart in XR analysis
     */
    private static getTreeBuilder(analysisType: 'xr' | 'dom' | 'none', chartType?: string, isDirectoryAnalysis?: boolean): string {
        logger.debug(() => `Getting tree builder for analysis type: ${analysisType}, chart type: ${chartType}, directory analysis: ${isDirectoryAnalysis}`);

        // When the XR mapping UI is enabled users can switch between flat and hierarchical charts live.
        // Keep the tree source available so boats variants can be selected without relaunching analysis.
        // The field comes from the shared tree contract (the normal-analysis
        // convention every mode now follows).
        if (analysisType === 'xr') {
            const field = isDirectoryAnalysis ? XR_BOATS_TREE_FIELDS.directory : XR_BOATS_TREE_FIELDS.file;
            logger.debug(() => `Adding tree builder for XR hierarchical boats chart (field: ${field})`);
            return `<a-entity id="tree" babia-treebuilder="field: ${field}; split_by: /; from: data"></a-entity>`;
        }

        logger.debug(`No tree builder needed for this configuration`);
        return '';
    }

    /**
     * Replace all structural placeholders in template
     */
    public static replaceStructuralPlaceholders(
        template: string, 
        placeholders: Map<string, string>
    ): string {
        logger.debug('Replacing structural placeholders');

        let result = template;

        // Replace placeholders with multiple formats: {{PLACEHOLDER}} and ${PLACEHOLDER}
        for (const [placeholder, value] of placeholders) {
            const patterns = [
                new RegExp(`\\$\\{${this.escapeRegex(placeholder)}\\}`, 'g'),
                new RegExp(`\\{\\{\\s*${this.escapeRegex(placeholder)}\\s*\\}\\}`, 'g')
            ];

            for (const pattern of patterns) {
                result = result.replace(pattern, value);
            }
        }

        // Check for unresolved structural placeholders
        const unresolvedPlaceholders = result.match(/\{\{[^}]+\}\}|\$\{[^}]+\}/g);
        if (unresolvedPlaceholders) {
            logger.warn(`Unresolved structural placeholders found:`, unresolvedPlaceholders);
        }

        logger.debug('Structural placeholders replaced');
        return result;
    }

    /**
     * Create environment-specific placeholders
     */
    public static createEnvironmentPlaceholders(
        visualizationSettings: TemplateVisualizationSettings
    ): Map<string, string> {
        const placeholders = new Map<string, string>();

        placeholders.set('ENVIRONMENT_PRESET', visualizationSettings.environment);
        placeholders.set('BACKGROUND_COLOR', visualizationSettings.backgroundColor);
        placeholders.set('GROUND_COLOR', visualizationSettings.groundColor);
        placeholders.set('PALETTE', visualizationSettings.palette);

        logger.debug(`Created environment placeholders`);
        return placeholders;
    }

    /**
     * Create data source placeholders
     */
    public static createDataSourcePlaceholders(dataSource: string): Map<string, string> {
        const placeholders = new Map<string, string>();

        placeholders.set('DATA_SOURCE', dataSource);
        placeholders.set('DATA_PATH', dataSource);
        placeholders.set('JSON_SOURCE', dataSource);

        logger.debug(`Created data source placeholders`);
        return placeholders;
    }

    /**
     * Create metadata placeholders
     */
    public static createMetadataPlaceholders(
        title: string, 
        analysisType: string = 'unknown'
    ): Map<string, string> {
        const placeholders = new Map<string, string>();

        placeholders.set('TITLE', title);
        placeholders.set('PAGE_TITLE', title);
        placeholders.set('ANALYSIS_TYPE', analysisType);
        placeholders.set('TIMESTAMP', new Date().toISOString());
        placeholders.set('NONCE', generateNonce());

        logger.debug(`Created metadata placeholders`);
        return placeholders;
    }

    /**
     * Combine multiple placeholder maps
     */
    public static combinePlaceholders(...placeholderMaps: Map<string, string>[]): Map<string, string> {
        const combined = new Map<string, string>();

        for (const map of placeholderMaps) {
            for (const [key, value] of map) {
                combined.set(key, value);
            }
        }

        logger.debug(() => `Combined ${combined.size} total placeholders`);
        return combined;
    }

    /**
     * Escape special regex characters
     */
    private static escapeRegex(str: string): string {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /**
     * Get available analysis types
     */
    public static getAvailableAnalysisTypes(): string[] {
        return ['xr', 'dom', 'none'];
    }

    /**
     * Validate analysis type
     */
    public static isValidAnalysisType(type: string): type is 'xr' | 'dom' | 'none' {
        return ['xr', 'dom', 'none'].includes(type);
    }
}


