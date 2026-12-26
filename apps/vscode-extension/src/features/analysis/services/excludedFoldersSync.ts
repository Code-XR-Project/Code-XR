import * as vscode from 'vscode';
import { setExcludedFolders } from '../../../core/analysis/watchers/excludedFolders';

/** #1168: `codeXR.analysis.excludedFolders`, handed to the core on activation and on every change; the next analysis follows it. */
export function registerExcludedFolders(context: vscode.ExtensionContext): void {
    const apply = (): void => setExcludedFolders(vscode.workspace.getConfiguration('codeXR').get<unknown>('analysis.excludedFolders'));
    apply();
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('codeXR.analysis.excludedFolders')) {
            apply();
        }
    }));
}
