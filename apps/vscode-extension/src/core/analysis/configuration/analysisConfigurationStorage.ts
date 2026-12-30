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
import { replaceFile } from '../../common/replaceFile';
import { SerialQueue } from '../../common/serialTasks';
import type { GlobalStorageContext } from '../../host/hostPaths';

const logger = getLogger('ANALYSIS');

// Until 1.3.0 the default chart was BabiaXR's city, saved like a choice. Read
// from a file of that version it means "the default", which is our city now; a
// file saved since carries the new version, so choosing Babia Boats holds.
const BOATS_BY_DEFAULT_VERSION = '1.0.0';
const CONFIGURATION_VERSION = '1.1.0';

function cityInsteadOfBoats(chart: ChartType): ChartType {
    return ['boats', 'codexr-boats'].includes(String(chart)) ? 'city' : chart;
}

/** What a file says, over the defaults of the settings it has never heard of. */
function readConfiguration(file: AnalysisConfigurationFile): AnalysisConfiguration {
    const configuration = { ...DEFAULT_ANALYSIS_CONFIGURATION, ...file.configuration };
    if ((file.metadata?.version ?? BOATS_BY_DEFAULT_VERSION) !== BOATS_BY_DEFAULT_VERSION) {
        return configuration;
    }
    return {
        ...configuration,
        chartTypeFile: cityInsteadOfBoats(configuration.chartTypeFile),
        chartTypeDirectory: cityInsteadOfBoats(configuration.chartTypeDirectory),
    };
}

/** Changes with every save of the file (each one renames a new file over it); null when there is none. */
async function fileVersion(file: string): Promise<string | null> {
    try {
        const { mtimeMs, size, ino } = await fs.stat(file);
        return `${mtimeMs}-${size}-${ino}`;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

export class AnalysisConfigurationStorage {
    private static instance: AnalysisConfigurationStorage;
    private readonly STORAGE_FOLDER = 'codexr_analysis';
    private readonly CONFIG_FILE = 'configuration_analysis.json';
    private context: GlobalStorageContext;
    private cachedConfiguration: AnalysisConfiguration | null = null;
    private cachedVersion: string | null = null;
    private readonly updates = new SerialQueue();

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
     * Load configuration from storage. The file is read again when it changed:
     * every window writes the same one.
     */
    public async loadConfiguration(): Promise<AnalysisConfiguration> {
        const configPath = this.getConfigurationPath();
        try {
            const version = await fileVersion(configPath);
            if (this.cachedConfiguration && version === this.cachedVersion) {
                return this.cachedConfiguration;
            }
            if (version === null) {
                logger.debug('No configuration file yet, creating it with the defaults');
                await this.saveConfiguration(DEFAULT_ANALYSIS_CONFIGURATION);
                return DEFAULT_ANALYSIS_CONFIGURATION;
            }

            const configFile: AnalysisConfigurationFile = JSON.parse(await fs.readFile(configPath, 'utf8'));
            const configuration = readConfiguration(configFile);
            this.cachedConfiguration = configuration;
            this.cachedVersion = version;
            logger.debug('Configuration loaded from storage:', configuration);
            return configuration;
        } catch (error) {
            // Left as it is: it may be readable a moment later.
            logger.error('Error loading configuration:', error);
            return this.cachedConfiguration ?? DEFAULT_ANALYSIS_CONFIGURATION;
        }
    }

    /**
     * Save configuration to storage
     */
    private async saveConfiguration(configuration: AnalysisConfiguration): Promise<void> {
        const configPath = this.getConfigurationPath();
        const configFile: AnalysisConfigurationFile = {
            metadata: {
                version: CONFIGURATION_VERSION,
                lastModified: Date.now(),
                createdBy: 'Code-XR New Code Analysis'
            },
            configuration: configuration
        };
        try {
            await replaceFile(configPath, JSON.stringify(configFile, null, 2));
            this.cachedConfiguration = configuration;
            this.cachedVersion = await fileVersion(configPath);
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
        await this.updateConfiguration({ analysisFileMode: mode });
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
        await this.updateConfiguration({ analysisDirectoryMode: mode });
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
        await this.updateConfiguration({ viewTheme: theme });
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
        await this.updateConfiguration({ autoAnalysisDelay: delayConfig });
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
        await this.updateConfiguration(config => ({
            autoAnalysisDelay: {
                ...config.autoAnalysisDelay,
                autoAnalysisEnabled: enabled
            }
        }));
        logger.debug(() => `Auto-analysis enabled changed to: ${enabled}`);
    }

    /**
     * Update multiple settings at once, given or worked out from the current
     * ones. One update at a time: each reads what the previous one wrote.
     */
    public async updateConfiguration(
        updates: Partial<AnalysisConfiguration> | ((current: AnalysisConfiguration) => Partial<AnalysisConfiguration>),
    ): Promise<void> {
        await this.updates.run(async () => {
            const current = await this.loadConfiguration();
            const changes = typeof updates === 'function' ? updates(current) : updates;
            await this.saveConfiguration({ ...current, ...changes });
            logger.debug(() => `Configuration updated with: ${JSON.stringify(changes)}`);
        });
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
     * Get chart type for file analysis
     */
    public async getChartTypeFile(): Promise<ChartType> {
        const config = await this.loadConfiguration();
        return config.chartTypeFile;
    }

    /**
     * Get dimension mapping for file analysis
     */
    public async getDimensionMappingFile(): Promise<DimensionMapping> {
        const config = await this.loadConfiguration();
        // A mapping saved before the city had windows/glow gets their defaults (#383).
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
        return config.chartTypeDirectory;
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
}
