/**
 * #950 (M10): when a scheduled automation runs next. Pure date maths over
 * epoch milliseconds; a daily time is the computer's local time (`Date`'s
 * local fields), so a host and its tests agree whatever the time zone.
 *
 * Runs happen only while the app is open, and runs missed while it was
 * closed are not made up: the next run is the first slot at or after now.
 */

import { intervalMinutes, type AutomationTrigger } from './automations';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * The first interval slot after `anchor` (when the automation was made or
 * last fired by its schedule) that is not before `now`.
 */
export function nextIntervalRun(anchor: number, every: number, now: number): number {
    if (every <= 0) {
        return Number.POSITIVE_INFINITY;
    }
    const first = anchor + every;
    if (first >= now) {
        return first;
    }
    return anchor + Math.ceil((now - anchor) / every) * every;
}

/** The first local `HH:MM` after `anchor` that is not before `now`. */
export function nextDailyRun(time: string, anchor: number, now: number): number {
    const [hours, minutes] = time.split(':').map(Number);
    const from = Math.max(anchor + 1, now);
    const day = new Date(from);
    let candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours ?? 0, minutes ?? 0, 0, 0).getTime();
    // Walks day by day rather than adding 24 hours, so a daylight-saving change keeps the wall-clock time.
    for (let guard = 0; candidate < from && guard < 3; guard++) {
        const next = new Date(candidate + DAY + 2 * 60 * MINUTE);
        candidate = new Date(next.getFullYear(), next.getMonth(), next.getDate(), hours ?? 0, minutes ?? 0, 0, 0).getTime();
    }
    return candidate;
}

/**
 * When a trigger's schedule fires next, or null for the triggers a commit
 * fires. `anchor` is when the automation last fired by its schedule, else
 * when it was made.
 */
export function nextScheduledRun(trigger: AutomationTrigger, anchor: number, now: number): number | null {
    switch (trigger.kind) {
        case 'interval':
            return nextIntervalRun(anchor, intervalMinutes(trigger) * MINUTE, now);
        case 'daily':
            return nextDailyRun(trigger.time, anchor, now);
        default:
            return null;
    }
}

export function isScheduled(trigger: AutomationTrigger): boolean {
    return trigger.kind === 'interval' || trigger.kind === 'daily';
}

export function isCommitTriggered(trigger: AutomationTrigger): boolean {
    return trigger.kind === 'commit' || trigger.kind === 'metric';
}
