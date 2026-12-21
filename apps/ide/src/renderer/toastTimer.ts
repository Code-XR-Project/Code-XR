/**
 * #509: the timeout of an info toast, paused while the person reads it. It
 * holds while the pointer is over the toast OR the keyboard focus is in it,
 * and runs again, for the time it had left, once neither is true. No DOM:
 * notifications.ts wires mouseenter/mouseleave and focusin/focusout to it.
 */

export interface TimerScheduler {
    now(): number;
    set(run: () => void, ms: number): unknown;
    clear(id: unknown): void;
}

export type ToastHold = 'hover' | 'focus';

export interface ToastTimer {
    hold(reason: ToastHold): void;
    release(reason: ToastHold): void;
    /** Stops it for good (the toast closed). */
    cancel(): void;
    readonly paused: boolean;
}

const realScheduler: TimerScheduler = {
    now: () => Date.now(),
    set: (run, ms) => setTimeout(run, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export function createToastTimer(ms: number, onExpire: () => void, scheduler: TimerScheduler = realScheduler): ToastTimer {
    let remaining = ms;
    let startedAt = scheduler.now();
    let id: unknown = scheduler.set(fire, remaining);
    let done = false;
    const holds = new Set<ToastHold>();

    function fire(): void {
        id = undefined;
        if (!done) {
            done = true;
            onExpire();
        }
    }

    return {
        hold(reason): void {
            if (done) {
                return;
            }
            if (holds.size === 0 && id !== undefined) {
                scheduler.clear(id);
                id = undefined;
                remaining = Math.max(0, remaining - (scheduler.now() - startedAt));
            }
            holds.add(reason);
        },
        release(reason): void {
            if (done || !holds.delete(reason) || holds.size > 0) {
                return;
            }
            // A toast read to its last second still gets a moment before it goes.
            remaining = Math.max(remaining, 1500);
            startedAt = scheduler.now();
            id = scheduler.set(fire, remaining);
        },
        cancel(): void {
            done = true;
            if (id !== undefined) {
                scheduler.clear(id);
                id = undefined;
            }
        },
        get paused(): boolean {
            return holds.size > 0;
        },
    };
}
