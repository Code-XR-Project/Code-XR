/**
 * Argument helpers and result clipping shared by every Code-XR agent query
 * (#632). Ported from the IDE's agents/tools/toolTypes.ts (branch `ide`),
 * which keeps its own host types; only the pure helpers live here.
 */

/** The longest query answer handed back to a model. */
export const MAX_QUERY_RESULT_CHARS = 40_000;

export function clip(text: string, max = MAX_QUERY_RESULT_CHARS): string {
    return text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more characters cut)`;
}

export function stringArg(args: Record<string, unknown>, key: string, required: boolean): string | undefined {
    const value = args[key];
    if (value === undefined || value === null || value === '') {
        if (required) {
            throw new Error(`Missing argument "${key}".`);
        }
        return undefined;
    }
    if (typeof value !== 'string') {
        throw new Error(`Argument "${key}" must be a string.`);
    }
    return value;
}

export function numberArg(args: Record<string, unknown>, key: string): number | undefined {
    const value = args[key];
    if (value === undefined || value === null) {
        return undefined;
    }
    const number = typeof value === 'string' ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
        throw new Error(`Argument "${key}" must be a number.`);
    }
    return Math.trunc(number);
}

/** `numberArg` clamped to [1, max], `fallback` when absent. */
export function limitArg(args: Record<string, unknown>, fallback: number, max: number): number {
    return Math.min(max, Math.max(1, numberArg(args, 'limit') ?? fallback));
}

export const round = (value: number, digits = 2): number => {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
};

export const percent = (value: number): string => `${Math.round(value * 100)}%`;
