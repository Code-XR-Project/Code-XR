/**
 * The page's `codexr_ipc` calls, stamped so the core hands them on in the
 * order they were made (#497).
 *
 * Tauri runs each command as a task of its own (after a fetch on its IPC
 * scheme, which the web engine may also reorder), so two
 * calls made in a row could reach the sidecar in either order, where
 * the earlier shell's `ipcRenderer.invoke` kept send order. Each call carries this
 * page's id, new at every page load, and a sequence number taken
 * synchronously when the call is made; the core (src-tauri/src/call_order.rs)
 * hands call `n` on only after call `n - 1`, and answers each as it finishes.
 */
import { decodeValue, encodeArgs } from '../shared/jsonCodec.ts';

export type TauriInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface IpcCalls {
    /** A `window.codexr` call: encoded, stamped, sent, its answer decoded; rejects with the IDE's message shape. */
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    /** Sends arguments already encoded (the answer of a script the IDE ran here), stamped like any call. */
    send(channel: string, encodedArgs: unknown[]): Promise<unknown>;
}

/** A page id: random, so a reloaded page never continues the old page's numbering. */
export function newPageId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
    return [...random(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createIpcCalls(tauriInvoke: TauriInvoke, page: string = newPageId()): IpcCalls {
    let next = 0;
    // Everything that can throw happens before the number is taken: a number taken is a call sent, or the core waits for it.
    const send = (channel: string, encodedArgs: unknown[]): Promise<unknown> => {
        const seq = next;
        next += 1;
        return tauriInvoke('codexr_ipc', { channel, args: encodedArgs, page, seq });
    };
    return {
        send,
        async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
            let result: unknown;
            try {
                // Encoded before `send` takes a number.
                result = await send(channel, encodeArgs(args));
            } catch (error) {
                // The IDE's rejection shape ("Error invoking remote method '<channel>': ..."), which the renderer strips where it shows one.
                throw new Error(`Error invoking remote method '${channel}': Error: ${error instanceof Error ? error.message : String(error)}`);
            }
            return decodeValue(result);
        },
    };
}
