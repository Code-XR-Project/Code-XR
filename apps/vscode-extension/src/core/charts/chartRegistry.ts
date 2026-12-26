import { ChartMetadata } from './chartModels';
import { chartTemplates } from './templateCharts';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('BABIA_TEMPLATES');

/**
 * BabiaXR Chart Registry
 * Central registry for available chart types and their metadata
 */
export class BabiaChartRegistry {
    private static instance: BabiaChartRegistry;
    private charts: Map<string, ChartMetadata> = new Map();

    private constructor() {
        this.initializeCharts();
    }

    /**
     * Get the singleton instance
     */
    public static getInstance(): BabiaChartRegistry {
        if (!BabiaChartRegistry.instance) {
            BabiaChartRegistry.instance = new BabiaChartRegistry();
        }
        return BabiaChartRegistry.instance;
    }

    /**
     * Initialize all chart definitions from templates
     */
    private initializeCharts(): void {
        // Register all chart templates
        for (const chartTemplate of chartTemplates) {
            this.charts.set(chartTemplate.id, chartTemplate);
        }

        logger.debug('Initialized chart registry with chart templates');
    }

    /**
     * Get a chart by ID
     */
    public getChart(chartId: string): ChartMetadata | undefined {
        return this.charts.get(chartId);
    }

    /**
     * Get all available charts
     */
    public getAllCharts(): ChartMetadata[] {
        return Array.from(this.charts.values());
    }

    /**
     * Check if a chart type exists
     */
    public hasChart(chartId: string): boolean {
        return this.charts.has(chartId);
    }
}
