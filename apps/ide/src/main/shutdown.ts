/**
 * O3 (#505): the services' shutdown is waited for, within a cap.
 *
 * Language servers, the extension hosts, the coding agents (whose chats are
 * written on the way out), MCP servers and debug adapters all stop
 * asynchronously. The sidecar used to ask the core to end the app 250 ms
 * after `will-quit`, whatever they were doing; now it waits until every one
 * has settled or the cap has passed, whichever is first.
 */

/** How long the app waits for its services before it exits anyway. */
export const SHUTDOWN_GRACE_MS = 2500;

export interface SettleOutcome {
    /** One result per task, in order; a task still running at the cap is `pending`. */
    readonly results: ReadonlyArray<PromiseSettledResult<unknown> | { readonly status: 'pending' }>;
    readonly timedOut: boolean;
}

/**
 * Waits for every task to settle (a rejection or a synchronous throw never
 * cuts the wait short), but no longer than `capMs`. Never rejects.
 */
export function settleWithin(tasks: ReadonlyArray<() => unknown>, capMs: number): Promise<SettleOutcome> {
    const results: Array<PromiseSettledResult<unknown> | { readonly status: 'pending' }> = tasks.map(() => ({ status: 'pending' }));
    const running = tasks.map((task, index) =>
        Promise.resolve()
            .then(task)
            .then(
                (value: unknown) => { results[index] = { status: 'fulfilled', value }; },
                (reason: unknown) => { results[index] = { status: 'rejected', reason }; },
            ));
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ results: [...results], timedOut: true }), capMs);
        void Promise.all(running).then(() => {
            clearTimeout(timer);
            resolve({ results: [...results], timedOut: false });
        });
    });
}
