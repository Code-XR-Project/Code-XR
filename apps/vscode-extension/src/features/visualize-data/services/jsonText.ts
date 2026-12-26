import * as fs from 'fs';
import { withPlainNumbers } from './formattedNumbers';

/** The text of a JSON file the person chose. Windows tools (PowerShell, Excel) save it as UTF-16 or with a byte order mark. */
export function readJsonText(filePath: string): string {
    return decode(fs.readFileSync(filePath));
}

/** Copies the file as the plain UTF-8 that the page of the scene reads. */
export function copyJsonAsUtf8(from: string, to: string): void {
    const bytes = fs.readFileSync(from);
    fs.writeFileSync(to, encodingOf(bytes) ? decode(bytes) : bytes);
}

function encodingOf(bytes: Buffer): 'utf-8' | 'utf-16le' | 'utf-16be' | undefined {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { return 'utf-8'; }
    if (bytes[0] === 0xff && bytes[1] === 0xfe) { return 'utf-16le'; }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) { return 'utf-16be'; }
    return undefined;
}

/** TextDecoder leaves the mark out. */
function decode(bytes: Buffer): string {
    return new TextDecoder(encodingOf(bytes) ?? 'utf-8').decode(bytes);
}

function withoutTexts(row: Record<string, unknown>, measured: readonly string[]): Record<string, unknown> {
    const texts = measured.filter((field) => typeof row[field] === 'string' && Number.isNaN(Number(row[field])));
    return texts.length ? { ...row, ...Object.fromEntries(texts.map((field) => [field, null])) } : row;
}

/**
 * Leaves the copied file as the rows the scene reads: a list, although the file
 * is one object, and each row with a place in the tree the boats are built
 * from (its first text, or its number), unless the data brings one. In the
 * fields the chart measures, a text such as "N/A" is no value: one of them
 * took the size of all the boats after it.
 */
export function prepareRowsForScene(filePath: string, measured: readonly string[] = []): void {
    const data = withPlainNumbers(JSON.parse(readJsonText(filePath)));
    const objects = (Array.isArray(data) ? data : [data])
        .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
        .map((row) => withoutTexts(row, measured));
    const taken = new Set(objects.map((row) => row.treePath).filter((treePath) => typeof treePath === 'string'));
    // The number the last row with this text took: trying them all from 2 again hangs a long file.
    const copies = new Map<string, number>();
    const rows = objects.map((row, index) => {
        if (typeof row.treePath === 'string') {
            return row;
        }
        const text = Object.values(row).find((value) => typeof value === 'string' && value.trim() !== '');
        // The tree is split by '/'.
        const name = String(text ?? `Row ${index + 1}`).replaceAll('/', '-');
        let copy = copies.get(name) ?? 1;
        let unique = copy === 1 ? name : `${name} (${copy})`;
        while (taken.has(unique)) {
            copy++;
            unique = `${name} (${copy})`;
        }
        copies.set(name, copy);
        taken.add(unique);
        return { ...row, treePath: unique };
    });
    fs.writeFileSync(filePath, JSON.stringify(rows), 'utf8');
}
