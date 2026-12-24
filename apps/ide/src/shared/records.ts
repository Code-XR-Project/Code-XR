/** Whether a value from outside (JSON, a page, another program) is an object with keys, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value when it is such an object, else an empty one. */
export function asRecord(value: unknown): Record<string, unknown> {
    return isRecord(value) ? value : {};
}
