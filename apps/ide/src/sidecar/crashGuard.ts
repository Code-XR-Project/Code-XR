/**
 * O1 (#503): the sidecar outlives an error nobody caught.
 *
 * Node's default for an unhandled rejection or an uncaught exception is to
 * end the process, and the Rust core closes the app when its sidecar ends
 * (src-tauri/src/sidecar.rs): one background task that failed (a menu
 * click, a notification handler) took every unsaved editor with it. Here
 * both are reported (the IDE's log, so the terminal and the Output panel)
 * and the process keeps running.
 *
 * Pure apart from the target it is given, so a test can run it in a child
 * process of its own.
 */

export type CrashReport = (message: string, error: unknown) => void;

/** What the guard listens on: `process`, or a stand-in in a test. */
export interface CrashGuardTarget {
    on(event: 'unhandledRejection' | 'uncaughtException', listener: (reason: unknown) => void): unknown;
}

/** After this many reports the guard stops writing: a failing loop must not flood the log. */
export const CRASH_REPORT_LIMIT = 50;

export function installCrashGuard(target: CrashGuardTarget, report: CrashReport): void {
    let reporting = false;
    let reported = 0;
    const handle = (message: string) => (reason: unknown): void => {
        // A report that itself fails (stderr gone: EPIPE) would come straight back here.
        if (reporting || reported >= CRASH_REPORT_LIMIT) {
            return;
        }
        reporting = true;
        reported += 1;
        try {
            report(reported === CRASH_REPORT_LIMIT ? `${message} (further errors are not reported)` : message, reason);
        } catch {
            // Nowhere left to report to; staying alive is what matters.
        } finally {
            reporting = false;
        }
    };
    target.on('unhandledRejection', handle('A background task failed and nothing handled it; the IDE keeps running.'));
    target.on('uncaughtException', handle('An unexpected error was not caught; the IDE keeps running.'));
}
