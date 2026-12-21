import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../platform/commands/commandRegistry';
import { openFuturesPanel } from './futuresPanel';
import { isFeaturePaused, pausedFeatureMessage } from '../../core/analysis/launch/pausedFeatures';

/** #1003 (FU3): "Code-XR: Explore Alternative Futures...". */
export const EXPLORE_FUTURES_COMMAND = 'codeXR.futures.explore';

export function getFuturesCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [{
        id: EXPLORE_FUTURES_COMMAND,
        module: 'ANALYSIS',
        description: 'Implement a change in several ways at once and compare the results',
        // #1113: paused to focus on Agent Flow; the command stays registered (hidden from the palette) and says so.
        handler: () => isFeaturePaused('futures')
            ? void vscode.window.showInformationMessage(pausedFeatureMessage('futures'))
            : openFuturesPanel(context),
        errorMessage: 'Alternative futures could not be opened',
    }];
}
