/** Messages of Code-XR nest a handful of levels. `JSON.parse` accepts tens of thousands, and writing those back overflows the stack. */
const MAX_DEPTH = 64;

/**
 * A JSON message from a page, or null when it is not one: an object whose
 * `type` is text and that can be written back. A visitor's browser may send
 * anything, and an error here would end the scene for everybody (#1338).
 */
export function readWireMessage<T extends { type: string }>(text: string): T | null {
    try {
        const parsed: unknown = JSON.parse(text);
        return !!parsed && typeof (parsed as T).type === 'string' && nestsWithin(parsed, MAX_DEPTH) ? parsed as T : null;
    } catch {
        return null;
    }
}

function nestsWithin(value: unknown, levels: number): boolean {
    return typeof value !== 'object' || value === null
        || (levels > 0 && Object.values(value).every((inner) => nestsWithin(inner, levels - 1)));
}
