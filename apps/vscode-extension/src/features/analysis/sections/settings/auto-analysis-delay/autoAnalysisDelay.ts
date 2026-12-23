/**
 * Debounce Time Setting Item
 * Manages the debounce time configuration with predefined and custom values
 */

import * as vscode from 'vscode';
import { CodeAnalysisTreeItem } from '../../../views/analysisItems';
import { AnalysisConfigurationStorage } from '../../../../../core/analysis/configuration/analysisConfigurationStorage';
import { AutoAnalysisDelayConfig, AutoAnalysisDelay } from '../../../../../core/analysis/configuration/analysisConfiguration';
import { getLogger } from '../../../../../platform/logging/sink';

const logger = getLogger('ANALYSIS');

export { AutoAnalysisDelayConfig, AutoAnalysisDelay } from '../../../../../core/analysis/configuration/analysisConfiguration';

export class AutoAnalysisDelaySetting {
    private currentDelayConfig: AutoAnalysisDelayConfig = { type: 'RealTime', autoAnalysisEnabled: true };
    private storage: AnalysisConfigurationStorage;

    constructor(context: vscode.ExtensionContext) {
        this.storage = AnalysisConfigurationStorage.getInstance(context);
        void this.loadSavedDelay();
    }

    /**
     * Get the tree item for this setting
     */
    async getSettingItem(): Promise<CodeAnalysisTreeItem> {
        // Always get the current value from storage to ensure it's up to date
        const currentDelay = await this.storage.getAutoAnalysisDelay();
        const delayDisplayText = this.getDelayDisplayText(currentDelay);
        
        const delayText = `Debounce Time: ${delayDisplayText}`;
        const iconPath = this.getDelayIcon(currentDelay);

        return new CodeAnalysisTreeItem(
            delayText,
            vscode.TreeItemCollapsibleState.None,
            'analysis-result',
            {
                command: 'codeXR.analysis.selectAutoAnalysisDelay',
                title: 'Select Debounce Time',
                arguments: []
            },
            iconPath,
            `Click to select delay between code changes and analysis trigger. Current: ${delayDisplayText}`,
            delayDisplayText,
            'autoAnalysisDelaySetting'
        );
    }

    /**
     * Get display text for current delay
     */
    private getDelayDisplayText(delayConfig?: AutoAnalysisDelayConfig): string {
        const configToUse = delayConfig ?? this.currentDelayConfig;
        if (configToUse.type === 'Custom') {
            const ms = configToUse.customMs || 0;
            return `Custom: ${ms}ms`;
        }
        return configToUse.type;
    }

    /**
     * Get appropriate icon for current delay
     */
    private getDelayIcon(delayConfig?: AutoAnalysisDelayConfig): vscode.ThemeIcon {
        const configToUse = delayConfig ?? this.currentDelayConfig;
        if (configToUse.type === 'RealTime') {
            return new vscode.ThemeIcon('zap', new vscode.ThemeColor('charts.green'));
        } else if (configToUse.type === 'Custom') {
            return new vscode.ThemeIcon('settings', new vscode.ThemeColor('charts.purple'));
        } else {
            return new vscode.ThemeIcon('clock', new vscode.ThemeColor('charts.blue'));
        }
    }

    /**
     * Set custom delay in milliseconds
     */
    async setCustomDelay(milliseconds: number): Promise<AutoAnalysisDelayConfig> {
        // Validate range (0-20000ms)
        const clampedMs = Math.max(0, Math.min(20000, milliseconds));
        
        this.currentDelayConfig = {
            type: 'Custom',
            customMs: clampedMs,
            autoAnalysisEnabled: this.currentDelayConfig.autoAnalysisEnabled
        };
        
        logger.debug(() => `Auto-analysis delay set to custom ${clampedMs}ms`);
        
        await this.saveDelayToSettings();
        
        return this.currentDelayConfig;
    }

    /**
     * Set specific predefined delay
     */
    async setDelay(delayType: AutoAnalysisDelay): Promise<void> {
        this.currentDelayConfig = {
            type: delayType,
            customMs: delayType === 'Custom' ? this.currentDelayConfig.customMs : undefined,
            autoAnalysisEnabled: this.currentDelayConfig.autoAnalysisEnabled
        };
        await this.saveDelayToSettings();
    }

    /**
     * Load saved delay from globalStorage
     */
    private async loadSavedDelay(): Promise<void> {
        try {
            const savedDelay = await this.storage.getAutoAnalysisDelay();
            this.currentDelayConfig = savedDelay;
            logger.debug(`Loaded auto-analysis delay from storage:`, savedDelay);
        } catch (error) {
            logger.error('Error loading saved delay, using default:', error);
            this.currentDelayConfig = { type: 'RealTime', autoAnalysisEnabled: true }; // Fallback to default
        }
    }

    /**
     * Save delay to globalStorage
     */
    private async saveDelayToSettings(): Promise<void> {
        try {
            await this.storage.setAutoAnalysisDelay(this.currentDelayConfig);
            logger.debug(`Saved auto-analysis delay to storage:`, this.currentDelayConfig);
        } catch (error) {
            logger.error('Error saving delay to storage:', error);
        }
    }
}
