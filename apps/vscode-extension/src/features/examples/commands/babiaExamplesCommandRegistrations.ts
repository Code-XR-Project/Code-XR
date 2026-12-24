import * as vscode from 'vscode';
import { BabiaExamplesCommands } from './babiaExamplesCommands';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';

export function getBabiaExamplesCommandRegistrations(
    context: vscode.ExtensionContext,
    rescanSection: () => Promise<boolean>,
): ExtensionCommandRegistration[] {
    return BabiaExamplesCommands.getCommandRegistrations(context, rescanSection);
}
