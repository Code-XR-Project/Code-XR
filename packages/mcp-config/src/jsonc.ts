/**
 * Lenient JSON for configuration people paste: JSON with comments (`//`,
 * `/* *\/`) and trailing commas, the dialect of VS Code's `mcp.json` and
 * of most snippets in server READMEs. Pure, no dependencies.
 */

/** The text with comments and trailing commas removed, strings untouched. */
export function stripJsonc(text: string): string {
    let out = '';
    let index = 0;
    const length = text.length;
    while (index < length) {
        const char = text[index] ?? '';
        const next = text[index + 1] ?? '';
        if (char === '"') {
            const start = index;
            index++;
            while (index < length && text[index] !== '"') {
                index += text[index] === '\\' ? 2 : 1;
            }
            index++;
            out += text.slice(start, index);
        } else if (char === '/' && next === '/') {
            while (index < length && text[index] !== '\n') {
                index++;
            }
        } else if (char === '/' && next === '*') {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? length : end + 2;
            out += ' ';
        } else {
            out += char;
            index++;
        }
    }
    return withoutTrailingCommas(out);
}

function withoutTrailingCommas(text: string): string {
    let out = '';
    let index = 0;
    while (index < text.length) {
        const char = text[index] ?? '';
        if (char === '"') {
            const start = index;
            index++;
            while (index < text.length && text[index] !== '"') {
                index += text[index] === '\\' ? 2 : 1;
            }
            index++;
            out += text.slice(start, index);
            continue;
        }
        if (char === ',') {
            let ahead = index + 1;
            while (ahead < text.length && /\s/.test(text[ahead] ?? '')) {
                ahead++;
            }
            if (text[ahead] === '}' || text[ahead] === ']') {
                index++;
                continue;
            }
        }
        out += char;
        index++;
    }
    return out;
}

export type JsoncResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

/**
 * Parses pasted configuration. A fragment that is only the inside of an
 * object (`"github": { ... }`, as copied out of a larger file) is read as if
 * it had its braces.
 */
export function parseJsonc(text: string): JsoncResult {
    const clean = stripJsonc(text).trim();
    if (!clean) {
        return { ok: false, error: 'Nothing to read: paste a JSON object.' };
    }
    try {
        return { ok: true, value: JSON.parse(clean) as unknown };
    } catch (failure) {
        if (clean.startsWith('"')) {
            try {
                return { ok: true, value: JSON.parse(`{${clean.replace(/,\s*$/, '')}}`) as unknown };
            } catch {
                // Fall through to the original error, which points at the person's text.
            }
        }
        return { ok: false, error: `Not valid JSON: ${failure instanceof Error ? failure.message : String(failure)}` };
    }
}
