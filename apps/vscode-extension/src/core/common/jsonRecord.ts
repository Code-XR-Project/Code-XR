/** Reading JSON somebody else wrote: an object with fields, or null for anything else (an array, a text, broken JSON). Pure. */

export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

export function isRecord(value: unknown): value is JsonRecord {
    return asRecord(value) !== null;
}

export function parseRecord(text: string): JsonRecord | null {
    try {
        return asRecord(JSON.parse(text));
    } catch {
        return null;
    }
}
