import * as vscode from 'vscode';
import type { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import type { ChartType } from '../../../../core/analysis/configuration/analysisConfiguration';
import { BabiaChartRegistry } from '../../../../core/charts/chartRegistry';
import { type AnalysisSetting, errorText, settingCommand, settingRow } from './settingModel';

/** The chart a file analysis draws, and the one of a directory analysis. */
interface ChartTarget {
    label: string;
    contextValue: string;
    command: string;
    commandTitle: string;
    commandDescription: string;
    modes: string;
    readChart(storage: AnalysisConfigurationStorage): Promise<ChartType>;
    readMode(storage: AnalysisConfigurationStorage): Promise<string>;
    unknownChart(id: string): string;
    rowDescription(chartName: string, mode: string): string;
    placeHolder: string;
    pickTitle(mode: string): string;
    confirmation(chartName: string, mode: string): string;
}

export const CHART_TARGETS: Readonly<Record<'file' | 'directory', ChartTarget>> = {
    file: {
        label: 'Chart Type (File)',
        contextValue: 'chartTypeFileSetting',
        command: 'codeXR.analysis.selectChartTypeFile',
        commandTitle: 'Select Chart Type for File Analysis',
        commandDescription: 'Select chart type for file analysis visualization',
        modes: 'XR, LivePanel',
        readChart: (storage) => storage.getChartTypeFile(),
        readMode: (storage) => storage.getAnalysisFileMode(),
        unknownChart: (id) => id,
        rowDescription: (chartName) => `${chartName} for XR mode`,
        placeHolder: 'Select a chart type for file analysis visualization',
        pickTitle: (mode) => `Chart Type Selection for ${mode} Analysis`,
        confirmation: (chartName, mode) => `Chart type set to: ${chartName} for ${mode} mode`,
    },
    directory: {
        label: 'Chart Type (Directory)',
        contextValue: 'chartTypeDirectorySetting',
        command: 'codeXR.analysis.selectChartTypeDirectory',
        commandTitle: 'Select Chart Type for Directory Analysis',
        commandDescription: 'Select chart type for directory analysis visualization',
        modes: 'XR, XRDeep, LivePanel, LivePanelDeep',
        readChart: (storage) => storage.getDirectoryChartType(),
        readMode: (storage) => storage.getAnalysisDirectoryMode(),
        unknownChart: () => 'Unknown Chart',
        rowDescription: (_chartName, mode) => `${mode} Mode`,
        placeHolder: 'Select a chart type for directory analysis visualization',
        pickTitle: (mode) => `Chart Type Selection for ${mode} Directory Analysis`,
        confirmation: (chartName, mode) => `Chart type set to: ${chartName} for ${mode} directory analysis`,
    },
};

export function chartTypeSetting(
    target: 'file' | 'directory',
    storage: AnalysisConfigurationStorage,
    registry: Pick<BabiaChartRegistry, 'getChart' | 'getAllCharts'> = BabiaChartRegistry.getInstance(),
): AnalysisSetting {
    const texts = CHART_TARGETS[target];

    async function choose(): Promise<void> {
        const mode = await texts.readMode(storage);
        const charts = registry.getAllCharts();
        if (charts.length === 0) {
            void vscode.window.showErrorMessage('No chart templates available');
            return;
        }
        const picked = await vscode.window.showQuickPick(charts.map((chart) => ({
            label: chart.name,
            description: chart.description,
            detail: `Category: ${chart.category} | Supports: ${texts.modes}`,
            chart,
        })), { placeHolder: texts.placeHolder, title: texts.pickTitle(mode), canPickMany: false });
        if (picked) {
            // The chart comes with the mapping it starts with (#1230).
            await storage.chooseChart(target, picked.chart.id as ChartType);
            void vscode.window.showInformationMessage(texts.confirmation(picked.chart.name, mode));
        }
    }

    return {
        async row() {
            const id = await texts.readChart(storage);
            const mode = await texts.readMode(storage);
            const chartName = registry.getChart(id)?.name ?? texts.unknownChart(id);
            return settingRow({
                label: `${texts.label}: ${chartName}`,
                icon: ['graph', 'charts.purple'],
                tooltip: `Current chart type: ${chartName} for ${mode} mode. Click to change chart type.`,
                description: texts.rowDescription(chartName, mode),
                contextValue: texts.contextValue,
                command: [texts.command, texts.commandTitle],
            });
        },
        commands: (refresh) => [settingCommand({
            id: texts.command,
            description: texts.commandDescription,
            failure: (error) => `Failed to select chart type: ${errorText(error)}`,
            run: () => choose().finally(refresh),
        })],
    };
}
