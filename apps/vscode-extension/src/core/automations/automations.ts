/**
 * #950 (M10): automations. An automation sends a prompt to a coding agent
 * when its trigger fires: on a schedule (every N minutes or hours, daily at a
 * time), on a commit (HEAD moved), or when Code-XR's own metrics cross a
 * threshold in a commit (a function's cyclomatic complexity, a file's lines,
 * a new dependency cycle).
 *
 * This module is the shape of an automation and its run log, and the checks
 * a host runs on anything that comes from a page or a file. Pure on purpose:
 * no `vscode`, no Node, so the Code-XR IDE (main process and renderer) and
 * the VS Code extension share it.
 */

export type MetricKind = 'complexity' | 'file-lines' | 'dependency-cycle';
export const METRIC_KINDS: readonly MetricKind[] = ['complexity', 'file-lines', 'dependency-cycle'];

export type IntervalUnit = 'minutes' | 'hours';

export type AutomationTrigger =
    /** Every `every` minutes or hours, counted from when the automation was made (or last fired). */
    | { readonly kind: 'interval'; readonly every: number; readonly unit: IntervalUnit }
    /** Every day at `time` (`HH:MM`, 24-hour, the computer's local time). */
    | { readonly kind: 'daily'; readonly time: string }
    /** Each new commit in the open folder's repository. */
    | { readonly kind: 'commit' }
    /** A new commit that pushed a metric over `threshold` (ignored for `dependency-cycle`). */
    | { readonly kind: 'metric'; readonly metric: MetricKind; readonly threshold: number };

export type TriggerKind = AutomationTrigger['kind'];
export const TRIGGER_KINDS: readonly TriggerKind[] = ['interval', 'daily', 'commit', 'metric'];

/** Where the prompt goes: a new chat each run, or appended to one chat of the agent. */
export type AutomationTarget = { readonly kind: 'new-chat' } | { readonly kind: 'chat'; readonly sessionId: string };

export interface Automation {
    readonly id: string;
    readonly name: string;
    readonly trigger: AutomationTrigger;
    /** The agent the prompt goes to (the host's agent reference, e.g. `preset:claude-code`). */
    readonly agentRef: string;
    readonly target: AutomationTarget;
    /** The prompt, with `{files}`, `{functions}`, `{metric}` and `{commit}` placeholders. */
    readonly prompt: string;
    readonly paused: boolean;
    /** ISO time it was made: schedules count from it until it first fires. */
    readonly createdAt: string;
}

/** What a run of an automation came to. */
export type RunOutcome = 'running' | 'done' | 'failed' | 'cancelled' | 'skipped';

export interface AutomationRun {
    readonly id: string;
    readonly automationId: string;
    /** ISO time it started (for a repeated skip: the last time it was skipped). */
    readonly startedAt: string;
    readonly endedAt?: string;
    /** Why it ran, in English: "Every 30 minutes", "Commit 1a2b3c4", "Run now". */
    readonly reason: string;
    readonly outcome: RunOutcome;
    /** What went wrong, or why it was skipped. */
    readonly detail?: string;
    /** The chat the prompt went to, when one was reached. */
    readonly chatId?: string;
    /** How many times in a row the same skip happened (a skip repeats instead of filling the log). */
    readonly repeats?: number;
}

/** Runs kept per automation, newest first. */
export const MAX_RUNS = 20;
export const MAX_AUTOMATIONS = 50;
export const MAX_NAME_LENGTH = 80;
export const MAX_PROMPT_LENGTH = 20_000;
/** The shortest interval: a schedule may not hammer an agent. */
export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60;
export const MAX_THRESHOLD = 1_000_000;

export class AutomationValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AutomationValidationError';
    }
}

function fail(message: string): never {
    throw new AutomationValidationError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, what: string, max: number): string {
    if (typeof value !== 'string' || !value.trim()) {
        fail(`The automation needs ${what}.`);
    }
    if (value.length > max) {
        fail(`The ${what} is longer than ${max} characters.`);
    }
    return value;
}

function wholeNumber(value: unknown, what: string, min: number, max: number): number {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) {
        fail(`The ${what} must be a whole number from ${min} to ${max}.`);
    }
    return number;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isDailyTime(value: unknown): value is string {
    return typeof value === 'string' && TIME.test(value);
}

/** Minutes of an interval trigger. */
export function intervalMinutes(trigger: { readonly every: number; readonly unit: IntervalUnit }): number {
    return trigger.unit === 'hours' ? trigger.every * 60 : trigger.every;
}

/** Checks a trigger that came from a page or a file; throws `AutomationValidationError`. */
export function parseTrigger(value: unknown): AutomationTrigger {
    if (!isRecord(value)) {
        fail('The automation needs a trigger.');
    }
    switch (value.kind) {
        case 'interval':
            return parseInterval(value);
        case 'daily':
            if (!isDailyTime(value.time)) {
                fail('A daily time is written HH:MM (24-hour).');
            }
            return { kind: 'daily', time: value.time };
        case 'commit':
            return { kind: 'commit' };
        case 'metric': {
            const metric = METRIC_KINDS.find((kind) => kind === value.metric) ?? fail('Unknown metric.');
            const threshold = metric === 'dependency-cycle' ? 0 : wholeNumber(value.threshold, 'threshold', 1, MAX_THRESHOLD);
            return { kind: 'metric', metric, threshold };
        }
        default:
            return fail('Unknown trigger.');
    }
}

function parseInterval(value: Record<string, unknown>): AutomationTrigger {
    const unit: IntervalUnit = value.unit === 'hours' ? 'hours' : value.unit === 'minutes' ? 'minutes' : fail('An interval is in minutes or hours.');
    const every = wholeNumber(value.every, 'interval', 1, unit === 'hours' ? MAX_INTERVAL_MINUTES / 60 : MAX_INTERVAL_MINUTES);
    if (intervalMinutes({ every, unit }) < MIN_INTERVAL_MINUTES) {
        fail(`An interval must be at least ${MIN_INTERVAL_MINUTES} minutes.`);
    }
    return { kind: 'interval', every, unit };
}

export function parseTarget(value: unknown): AutomationTarget {
    if (isRecord(value) && value.kind === 'chat') {
        return { kind: 'chat', sessionId: text(value.sessionId, 'a chat', 200) };
    }
    return { kind: 'new-chat' };
}

/**
 * Checks an automation a page sent or a file held. `id` and `createdAt`
 * come from the host (`base`) for a new one; an edit keeps the stored ones.
 */
export function parseAutomation(value: unknown, base: { readonly id: string; readonly createdAt: string }): Automation {
    if (!isRecord(value)) {
        fail('Not an automation.');
    }
    return {
        id: base.id,
        name: text(value.name, 'a name', MAX_NAME_LENGTH).trim(),
        trigger: parseTrigger(value.trigger),
        agentRef: text(value.agentRef, 'an agent', 200),
        target: parseTarget(value.target),
        prompt: text(value.prompt, 'a prompt', MAX_PROMPT_LENGTH),
        paused: value.paused === true,
        createdAt: base.createdAt,
    };
}

/** A stored automation (the host's own file): null when it does not check out, so one bad entry drops alone. */
export function readStoredAutomation(value: unknown): Automation | null {
    if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))) {
        return null;
    }
    try {
        return parseAutomation(value, { id: value.id, createdAt: value.createdAt });
    } catch {
        return null;
    }
}

const OUTCOMES: readonly RunOutcome[] = ['running', 'done', 'failed', 'cancelled', 'skipped'];

/**
 * A stored run. A run still `running` in the file belonged to a session of
 * the app that ended: it is read back as failed ("the app closed").
 */
export function readStoredRun(value: unknown): AutomationRun | null {
    if (!isRecord(value) || !hasRunKeys(value)) {
        return null;
    }
    const outcome = OUTCOMES.find((candidate) => candidate === value.outcome);
    if (!outcome) {
        return null;
    }
    const interrupted = outcome === 'running';
    return {
        id: value.id,
        automationId: value.automationId,
        startedAt: value.startedAt,
        reason: value.reason.slice(0, 200),
        outcome: interrupted ? 'failed' : outcome,
        ...(typeof value.endedAt === 'string' ? { endedAt: value.endedAt } : {}),
        ...runDetail(value, interrupted),
        ...(typeof value.chatId === 'string' ? { chatId: value.chatId } : {}),
        ...(typeof value.repeats === 'number' && value.repeats > 1 ? { repeats: Math.floor(value.repeats) } : {}),
    };
}

function hasRunKeys(value: Record<string, unknown>): value is Record<string, unknown> & { id: string; automationId: string; startedAt: string; reason: string } {
    return typeof value.id === 'string' && typeof value.automationId === 'string' && typeof value.startedAt === 'string' && typeof value.reason === 'string';
}

function runDetail(value: Record<string, unknown>, interrupted: boolean): { detail?: string } {
    if (interrupted) {
        return { detail: 'The app closed before the run ended.' };
    }
    return typeof value.detail === 'string' ? { detail: value.detail.slice(0, 500) } : {};
}

/**
 * Adds a run to a log, newest first, keeping `MAX_RUNS`. A skip that repeats
 * the newest entry (same detail) updates it instead of filling the log: a
 * schedule in an untrusted folder would otherwise push every real run out.
 */
export function appendRun(log: readonly AutomationRun[], run: AutomationRun): AutomationRun[] {
    const newest = log[0];
    if (run.outcome === 'skipped' && newest && newest.outcome === 'skipped' && newest.detail === run.detail) {
        return [{ ...newest, startedAt: run.startedAt, reason: run.reason, repeats: (newest.repeats ?? 1) + 1 }, ...log.slice(1)];
    }
    return [run, ...log].slice(0, MAX_RUNS);
}

/** Replaces a run in a log by id (a running run that ended). */
export function updateRun(log: readonly AutomationRun[], run: AutomationRun): AutomationRun[] {
    return log.map((entry) => (entry.id === run.id ? run : entry));
}

/** The trigger in plain English, for run reasons and the extension's notifications. */
export function describeTrigger(trigger: AutomationTrigger): string {
    switch (trigger.kind) {
        case 'interval':
            return `Every ${trigger.every} ${trigger.unit === 'hours' ? (trigger.every === 1 ? 'hour' : 'hours') : (trigger.every === 1 ? 'minute' : 'minutes')}`;
        case 'daily':
            return `Daily at ${trigger.time}`;
        case 'commit':
            return 'On commit';
        case 'metric':
            return describeMetric(trigger.metric, trigger.threshold);
    }
}

/** "Function complexity above 10", "File lines above 400", "New dependency cycle". */
export function describeMetric(metric: MetricKind, threshold: number): string {
    switch (metric) {
        case 'complexity':
            return `Function cyclomatic complexity above ${threshold}`;
        case 'file-lines':
            return `File lines above ${threshold}`;
        case 'dependency-cycle':
            return 'New dependency cycle';
    }
}
