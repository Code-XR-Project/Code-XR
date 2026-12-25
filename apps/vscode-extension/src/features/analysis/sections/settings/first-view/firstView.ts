import * as vscode from 'vscode';
import { firstViewLabel, getFirstView } from '../../../../../core/server/analysis/firstView';
import { ServerSettingsManager } from '../../../../../core/server/serverSettingsManager';
import { CodeAnalysisTreeItem } from '../../../views/analysisItems';

export const CHOOSE_FIRST_VIEW_COMMAND = 'codeXR.analysis.chooseFirstView';

/** Whether a launched analysis opens its page by itself (Server Configuration > Auto-Open). */
export function opensByItself(): boolean {
    return ServerSettingsManager.getInstance().getServerSettings().launch.autoOpen;
}

/** The "First View" row of Analysis Settings (#1217): what an analysis opens on, and whether anything opens. */
export function createFirstViewItem(): CodeAnalysisTreeItem {
    const label = firstViewLabel(getFirstView());
    const opens = opensByItself();
    return new CodeAnalysisTreeItem(
        `First View: ${label}`,
        vscode.TreeItemCollapsibleState.None,
        'analysis-result',
        { command: CHOOSE_FIRST_VIEW_COMMAND, title: 'Choose the First View' },
        new vscode.ThemeIcon('eye'),
        `What a new analysis shows first in the XR scene, not in the LivePanel (${label}), and whether its page opens by itself (${opens ? 'yes' : 'no'}). Click to change either.`,
        opens ? 'opens by itself' : 'does not open by itself',
        'firstViewSetting',
    );
}
