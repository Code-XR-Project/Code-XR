import * as fs from 'fs';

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

/**
 * Leaves the copied file as the rows the scene reads: a list, although the file
 * is one object, and each row with a place in the tree the boats are built
 * from (its first text, or its number), unless the data brings one.
 */
export function prepareRowsForScene(filePath: string): void {
    const data: unknown = JSON.parse(readJsonText(filePath));
    const taken = new Set<string>();
    const rows = (Array.isArray(data) ? data : [data])
        .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
        .map((row, index) => {
            if (typeof row.treePath === 'string') {
                return row;
            }
            const text = Object.values(row).find((value) => typeof value === 'string' && value.trim() !== '');
            // The tree is split by '/'.
            const name = String(text ?? `Row ${index + 1}`).replaceAll('/', '-');
            let unique = name;
            for (let copy = 2; taken.has(unique); copy++) {
                unique = `${name} (${copy})`;
            }
            taken.add(unique);
            return { ...row, treePath: unique };
        });
    fs.writeFileSync(filePath, JSON.stringify(rows), 'utf8');
}
