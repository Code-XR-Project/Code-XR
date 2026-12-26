type Row = Record<string, unknown>;

/** 3,332,035.5 and 3.332.035,5: a spreadsheet exports the cell as it shows it. */
const COMMA_GROUPS = /^[-+]?(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})+,\d{3}|\d+)(?:\.\d+)?$/;
const DOT_GROUPS = /^[-+]?(?:[1-9]\d{0,2}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
const FORMATTED = /,|\..*\./;
/** 3 332 035,5 and 3'332'035.5, with any of the spaces that a spreadsheet writes. */
const SPACE_GROUPS = /^-?[1-9]\d{0,2}(?:[ \u00a0\u2009\u202f'\u2019]\d{3})+(?:[.,]\d+)?$/;
const SPACES = /[ \u00a0\u2009\u202f'\u2019]/g;
const UNDER_A_THOUSAND = /^-?\d{1,3}(?:[.,]\d+)?$/;

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A telephone or a postcode is written in the same way, but all of a column have the same digits. */
function hasSpaceGroups(numbers: readonly string[]): boolean {
    const digits = new Set(numbers.map((text) => text.replace(/[.,]\d+$/, '').replaceAll(/\D/g, '').length));
    return digits.size > 1 && numbers.some((text) => SPACE_GROUPS.test(text))
        && numbers.every((text) => SPACE_GROUPS.test(text) || UNDER_A_THOUSAND.test(text));
}

/** How the numbers of a column are written, seen in all its texts: "9.250" alone says nothing. */
function readerOf(texts: readonly string[]): ((text: string) => number) | undefined {
    const numbers = texts.filter((text) => /\d/.test(text));
    if (hasSpaceGroups(numbers)) {
        const joined = numbers.map((text) => text.replaceAll(SPACES, ''));
        const read = readerOf(joined) ?? Number;
        return joined.some((text) => Number.isNaN(read(text))) ? undefined : (text) => read(text.replaceAll(SPACES, ''));
    }
    if (!numbers.some((text) => FORMATTED.test(text))) {
        return undefined;
    }
    if (numbers.every((text) => COMMA_GROUPS.test(text))) {
        return (text) => Number(text.replaceAll(',', ''));
    }
    if (numbers.every((text) => DOT_GROUPS.test(text))) {
        return (text) => Number(text.replaceAll('.', '').replace(',', '.'));
    }
    return undefined;
}

/**
 * The same data with the numbers that were written with thousands separators or
 * a decimal comma as numbers. Without them, a column with "3,332,035" and "78"
 * had one number, the 78, and the chart drew the towns and not the cities.
 */
export function withPlainNumbers(data: unknown): unknown {
    if (!Array.isArray(data)) {
        return isRow(data) ? (withPlainNumbers([data]) as unknown[])[0] : data;
    }
    const texts = new Map<string, string[]>();
    for (const row of data.filter(isRow)) {
        for (const [field, value] of Object.entries(row)) {
            if (typeof value === 'string' && value.trim() !== '') {
                const column = texts.get(field) ?? [];
                column.push(value.trim());
                texts.set(field, column);
            }
        }
    }
    const readers = [...texts].flatMap(([field, column]) => {
        const read = readerOf(column);
        return read ? [{ field, read }] : [];
    });
    if (readers.length === 0) {
        return data;
    }
    return data.map((row: unknown) => {
        if (!isRow(row)) {
            return row;
        }
        const changed = readers.filter(({ field }) => typeof row[field] === 'string' && /\d/.test(row[field]));
        return { ...row, ...Object.fromEntries(changed.map(({ field, read }) => [field, read((row[field] as string).trim())])) };
    });
}
