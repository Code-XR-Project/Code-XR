import * as vscode from 'vscode';
import { setFirstView } from '../../../core/server/analysis/firstView';

/** #1217: `codeXR.analysis.firstView`, handed to the core on activation and on every change; the next analysis follows it. */
export function registerFirstView(context: vscode.ExtensionContext, onChange: () => void): void {
    const apply = (): void => setFirstView(vscode.workspace.getConfiguration('codeXR').get<unknown>('analysis.firstView'));
    apply();
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('codeXR.analysis.firstView')) {
            apply();
            onChange();
        }
    }));
}
