import { randomBytes } from 'crypto';
import {
    FUTURES_MAX, FUTURES_MAX_TASK_LENGTH, FUTURES_MIN, FUTURES_SESSION_VERSION,
    type FutureRecord, type FutureStrategy, type FuturesHost, type FuturesSession,
} from './futuresModels';

/**
 * Planning a futures session (#997): the strategies, one prompt per future
 * and the initial records. Pure (only `crypto` for ids), so both hosts and
 * the tests build the same plan.
 */

/**
 * Three ways of doing the same change that tend to land differently in the
 * architecture, so the cities and the numbers actually differ: the smallest
 * diff, the cleanest structure, the most defensive version.
 */
export const DEFAULT_FUTURE_STRATEGIES: readonly FutureStrategy[] = Object.freeze([
    {
        id: 'minimal',
        label: 'Minimal change',
        brief: 'Make the smallest change that fully solves the task. Touch as few files and functions as possible, reuse what exists, add no new abstractions.',
    },
    {
        id: 'clean',
        label: 'Clean structure',
        brief: 'Solve the task with the cleanest design: extract or reorganise code where it helps readability and keeps functions small and focused, even if the change touches more files.',
    },
    {
        id: 'defensive',
        label: 'Defensive and tested',
        brief: 'Solve the task robustly: validate inputs, handle edge cases and errors explicitly, and add or update automated tests that cover the new behaviour.',
    },
]);

const LETTERS = ['A', 'B', 'C', 'D'];
const MAX_LABEL_LENGTH = 48;
const MAX_BRIEF_LENGTH = 1200;

/** "A", "B"... for the n-th future. */
export function futureLetter(index: number): string {
    const letter = LETTERS[index];
    if (!letter) {
        throw new Error(`At most ${FUTURES_MAX} futures.`);
    }
    return letter;
}

/** A new session id: sortable by time, one safe path segment. */
export function newFuturesId(now: number = Date.now()): string {
    return `f${now.toString(36)}${randomBytes(3).toString('hex')}`;
}

export function isFuturesId(value: unknown): value is string {
    return typeof value === 'string' && /^f[0-9a-z]{6,12}[0-9a-f]{6}$/.test(value);
}

function slug(value: string): string {
    return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'future';
}

/** The task cleaned, or an error message when it cannot start a session. */
export function validateTask(task: unknown): { readonly task: string } | { readonly error: string } {
    const text = typeof task === 'string' ? task.replace(/\0/g, '').trim() : '';
    if (!text) {
        return { error: 'Describe the change the futures should implement.' };
    }
    if (text.length > FUTURES_MAX_TASK_LENGTH) {
        return { error: `The task is longer than ${FUTURES_MAX_TASK_LENGTH} characters.` };
    }
    return { task: text };
}

/**
 * The strategies of a session: what the host passed (a label and a brief
 * each, the id derived and made unique), or the defaults. Throws a
 * readable error when there are fewer than two or more than four.
 */
export function normalizeStrategies(input?: readonly Partial<FutureStrategy>[] | null): FutureStrategy[] {
    const source = input && input.length > 0 ? input : DEFAULT_FUTURE_STRATEGIES;
    const used = new Set<string>();
    const strategies: FutureStrategy[] = [];
    for (const entry of source) {
        const strategy = cleanStrategy(entry, strategies.length, used);
        if (strategy) {
            used.add(strategy.id);
            strategies.push(strategy);
        }
    }
    if (strategies.length < FUTURES_MIN || strategies.length > FUTURES_MAX) {
        throw new Error(`Alternative futures need between ${FUTURES_MIN} and ${FUTURES_MAX} strategies (got ${strategies.length}).`);
    }
    return strategies;
}

/** A string field trimmed and cut, NULs removed; one line when `singleLine`. */
function cleanText(value: unknown, max: number, singleLine: boolean): string {
    const text = typeof value === 'string' ? value.replace(/\0/g, '') : '';
    return (singleLine ? text.replace(/\s+/g, ' ') : text).trim().slice(0, max);
}

function uniqueId(base: string, used: ReadonlySet<string>): string {
    let id = base;
    for (let suffix = 2; used.has(id); suffix += 1) {
        id = `${base}-${suffix}`;
    }
    return id;
}

/** One strategy cleaned, its id unique among `used`; null when it has neither a label nor a brief. */
function cleanStrategy(entry: Partial<FutureStrategy> | null | undefined, index: number, used: ReadonlySet<string>): FutureStrategy | null {
    const label = cleanText(entry?.label, MAX_LABEL_LENGTH, true);
    const brief = cleanText(entry?.brief, MAX_BRIEF_LENGTH, false);
    if (!label && !brief) {
        return null;
    }
    const id = uniqueId(slug(cleanText(entry?.id, 64, true) || label || brief), used);
    return { id, label: label || `Future ${index + 1}`, brief: brief || label };
}

/**
 * What the agent of one future is asked. The task first, then this future's
 * approach, then the ground rules every future shares: work only in this
 * folder, do not commit (Code-XR commits and measures the result), say what
 * was done at the end. The other approaches are named so the agent keeps to
 * its own lane instead of converging on the same answer.
 */
export function futurePrompt(task: string, strategy: FutureStrategy, all: readonly FutureStrategy[], letter: string, testCommand: string | null = null): string {
    const others = all.filter((other) => other.id !== strategy.id).map((other) => `"${other.label}"`);
    return [
        task.trim(),
        '',
        `--- Alternative future ${letter}: ${strategy.label} ---`,
        strategy.brief,
        '',
        `Code-XR is implementing this same task in several alternative ways at once, each in its own git worktree, to compare them by their measured impact on the code.${others.length > 0 ? ` The other alternatives follow these approaches: ${others.join(', ')}. Keep to yours, so the alternatives really differ.` : ''}`,
        'Rules:',
        '- Work only inside the current folder (this worktree). Do not touch other folders or the original checkout.',
        '- Do not commit, push, create branches or change git configuration: Code-XR commits and measures your work when you finish.',
        '- Do not start long-running servers or watchers.',
        ...(testCommand ? [`- You may run the project's tests with exactly \`${testCommand}\`; Code-XR runs them again when you finish.`] : []),
        '- Finish with a short summary (3 to 6 lines) of what you changed and why this approach.',
    ].join('\n');
}

/** The label of a future's worktree and chat ("Future A - Minimal change"). */
export function futureTitle(future: Pick<FutureRecord, 'id' | 'strategy'>): string {
    return `Future ${future.id} - ${future.strategy.label}`;
}

/** The worktree session id of one future: the session id plus its letter, one safe path segment. */
export function futureWorktreeId(sessionId: string, futureId: string): string {
    return `${sessionId}-${futureId.toLowerCase()}`;
}

export interface NewSessionInput {
    readonly task: string;
    readonly strategies?: readonly Partial<FutureStrategy>[] | null;
    readonly host: FuturesHost;
    readonly repoRoot: string;
    readonly projectRoot: string;
    readonly baseCommit: string;
    readonly baseBranch: string | null;
    readonly baseDirty: boolean;
    readonly testCommand?: string | null;
    readonly now?: number;
    readonly id?: string;
}

/** A new session with one pending future per strategy. Throws on an invalid task or strategy list. */
export function createFuturesSession(input: NewSessionInput): FuturesSession {
    const valid = validateTask(input.task);
    if ('error' in valid) {
        throw new Error(valid.error);
    }
    const strategies = normalizeStrategies(input.strategies);
    const now = input.now ?? Date.now();
    const testCommand = typeof input.testCommand === 'string' && input.testCommand.trim() ? input.testCommand.trim().slice(0, 500) : null;
    return {
        version: FUTURES_SESSION_VERSION,
        id: input.id ?? newFuturesId(now),
        task: valid.task,
        host: input.host,
        status: 'running',
        repoRoot: input.repoRoot,
        projectRoot: input.projectRoot,
        baseCommit: input.baseCommit,
        baseBranch: input.baseBranch,
        testCommand,
        futures: strategies.map((strategy, index): FutureRecord => ({
            id: futureLetter(index),
            strategy,
            status: 'pending',
            branch: null,
            worktreePath: null,
            cwd: null,
            agentSessionId: null,
            chatId: null,
            summary: null,
            commit: null,
            report: null,
            tests: null,
            activity: null,
            costUsd: null,
            error: null,
            startedAt: null,
            finishedAt: null,
        })),
        adoptedFutureId: null,
        baseDirty: input.baseDirty,
        createdAt: now,
        updatedAt: now,
    };
}

/** The prompt of every future of a session, by future id. */
export function sessionPrompts(session: Pick<FuturesSession, 'task' | 'futures'> & { readonly testCommand?: string | null }): Map<string, string> {
    const strategies = session.futures.map((future) => future.strategy);
    return new Map(session.futures.map((future) => [future.id, futurePrompt(session.task, future.strategy, strategies, future.id, session.testCommand ?? null)]));
}

/** A copy of the session with one future changed (and `updatedAt` moved). */
export function withFuture(session: FuturesSession, futureId: string, change: Partial<FutureRecord>, now: number = Date.now()): FuturesSession {
    return {
        ...session,
        updatedAt: now,
        futures: session.futures.map((future) => (future.id === futureId ? { ...future, ...change, id: future.id, strategy: future.strategy } : future)),
    };
}
