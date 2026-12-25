/**
 * What the commands of one shell line did to the files, one after the other.
 * Pure.
 */

/** What one command did to the files: wrote to them, created them, removed them. */
export interface FileEffects {
    written: string[];
    created: string[];
    deleted: string[];
    /** Brought back from Git, files or whole folders: it matters only when the same line removed them. */
    restored: string[];
    /** Every operand of a removal, the ones that need not be a file too (`rm -rf tmp`). */
    cleared: string[];
    /** The written ones its output went to (`cat > t.ts`): gone in the same line, they were never there. */
    redirected: string[];
}

export const noEffects = (): FileEffects => ({ written: [], created: [], deleted: [], restored: [], cleared: [], redirected: [] });

/** `./tmp//a.ts` and `apps/x/../../tmp/a.ts` are `tmp/a.ts`; '' is the folder where the line starts. */
function samePath(path: string): string {
    const parts: string[] = [];
    for (const part of path.split(/[/\\]+/)) {
        if (part === '..' && parts.length > 0 && !['', '..'].includes(parts[parts.length - 1])) { parts.pop(); }
        else if (part !== '.' && (part !== '' || parts.length === 0 && /^[/\\]/.test(path))) { parts.push(part); }
    }
    return parts.join('/');
}

/** `list` without the paths of `others`. */
export function except(list: string[], others: string[]): string[] {
    const paths = new Set(others.map(samePath));
    return list.filter((path) => !paths.has(samePath(path)));
}

/** `list` without the paths of `gone` and what is inside them. */
function without(list: string[], gone: string[]): string[] {
    const folders = new Set(gone.map(samePath));
    return list.filter((path) => {
        const parts = samePath(path).split('/');
        const relative = !/^([/\\~]|[A-Za-z]:|\.\.)/.test(samePath(path));
        return !(relative && folders.has('')) && !parts.some((_, i) => folders.has(parts.slice(0, i + 1).join('/')));
    });
}

/**
 * What a line did once its next command has run too: a file made and then
 * removed was never there (`mv Foo.ts tmp.ts && mv tmp.ts foo.ts`), and one
 * removed and then written again is. One the line removed or `used` before is
 * no new file (`jq . a.json > tmp.json && mv tmp.json a.json`).
 */
export function applyEffects(line: FileEffects, next: FileEffects, used: string[]): void {
    const fresh = except(next.created, except([...line.deleted, ...used], line.created));
    const cleared = [...next.deleted, ...next.cleared];
    const removed = except(next.deleted, [...line.created, ...except(line.redirected, used)]);
    line.created = without(line.created, cleared);
    line.written = without(line.written, cleared);
    line.deleted = without([...line.deleted, ...removed], [...next.written, ...next.created, ...next.restored]);
    line.written.push(...next.written);
    line.redirected.push(...next.redirected);
    line.created.push(...fresh);
    line.written.push(...next.created.filter((path) => !fresh.includes(path)));
}
