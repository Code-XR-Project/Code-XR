/**
 * Keystrokes reach a terminal in the order they were typed (#489).
 *
 * Every `window.codexr` call is one `codexr_ipc` invocation, and Tauri runs
 * async commands on its runtime's worker threads, beside each other: two
 * calls made in a row can reach the pty in either order. Typing `echo x`
 * then Enter quickly sent Enter first on the macOS runners (an empty prompt,
 * then `echo x` left unexecuted), and `echoc odexr-smoke` was seen here on
 * Linux with one call per character. So the calls of one terminal go one at
 * a time: what is typed while a call is out waits, and goes in the next call,
 * joined, so a fast typist costs no more round trips than a slow one.
 */

/** The core's limit on one input (MAX_INPUT_LENGTH in src-tauri/src/terminal.rs, in UTF-16 units). */
export const TERMINAL_INPUT_LIMIT = 1_000_000;

interface Pending {
    readonly data: string;
    readonly resolve: () => void;
    readonly reject: (error: unknown) => void;
}

/** Wraps `send` so the inputs of each terminal id are sent one call at a time, in order. */
export function orderedInput(send: (id: number, data: string) => Promise<unknown>): (id: number, data: string) => Promise<void> {
    const queues = new Map<number, Pending[]>();
    const drain = async (id: number, queue: Pending[]): Promise<void> => {
        while (queue.length > 0) {
            // Joined up to the core's limit; an input over it goes alone (and is refused, as before).
            let length = 0;
            let count = 0;
            for (const item of queue) {
                if (count > 0 && length + item.data.length > TERMINAL_INPUT_LIMIT) {
                    break;
                }
                length += item.data.length;
                count += 1;
            }
            const batch = queue.slice(0, count);
            try {
                await send(id, batch.map((item) => item.data).join(''));
                for (const item of batch) {
                    item.resolve();
                }
            } catch (error) {
                for (const item of batch) {
                    item.reject(error);
                }
            }
            queue.splice(0, count);
        }
        queues.delete(id);
    };
    return (id, data) => new Promise<void>((resolve, reject) => {
        const queue = queues.get(id);
        if (queue) {
            queue.push({ data, resolve, reject });
            return;
        }
        const started: Pending[] = [{ data, resolve, reject }];
        queues.set(id, started);
        void drain(id, started);
    });
}
