/**
 * The terminal cursor's blink, driven by a timer instead of xterm.js's CSS
 * animation (`1s step-end infinite`). The animation looks like two changes a
 * second, but both Chromium and WebKit tick an infinite CSS animation every
 * frame while it runs, so a focused, idle terminal kept the renderer painting:
 * it was the whole idle CPU of the IDE (Electron 4.6 % -> 0.6 %, Tauri on
 * WebKitGTK 11.8 % -> 5.9 %, measured with scripts/bench.mjs).
 *
 * The look is the animation's: visible for the first half second, hidden for
 * the second, restarting visible whenever the cursor's row is drawn again (a
 * new cursor element restarts a CSS animation), and still while the terminal
 * is unfocused (xterm.js only marks the focused cursor as blinking) or the
 * page is hidden (where CSS animations stop too). The hidden half is the
 * `data-cursor-phase="off"` rules of styles.css, the keyframes' 50 % step.
 */
export const CURSOR_BLINK_HALF_PERIOD_MS = 500;

export interface CursorBlinkTimers {
    setInterval(callback: () => void, ms: number): unknown;
    clearInterval(handle: unknown): void;
}

export interface CursorBlinker {
    /** The cursor was drawn again, or the terminal got focus: visible, and blinking from now. */
    restart(): void;
    /** Unfocused or hidden: visible and still. */
    stop(): void;
    readonly running: boolean;
}

export function createCursorBlinker(setVisible: (visible: boolean) => void, timers: CursorBlinkTimers): CursorBlinker {
    let handle: unknown = null;
    let visible = true;
    const show = (next: boolean): void => {
        if (next !== visible) {
            visible = next;
            setVisible(next);
        }
    };
    const clear = (): void => {
        if (handle !== null) {
            timers.clearInterval(handle);
            handle = null;
        }
    };
    return {
        restart(): void {
            clear();
            show(true);
            handle = timers.setInterval(() => show(!visible), CURSOR_BLINK_HALF_PERIOD_MS);
        },
        stop(): void {
            clear();
            show(true);
        },
        get running() {
            return handle !== null;
        },
    };
}
