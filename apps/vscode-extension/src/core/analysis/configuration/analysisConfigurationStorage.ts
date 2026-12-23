/**
 * Analysis Configuration Storage Manager
 * Handles reading/writing configuration to VS Code globalStorage
 * Path: codexr_analysis/configuration_analysis.json
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import {
    AnalysisConfiguration,
    AnalysisConfigurationFile,
    AnalysisFileMode,
    AnalysisDirectoryMode,
    ViewTheme,
    AutoAnalysisDelayConfig,
    ChartType,
    DimensionMapping,
    FilesByLanguageSortingConfig,
    XRBabiaUiConfig,
    DEFAULT_ANALYSIS_CONFIGURATION
} from './analysisConfiguration';
import { getLogger } from '../../../platform/logging/sink';
import { defaultChartMapping, usableMapping } from '../../charts/processing/mappingUiSchema';
import type { GlobalStorageContext } from '../../host/hostPaths';

const logger = getLogger('ANALYSIS');

export class AnalysisConfigurationStorage {
    private static instance: AnalysisConfigurationStorage;
    private readonly STORAGE_FOLDER = 'codexr_analysis';
    private readonly CONFIG_FILE = 'configuration_analysis.json';
    private context: GlobalStorageContext;
    private cachedConfiguration: AnalysisConfiguration | null = null;

    private constructor(context: GlobalStorageContext) {
        this.context = context;
        logger.debug('Initializing configuration storage');
    }

    /**
     * Initialize the singleton with the extension context.
     * Must be called once during extension activation before any getInstance() calls.
     */
    public static initialize(context: GlobalStorageContext): AnalysisConfigurationStorage {
        if (!AnalysisConfigurationStorage.instance) {
            AnalysisConfigurationStorage.instance = new AnalysisConfigurationStorage(context);
        }
        return AnalysisConfigurationStorage.instance;
    }

    /**
     * Get singleton instance.
     * @param context Optional — only needed if initialize() was not called yet (backward compatibility).
     */
    public static getInstance(context?: GlobalStorageContext): AnalysisConfigurationStorage {
        if (!AnalysisConfigurationStorage.instance) {
            if (!context) {
                throw new Error(
                    'AnalysisConfigurationStorage not initialized. Call initialize(context) during activation first.'
                );
            }
            AnalysisConfigurationStorage.instance = new AnalysisConfigurationStorage(context);
        }
        return AnalysisConfigurationStorage.instance;
    }

    /**
     * Get the full file path for configuration
     */
    private getConfigurationPath(): string {
        return path.join(this.getConfigurationFolder(), this.CONFIG_FILE);
    }

    private getConfigurationFolder(): string {
        return path.join(this.context.globalStorageUri.fsPath, this.STORAGE_FOLDER);
    }

    /**
     * Load configuration from storage
     */
    public async loadConfiguration(): Promise<AnalysisConfiguration> {
        try {
            // Return cached if available
            if (this.cachedConfiguration) {
                return this.cachedConfiguration;
            }

            const configPath = this.getConfigurationPath();
            
            // Check if file exists
            try {
                const configString = await fs.readFile(configPath, 'utf8');
                const configFile: AnalysisConfigurationFile = JSON.parse(configString);
                
                // Validate and merge with defaults (in case new settings were added)
                const configuration = {
                    ...DEFAULT_ANALYSIS_CONFIGURATION,
                    ...configFile.configuration
                };
                
                this.cachedConfiguration = configuration;
                logger.debug('Configuration loaded from storage:', configuration);
                return configuration;
                
            } catch (readError) {
                // File doesn't exist or is corrupted, return defaults
                logger.warn('Configuration file not found, using defaults');
                this.cachedConfiguration = DEFAULT_ANALYSIS_CONFIGURATION;
                
                // Create default file
                await this.saveConfiguration(DEFAULT_ANALYSIS_CONFIGURATION);
                return DEFAULT_ANALYSIS_CONFIGURATION;
            }
            
        } catch (error) {
            logger.error('Error loading configuration:', error);
            return DEFAULT_ANALYSIS_CONFIGURATION;
        }
    }

    /**
     * Save configuration to storage
     */
    public async saveConfiguration(configuration: AnalysisConfiguration): Promise<void> {
        try {
            const configPath = this.getConfigurationPath();
            
            // Ensure directory exists
            await fs.mkdir(this.getConfigurationFolder(), { recursive: true });
            
            // Create configuration file structure
            const configFile: AnalysisConfigurationFile = {
                metadata: {
                    version: '1.0.0',
                    lastModified: Date.now(),
                    createdBy: 'Code-XR New Code Analysis'
                },
                configuration: configuration
            };
            
            // Write to file
            const configString = JSON.stringify(configFile, null, 2);
            await fs.writeFile(configPath, configString, 'utf8');
            
            // Update cache
            this.cachedConfiguration = configuration;
            
            logger.debug('Configuration saved to storage:', configuration);
            
        } catch (error) {
            logger.error('Error saving configuration:', error);
            throw error;
        }
    }

    /**
     * Get specific setting value
     */
    public async getAnalysisFileMode(): Promise<AnalysisFileMode> {
        const config = await this.loadConfiguration();
        return config.analysisFileMode;
    }

    /**
     * Set specific setting value
     */
    public async setAnalysisFileMode(mode: AnalysisFileMode): Promise<void> {
        const config = await this.loadConfiguration();
        const updatedConfig = {
            ...config,
            analysisFileMode: mode
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `Analysis file mode changed to: ${mode}`);
    }

    /**
     * Get analysis directory mode setting
     */
    public async getAnalysisDirectoryMode(): Promise<AnalysisDirectoryMode> {
        const config = await this.loadConfiguration();
        return config.analysisDirectoryMode;
    }

    /**
     * Set analysis directory mode setting
     */
    public async setAnalysisDirectoryMode(mode: AnalysisDirectoryMode): Promise<void> {
        const config = await this.loadConfiguration();
        const updatedConfig = {
            ...config,
            analysisDirectoryMode: mode
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `Analysis directory mode changed to: ${mode}`);
    }

    /**
     * Get view theme setting
     */
    public async getViewTheme(): Promise<ViewTheme> {
        const config = await this.loadConfiguration();
        return config.viewTheme;
    }

    /**
     * Set view theme setting
     */
    public async setViewTheme(theme: ViewTheme): Promise<void> {
        const config = await this.loadConfiguration();
        const updatedConfig = {
            ...config,
            viewTheme: theme
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `View theme changed to: ${theme}`);
    }

    /**
     * Get auto-analysis delay setting
     */
    public async getAutoAnalysisDelay(): Promise<AutoAnalysisDelayConfig> {
        const config = await this.loadConfiguration();
        return config.autoAnalysisDelay;
    }

    /**
     * Set auto-analysis delay setting
     */
    public async setAutoAnalysisDelay(delayConfig: AutoAnalysisDelayConfig): Promise<void> {
        const config = await this.loadConfiguration();
        const updatedConfig = {
            ...config,
            autoAnalysisDelay: delayConfig
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `Auto-analysis delay changed to: ${JSON.stringify(delayConfig)}`);
    }

    /**
     * Get auto-analysis enabled setting
     */
    public async getAutoAnalysisEnabled(): Promise<boolean> {
        const config = await this.loadConfiguration();
        return config.autoAnalysisDelay.autoAnalysisEnabled;
    }

    /**
     * Set auto-analysis enabled setting
     */
    public async setAutoAnalysisEnabled(enabled: boolean): Promise<void> {
        const config = await this.loadConfiguration();
        const updatedConfig = {
            ...config,
            autoAnalysisDelay: {
                ...config.autoAnalysisDelay,
                autoAnalysisEnabled: enabled
            }
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `Auto-analysis enabled changed to: ${enabled}`);
    }

    /**
     * Update multiple settings at once
     */
    public async updateConfiguration(updates: Partial<AnalysisConfiguration>): Promise<void> {
        const currentConfig = await this.loadConfiguration();
        const updatedConfig = {
            ...currentConfig,
            ...updates
        };
        await this.saveConfiguration(updatedConfig);
        logger.debug(() => `Configuration updated with: ${JSON.stringify(updates)}`);
    }

    /**
     * Reset configuration to defaults
     */
    public async resetConfiguration(): Promise<void> {
        await this.saveConfiguration(DEFAULT_ANALYSIS_CONFIGURATION);
        this.cachedConfiguration = null; // Clear cache
    }

    /**
     * Get configuration file path for debugging
     */
    public getConfigurationFilePath(): string {
        return this.getConfigurationPath();
    }

    /**
     * Check if configuration file exists
     */
    public async configurationExists(): Promise<boolean> {
        try {
            const configPath = this.getConfigurationPath();
            await fs.stat(configPath);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Debug method to get current configuration file content
     */
    public async debugGetConfigurationFileContent(): Promise<string | null> {
        try {
            const configPath = this.getConfigurationPath();
            return await fs.readFile(configPath, 'utf8');
        } catch (error) {
            logger.warn('Configuration file not found or error reading:', error);
            return null;
        }
    }

    /**
     * Force reload configuration from disk (bypassing cache)
     */
    public async forceReloadConfiguration(): Promise<AnalysisConfiguration> {
        this.cachedConfiguration = null;
        return await this.loadConfiguration();
    }

    /**
     * Get chart type for file analysis
     */
    public async getChartTypeFile(): Promise<ChartType> {
        const config = await this.loadConfiguration();
        return String(config.chartTypeFile) === 'codexr-boats' ? 'boats' : config.chartTypeFile;
    }

    /**
     * Set chart type for file analysis
     */
    public async setChartTypeFile(chartType: ChartType): Promise<void> {
        await this.updateConfiguration({ chartTypeFile: chartType });
    }

    /**
     * Get dimension mapping for file analysis
     */
    public async getDimensionMappingFile(): Promise<DimensionMapping> {
        const config = await this.loadConfiguration();
        // A mapping saved before boats had windows/glow gets their defaults (#383).
        return usableMapping(String(await this.getChartTypeFile()), config.dimensionMappingFile, false);
    }

    /**
     * Set dimension mapping for file analysis
     */
    public async setDimensionMappingFile(mapping: DimensionMapping): Promise<void> {
        await this.updateConfiguration({ dimensionMappingFile: mapping });
    }

    /**
     * The person chose a chart (#1230): it comes with its own mapping, saved
     * together, so the next analysis opens. The chart already set keeps theirs.
     */
    public async chooseChart(target: 'file' | 'directory', chart: ChartType): Promise<void> {
        const directory = target === 'directory';
        const current = directory ? await this.getDirectoryChartType() : await this.getChartTypeFile();
        if (current === chart) {
            return;
        }
        const mapping = defaultChartMapping(String(chart), directory);
        await this.updateConfiguration(directory
            ? { chartTypeDirectory: chart, dimensionMappingDirectory: mapping }
            : { chartTypeFile: chart, dimensionMappingFile: mapping });
    }

    /**
     * Get current analysis mode (alias for getAnalysisFileMode for compatibility)
     */
    public async getAnalysisMode(): Promise<AnalysisFileMode> {
        return await this.getAnalysisFileMode();
    }

    /**
     * Set analysis mode (alias for setAnalysisFileMode for compatibility)
     */
    public async setAnalysisMode(mode: AnalysisFileMode): Promise<void> {
        await this.setAnalysisFileMode(mode);
    }

    /**
     * Get Files by Language sorting configuration
     */
    public async getFilesByLanguageSorting(): Promise<FilesByLanguageSortingConfig> {
        const config = await this.loadConfiguration();
        return config.filesByLanguageSorting;
    }

    /**
     * Set Files by Language sorting configuration
     */
    public async setFilesByLanguageSorting(sortingConfig: FilesByLanguageSortingConfig): Promise<void> {
        await this.updateConfiguration({ filesByLanguageSorting: sortingConfig });
        logger.debug('Files by Language sorting configuration updated:', sortingConfig);
    }

    // ============================================================================
    // Directory Chart Type Methods
    // ============================================================================

    /**
     * Get chart type for directory analysis
     */
    public async getDirectoryChartType(): Promise<ChartType> {
        const config = await this.loadConfiguration();
        return String(config.chartTypeDirectory) === 'codexr-boats' ? 'boats' : config.chartTypeDirectory;
    }

    /**
     * Set chart type for directory analysis
     */
    public async setDirectoryChartType(chartType: ChartType): Promise<void> {
        await this.updateConfiguration({ chartTypeDirectory: chartType });
    }

    // ============================================================================
    // Directory Dimension Mapping Methods
    // ============================================================================

    /**
     * Get dimension mapping for directory analysis
     */
    public async getDimensionMappingDirectory(): Promise<DimensionMapping> {
        const config = await this.loadConfiguration();
        return usableMapping(String(await this.getDirectoryChartType()), config.dimensionMappingDirectory, true);
    }

    /**
     * Set dimension mapping for directory analysis
     */
    public async setDimensionMappingDirectory(mapping: DimensionMapping): Promise<void> {
        await this.updateConfiguration({ dimensionMappingDirectory: mapping });
    }

    /**
     * Get XR Babia UI configuration.
     */
    public async getXRBabiaUiConfig(): Promise<XRBabiaUiConfig> {
        const config = await this.loadConfiguration();
        return {
            visibleByDefault: config.xrBabiaUi.visibleByDefault !== false,
        };
    }

    /**
     * Set XR Babia UI configuration.
     */
    public async setXRBabiaUiConfig(value: XRBabiaUiConfig): Promise<void> {
        await this.updateConfiguration({
            xrBabiaUi: {
                visibleByDefault: value.visibleByDefault !== false,
            },
        });
    }

}

