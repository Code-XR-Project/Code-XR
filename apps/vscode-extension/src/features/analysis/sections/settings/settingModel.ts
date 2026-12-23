import * as vscode from 'vscode';
import { CodeAnalysisTreeItem } from '../../views/analysisItems';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import { getLogger } from '../../../../platform/logging/sink';

const logger = getLogger('ANALYSIS_SETTINGS');

/**
 * One setting of the Analysis Settings subsection: its row, the rows under it
 * and the commands that change it. A setting keeps no value of its own: every
 * read and every change goes to the stored configuration.
 */
export interface AnalysisSetting {
    row(): Promise<CodeAnalysisTreeItem> | CodeAnalysisTreeItem;
    /** For a row that opens; the row's contextValue leads back to its setting. */
    children?: {
        readonly of: string;
        rows(): Promise<CodeAnalysisTreeItem[]>;
    };
    /** `refresh` redraws the sidebar. */
    commands(refresh: () => void): ExtensionCommandRegistration[];
}

export interface SettingRowSpec {
    label: string;
    icon: readonly [id: string, color?: string];
    tooltip: string;
    description?: string;
    contextValue: string;
    /** What a click runs. */
    command?: readonly [id: string, title: string, ...args: unknown[]];
    /** The row has rows under it. */
    opens?: boolean;
    type?: 'analysis-result' | 'subsection';
}

export function settingRow(spec: SettingRowSpec): CodeAnalysisTreeItem {
    const [icon, color] = spec.icon;
    const [command, title, ...args] = spec.command ?? [];
    return new CodeAnalysisTreeItem(
        spec.label,
        spec.opens ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
        spec.type ?? 'subsection',
        command && title ? { command, title, arguments: args } : undefined,
        new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined),
        spec.tooltip,
        spec.description,
        spec.contextValue,
    );
}

export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** A command that shows its own failure, in the words `failure` gives. */
export function settingCommand(spec: {
    id: string;
    description: string;
    run(...args: any[]): Promise<void>;
    failure(error: unknown): string;
    errorMessage?: string;
}): ExtensionCommandRegistration {
    return {
        id: spec.id,
        module: 'ANALYSIS',
        description: spec.description,
        errorMessage: spec.errorMessage,
        handler: async (...args: any[]) => {
            try {
                await spec.run(...args);
            } catch (error) {
                logger.error(`${spec.id} failed:`, error);
                void vscode.window.showErrorMessage(spec.failure(error));
            }
        },
    };
}
