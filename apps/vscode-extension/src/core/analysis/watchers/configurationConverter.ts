/**
 * Configuration Converter
 * Turns the AutoAnalysisDelay setting into milliseconds.
 */

import type { AnalysisConfigurationStorage } from '../configuration/analysisConfigurationStorage';
import { AutoAnalysisDelayConfig } from '../configuration/analysisConfiguration';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('CONFIG_CONVERTER');

export class ConfigurationConverter {
    
    /**
     * The delay in milliseconds
     */
    public static convertToMilliseconds(config: AutoAnalysisDelayConfig): number {
        logger.debug(`Converting delay config`, config);
        
        switch (config.type) {
            case 'RealTime':
                return 0;
            case '1s':
                return 1000;
            case '3s':
                return 3000;
            case '5s':
                return 5000;
            case '10s':
                return 10000;
            case 'Custom':
                return config.customMs ?? 3000; // 3 s when there is no custom value
            default:
                logger.warn(`Unknown delay type ${config.type}, defaulting to 3s`);
                return 3000;
        }
    }
}

/** How long a watcher waits after a save, in milliseconds; -1 when auto-analysis is off. */
export async function loadAutoAnalysisDelay(storage: AnalysisConfigurationStorage): Promise<number> {
    try {
        if (!await storage.getAutoAnalysisEnabled()) {
            return -1;
        }
        const { autoAnalysisDelay } = await storage.loadConfiguration();
        return ConfigurationConverter.convertToMilliseconds(autoAnalysisDelay);
    } catch {
        return 3000;
    }
}
