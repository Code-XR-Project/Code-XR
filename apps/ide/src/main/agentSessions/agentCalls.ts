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
