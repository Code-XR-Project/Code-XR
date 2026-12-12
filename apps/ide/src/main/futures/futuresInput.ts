import { validateTask } from '@codexr/core/futures/futuresPlan';
import {
    FUTURES_MAX_BRIEF, FUTURES_MAX_LABEL, FUTURES_MAX_STRATEGIES, FUTURES_MAX_TEST_COMMAND, FUTURES_MAX_TASK, FUTURES_MIN_STRATEGIES,
    type FutureStrategyInput, type FuturesStartInput,
} from '../../shared/futures.ts';

/**
 * #1004: what the page sends to the futures channels, checked in main (the
 * renderer is not trusted). Pure, so the rules are unit-tested.
 */

function text(value: unknown, what: string, max: number, options: { readonly multiline?: boolean } = {}): string {
    if (typeof value !== 'string') {
        throw new Error(`Invalid ${what}.`);
    }
    if (value.length > max) {
        throw new Error(`The ${what} is longer than ${max} characters.`);
    }
    if (value.includes('\0')) {
        throw new Error(`Invalid ${what}.`);
    }
    const cleaned = options.multiline ? value.trim() : value.replace(/\s+/g, ' ').trim();
    return cleaned;
}

/** One strategy row: a label and a brief, both bounded; a row with neither is dropped. */
function strategyOf(value: unknown, index: number): FutureStrategyInput | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid strategy ${index + 1}.`);
    }
    const record = value as Record<string, unknown>;
    const label = text(record['label'] ?? '', 'strategy name', FUTURES_MAX_LABEL);
    const brief = text(record['brief'] ?? '', 'strategy description', FUTURES_MAX_BRIEF, { multiline: true });
    if (!label && !brief) {
        return null;
    }
    if (!label) {
        throw new Error(`Strategy ${index + 1} needs a name.`);
    }
    return { label, brief: brief || label };
}

/** The start form, or a readable error. */
export function parseFuturesStartInput(input: unknown): FuturesStartInput {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Invalid request.');
    }
    const record = input as Record<string, unknown>;
    if (typeof record['task'] !== 'string' || record['task'].length > FUTURES_MAX_TASK) {
        throw new Error(`Describe the change in at most ${FUTURES_MAX_TASK} characters.`);
    }
    const task = validateTask(record['task']);
    if ('error' in task) {
        throw new Error(task.error);
    }
    const raw = record['strategies'];
    if (!Array.isArray(raw) || raw.length > FUTURES_MAX_STRATEGIES + 4) {
        throw new Error(`Give between ${FUTURES_MIN_STRATEGIES} and ${FUTURES_MAX_STRATEGIES} strategies.`);
    }
    const strategies = raw.map(strategyOf).filter((entry): entry is FutureStrategyInput => entry !== null);
    if (strategies.length < FUTURES_MIN_STRATEGIES || strategies.length > FUTURES_MAX_STRATEGIES) {
        throw new Error(`Give between ${FUTURES_MIN_STRATEGIES} and ${FUTURES_MAX_STRATEGIES} strategies.`);
    }
    const labels = new Set(strategies.map((entry) => entry.label.toLowerCase()));
    if (labels.size !== strategies.length) {
        throw new Error('Give each strategy its own name.');
    }
    const command = record['testCommand'];
    let testCommand: string | null = null;
    if (command !== null && command !== undefined) {
        const line = text(command, 'test command', FUTURES_MAX_TEST_COMMAND);
        if (/[\r\n]/.test(command as string)) {
            throw new Error('The test command is one line.');
        }
        testCommand = line || null;
    }
    return { task: task.task, strategies, testCommand };
}

/** A future's letter, "A" to "D". */
export function parseFutureId(value: unknown): string {
    if (typeof value !== 'string' || !/^[A-D]$/.test(value)) {
        throw new Error('Unknown future.');
    }
    return value;
}
