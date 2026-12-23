import * as vscode from 'vscode';
import { CodeAnalysisTreeItem } from '../../views/analysisItems';
import { getLogger } from '../../../../platform/logging/sink';
import { createAnalysisSettings } from './analysisSettings';
import type { AnalysisSetting } from './settingModel';

const logger = getLogger('ANALYSIS');

/** The Analysis Settings subsection of the sidebar. The rows read the stored values on every draw. */
export class AnalysisSettingsSubsectionProvider {
    private readonly settings: readonly AnalysisSetting[];

    constructor(context: vscode.ExtensionContext) {
        this.settings = createAnalysisSettings(context);
    }

    getSubsectionItem(): CodeAnalysisTreeItem {
        return new CodeAnalysisTreeItem(
            'Analysis Settings',
            vscode.TreeItemCollapsibleState.Expanded,
            'subsection',
            undefined,
            new vscode.ThemeIcon('gear'),
            'Configure analysis behavior and preferences',
            'Configuration options',
            'analysisSettingsSubsection',
        );
    }

    async getChildren(): Promise<CodeAnalysisTreeItem[]> {
        try {
            return await Promise.all(this.settings.map((setting) => setting.row()));
        } catch (error) {
            logger.error('Error getting Analysis Settings children:', error);
            return [new CodeAnalysisTreeItem(
                'Error loading settings',
                vscode.TreeItemCollapsibleState.None,
                'error',
                undefined,
                new vscode.ThemeIcon('error'),
                `Failed to load analysis settings: ${error}`,
                'Configuration error',
                'analysisSettingsError',
            )];
        }
    }

    /** The rows under a setting that opens. */
    async getSettingChildren(element: CodeAnalysisTreeItem): Promise<CodeAnalysisTreeItem[]> {
        const children = this.settings.find((setting) => setting.children?.of === element.contextValue)?.children;
        try {
            return await children?.rows() ?? [];
        } catch (error) {
            logger.error(`Error getting children for setting ${element.contextValue}:`, error);
            return [];
        }
    }
}
