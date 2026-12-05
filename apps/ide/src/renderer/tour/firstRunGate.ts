/**
 * #532: the first run in order. The getting-started guide (agentFirst,
 * AF13), the guided tour (CI12) and the launch animation (#403) could all
 * appear together; the tour now waits until the guide is done, skipped or
 * its tab closed, and does not start at all when the guide was dismissed
 * with "Don't show again". (The launch animation is waited for by main.ts
 * through `startupAnimation.afterAnimation`, and holds an open tour.)
 * No DOM: unit-tested (test/firstRunGate.test.ts).
 */

/**
 * The first-run guide as the tour sees it: `pending` until the workbench has
 * checked whether it opens on its own, then `absent` (it does not, this
 * time), `open`, `closed` (done, skipped or its tab closed) or `dismissed`.
 */
export type FirstRunGuidePhase = 'pending' | 'absent' | 'open' | 'closed' | 'dismissed';

export type TourGate = 'wait' | 'go' | 'never';

/** What the guide's phase means for a tour that wants to start on its own. */
export function tourGateOf(phase: FirstRunGuidePhase): TourGate {
    switch (phase) {
        case 'absent':
        case 'closed':
            return 'go';
        case 'dismissed':
            return 'never';
        default:
            return 'wait';
    }
}

/** The next phase: once the guide has closed or been dismissed, the first run is decided and stays so. */
export function nextGuidePhase(current: FirstRunGuidePhase, reported: Exclude<FirstRunGuidePhase, 'pending'>): FirstRunGuidePhase {
    if (current === 'dismissed' || current === 'closed') {
        return current;
    }
    if (current === 'absent' && reported === 'open') {
        // A guide opened later from the palette is not the first run's.
        return current;
    }
    return reported;
}

export interface FirstRunGate {
    readonly phase: FirstRunGuidePhase;
    /** The agent workbench reports the guide's state. */
    guide(phase: Exclude<FirstRunGuidePhase, 'pending'>): void;
    /** Runs `start` once the guide lets the tour start (now, if it already does); never after a dismissal. */
    whenTourMayStart(start: () => void): void;
}

export interface FirstRunGateOptions {
    /** The guide was dismissed with "Don't show again" (main.ts marks the tour as skipped). */
    onDismissed?(): void;
}

export function createFirstRunGate(options: FirstRunGateOptions = {}): FirstRunGate {
    let phase: FirstRunGuidePhase = 'pending';
    let waiting: (() => void)[] = [];
    const settle = (): void => {
        const gate = tourGateOf(phase);
        if (gate === 'wait') {
            return;
        }
        const run = waiting;
        waiting = [];
        if (gate === 'go') {
            for (const start of run) {
                start();
            }
        }
    };
    return {
        get phase() {
            return phase;
        },
        guide(reported) {
            const before = phase;
            phase = nextGuidePhase(phase, reported);
            if (phase === 'dismissed' && before !== 'dismissed') {
                options.onDismissed?.();
            }
            settle();
        },
        whenTourMayStart(start) {
            const gate = tourGateOf(phase);
            if (gate === 'go') {
                start();
            } else if (gate === 'wait') {
                waiting.push(start);
            }
        },
    };
}
