/**
 * #517: how the benchmark waits for a step. It used to poll on a 16 ms timer,
 * and WebKit on macOS throttles nested timers: the CI timelines show gaps of
 * 1,041-1,150 ms between polls while the page kept drawing frames, so the
 * editor step was recorded up to ~785 ms after Monaco had drawn its first line.
 * Now the condition is checked on every DOM mutation and every animation frame
 * (neither is throttled in a visible page), with a single timer for the
 * timeout. A page that draws nothing and changes nothing has nothing to report.
 */
export interface WaitHost {
    /** Calls `onChange` on any change under the document; returns the disconnect. */
    observe(onChange: () => void): () => void;
    requestAnimationFrame(run: () => void): number;
    cancelAnimationFrame(handle: number): void;
    setTimeout(run: () => void, ms: number): number;
    clearTimeout(handle: number): void;
}

export function waitFor(ready: () => boolean, timeoutMs: number, host: WaitHost): Promise<boolean> {
    if (ready()) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        let done = false;
        let frame = 0;
        let timer = 0;
        let disconnect = (): void => undefined;
        const finish = (result: boolean): void => {
            if (done) {
                return;
            }
            done = true;
            disconnect();
            host.cancelAnimationFrame(frame);
            host.clearTimeout(timer);
            resolve(result);
        };
        const check = (): void => {
            if (!done && ready()) {
                finish(true);
            }
        };
        const onFrame = (): void => {
            check();
            if (!done) {
                frame = host.requestAnimationFrame(onFrame);
            }
        };
        disconnect = host.observe(check);
        frame = host.requestAnimationFrame(onFrame);
        timer = host.setTimeout(() => finish(ready()), timeoutMs);
    });
}
