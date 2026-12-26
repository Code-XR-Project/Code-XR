import * as vscode from 'vscode';
import { SectionProvider } from '../../../platform/tree/baseInterfaces';
import { VisualizeDataModularTreeItem, VisualizeDataModularItemFactory } from './visualizeDataSectionItems';
import { VisualizeDataStateManager } from '../model/visualizeDataState';
import { VisualizeDataModel } from '../model/visualizeDataModel';

/**
 * Visualize Data section provider - manages data visualization configuration and launch
 */
export class VisualizeDataSectionProvider implements SectionProvider<VisualizeDataModularTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<VisualizeDataModularTreeItem | undefined | null | void> =
        new vscode.EventEmitter<VisualizeDataModularTreeItem | undefined | null | void>();

    readonly onDidChangeTreeData: vscode.Event<VisualizeDataModularTreeItem | undefined | null | void> =
        this._onDidChangeTreeData.event;

    private stateSubscription: vscode.Disposable | null = null;

    constructor(private context: vscode.ExtensionContext) {}

    /**
     * Get children items for the Visualize Data section
     */
    async getChildren(element?: VisualizeDataModularTreeItem): Promise<VisualizeDataModularTreeItem[]> {
        this.ensureStateSubscription();
        VisualizeDataModel.validateAndCleanState(this.context);

        if (!element) {
            return VisualizeDataModularItemFactory.createVisualizeDataItems(this.context);
        }

        switch (element.visualizeDataItemType) {
            case 'dimension-mapping':
                return this.getDimensionMappingChildren();
            case 'browse-visualizations':
                return this.getBrowseVisualizationChildren();
            default:
                return [];
        }
    }

    /**
     * Get dimension mapping children
     */
    private getDimensionMappingChildren(): VisualizeDataModularTreeItem[] {
        let state = undefined;
        if (VisualizeDataStateManager.hasInstance()) {
            const stateManager = VisualizeDataStateManager.getInstance(this.context);
            state = stateManager.getState();
        }

        return VisualizeDataModularItemFactory.createDimensionMappingItems(this.context, state);
    }

    /**
     * Get browse visualization children
     */
    private async getBrowseVisualizationChildren(): Promise<VisualizeDataModularTreeItem[]> {
        return VisualizeDataModularItemFactory.createBrowseVisualizationItems(this.context);
    }

    /**
     * Refresh the section
     */
    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    dispose(): void {
        this.stateSubscription?.dispose();
        this.stateSubscription = null;
    }

    private ensureStateSubscription(): void {
        if (this.stateSubscription) {
            return;
        }

        const stateManager = VisualizeDataStateManager.getInstance(this.context);
        this.stateSubscription = stateManager.onStateChanged(() => {
            this.refresh();
        });
    }
}
