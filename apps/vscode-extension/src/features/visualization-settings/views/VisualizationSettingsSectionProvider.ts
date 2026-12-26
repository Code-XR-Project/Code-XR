import * as vscode from 'vscode';
import { SectionProvider } from '../../../platform/tree/baseInterfaces';
import { VisualizationSettingsModularTreeItem, VisualizationSettingsModularItemFactory } from './visualizationSettingsSectionItems';
import { VisualizationSettingsStorage } from '../../../core/charts/settings/settingsStorage';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('VISUALIZATION_SETTINGS_MODULAR');

/**
 * Visualization Settings section provider - manages visualization rendering preferences
 */
export class VisualizationSettingsSectionProvider implements SectionProvider<VisualizationSettingsModularTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<VisualizationSettingsModularTreeItem | undefined | null | void> = 
        new vscode.EventEmitter<VisualizationSettingsModularTreeItem | undefined | null | void>();
    
    readonly onDidChangeTreeData: vscode.Event<VisualizationSettingsModularTreeItem | undefined | null | void> = 
        this._onDidChangeTreeData.event;

    private visualizationSettingsStorage: VisualizationSettingsStorage;

    constructor(private context: vscode.ExtensionContext) {
        logger.debug('Initializing Visualization Settings section provider');
        this.visualizationSettingsStorage = new VisualizationSettingsStorage(context);
    }

    /**
     * Get children items for the Visualization Settings section
     */
    async getChildren(element?: VisualizationSettingsModularTreeItem): Promise<VisualizationSettingsModularTreeItem[]> {
        // If element is provided, it means we're getting children for a specific item
        // For the Visualization Settings section, we only have flat items, so return empty for sub-items
        if (element) {
            return [];
        }

        logger.debug('Loading visualization settings section children with dynamic color icons');

        try {
            const currentSettings = this.visualizationSettingsStorage.getSettings();
            logger.debug(() => `Loading settings for dynamic icons: ${JSON.stringify(currentSettings)}`);
            
            const children = await VisualizationSettingsModularItemFactory.createVisualizationSettingsItems(
                currentSettings, 
                this.context
            );
            
            logger.debug(() => `Created ${children.length} visualization settings items with dynamic icons`);
            return children;

        } catch (error) {
            logger.error('Error loading visualization settings items:', error);
            return [VisualizationSettingsModularItemFactory.createErrorItem()];
        }
    }

    /**
     * Refresh the section
     */
    refresh(): void {
        logger.debug('Refreshing Visualization Settings section');
        this._onDidChangeTreeData.fire();
    }
}
