import * as vscode from 'vscode';
import { TerminalChats, type HostTerminal } from '../../../core/server/analysis/terminalChats';
import { getLogger } from '../../../platform/logging/sink';

/** #1224: the Claude Code of VS Code's terminals can be talked to from the scene (core/server/analysis/terminalChats.ts). */

const logger = getLogger('TERMINAL_CHATS');

async function openTerminals(): Promise<HostTerminal[]> {
    const found = await Promise.all(vscode.window.terminals.filter((terminal) => terminal.exitStatus === undefined).map(async (terminal) => {
        const pid = await terminal.processId;
        return pid === undefined ? null : { pid, send: (text: string, enter: boolean) => terminal.sendText(text, enter) };
    }));
    return found.filter((terminal): terminal is HostTerminal => terminal !== null);
}

export function registerTerminalChats(context: vscode.ExtensionContext): void {
    const chats = new TerminalChats({ terminals: openTerminals, log: (line) => logger.warn(line) });
    chats.start();
    context.subscriptions.push({ dispose: () => { void chats.stop(); } });
}
