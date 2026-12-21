/**
 * #499: work the window will need soon but not for its first paint (Monaco's
 * chunks, xterm.js) is loaded when the page has nothing else to do. WebKit
 * (WKWebView, WebKitGTK) has no `requestIdleCallback`: there, a quiet period
 * stands in for it, a timer that fires late when the page is busy.
 */
export interface IdleHost {
    setTimeout(callback: () => void, ms: number): unknown;
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => unknown;
}

/** The longest an idle callback may be put off, once the delay has passed. */
export const IDLE_TIMEOUT_MS = 2000;

/** Resolves after `delayMs`, then at the engine's next idle period (or at once where there is none). */
export function afterIdle(delayMs: number, host: IdleHost = globalThis as unknown as IdleHost): Promise<void> {
    return new Promise((resolve) => {
        host.setTimeout(() => {
            if (typeof host.requestIdleCallback === 'function') {
                host.requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
            } else {
                resolve();
            }
        }, delayMs);
    });
}
