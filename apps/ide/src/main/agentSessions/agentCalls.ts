import { isChatSyncTool, type ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import type { AgentCatalog } from './agentCatalog.ts';
import type { AcpClientHandlers } from './acpConnection.ts';
import { errorMessage } from './acpMapping.ts';

/** Small guards shared by everything that talks to an agent for the chats. */

/** The largest file handed to an agent or shown from its edits. */
export const MAX_READ_FILE = 10 * 1024 * 1024;

/** Fails with `message` when `promise` takes longer than `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(errorMessage(error)));
            },
        );
    });
}

export function requireString(value: unknown, what: string, max = 4096): string {
    if (typeof value !== 'string' || !value || value.length > max) {
        throw new Error(`Invalid ${what}.`);
    }
    return value;
}

/** The size of a terminal the page asked for; 100 x 30 when it is not one. */
export function terminalSize(cols: unknown, rows: unknown): { readonly cols: number; readonly rows: number } {
    const size = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 1000 ? value : fallback);
    return { cols: size(cols, 100), rows: size(rows, 30) };
}

/** A handler set that refuses everything: probes and logins never run a turn. */
export const REFUSING_HANDLERS: AcpClientHandlers = {
    onUpdate: () => undefined,
    requestPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    readTextFile: () => Promise.reject(new Error('No project is open for this agent.')),
    writeTextFile: () => Promise.reject(new Error('No project is open for this agent.')),
    createTerminal: () => Promise.reject(new Error('No project is open for this agent.')),
    terminalOutput: () => {
        throw new Error('Unknown terminal.');
    },
    waitForTerminalExit: () => Promise.reject(new Error('Unknown terminal.')),
    killTerminal: () => undefined,
    releaseTerminal: () => undefined,
};

/** #953: the tool behind an agent, when it is a preset Code-XR can sync with. */
export function syncToolOf(catalog: AgentCatalog, agentRef: string): ChatSyncToolId | null {
    const preset = catalog.definition(agentRef)?.preset;
    return isChatSyncTool(preset) ? preset : null;
}
