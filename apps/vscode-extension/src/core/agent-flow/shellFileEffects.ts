/**
 * What the commands of one shell line did to the files, one after the other.
 * Each command costs what it names, however many came before it: an agent can
 * write a line of thousands. Pure.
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

/** Folders deeper than this are not told apart. */
const MAX_DEPTH = 64;

/** `./tmp//a.ts` and `apps/x/../../tmp/a.ts` are `tmp/a.ts`; '' is the folder where the line starts. */
function samePath(path: string): string {
    const parts: string[] = [];
    for (const part of path.split(/[/\\]+/)) {
        if (part === '..' && parts.length > 0 && !['', '..'].includes(parts[parts.length - 1])) { parts.pop(); }
        else if (part !== '.' && (part !== '' || parts.length === 0 && /^[/\\]/.test(path))) { parts.push(part); }
    }
    return parts.join('/');
}

/** The file itself and the folders it is in, the one where the line starts too for a relative one. */
function withFolders(key: string): string[] {
    const parts = key.split('/').slice(0, MAX_DEPTH);
    const folders = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    return /^([/~]|[A-Za-z]:|\.\.)/.test(key) ? [key, ...folders] : [key, '', ...folders];
}

/** Files by what they are, however the line writes them, that go away with the folder they are in. */
class FileSet {
    private readonly paths = new Map<string, string>();
    private readonly inside = new Map<string, Set<string>>();

    public has(path: string): boolean { return this.paths.has(samePath(path)); }
    public list(): string[] { return [...this.paths.values()]; }

    public add(path: string): void {
        const key = samePath(path);
        if (this.paths.has(key)) { return; }
        this.paths.set(key, path);
        for (const folder of withFolders(key)) {
            const files = this.inside.get(folder);
            if (files) { files.add(key); } else { this.inside.set(folder, new Set([key])); }
        }
    }

    /** Takes out `path` and what is inside it. */
    public remove(path: string): void {
        for (const key of [...this.inside.get(samePath(path)) ?? []]) {
            this.paths.delete(key);
            for (const folder of withFolders(key)) { this.inside.get(folder)?.delete(key); }
        }
    }
}

/**
 * What a line did once its commands have run in their order: a file made and
 * then removed was never there (`mv Foo.ts tmp.ts && mv tmp.ts foo.ts`), and
 * one removed and then written again is. One the line removed or used before
 * is no new file (`jq . a.json > tmp.json && mv tmp.json a.json`).
 */
export class LineEffects {
    private readonly writes = new FileSet();
    private readonly makes = new FileSet();
    private readonly removes = new FileSet();
    private readonly redirects = new FileSet();
    private readonly uses = new FileSet();

    public get written(): string[] { return this.writes.list(); }
    public get created(): string[] { return this.makes.list(); }
    public get deleted(): string[] { return this.removes.list(); }

    /** The next command: what it did, and the files it took as its input. */
    public add(next: FileEffects, used: readonly string[]): void {
        const stood = (path: string) => !this.makes.has(path) && (this.removes.has(path) || this.uses.has(path));
        const rewritten = next.created.filter(stood);
        const fresh = next.created.filter((path) => !rewritten.includes(path));
        const removed = next.deleted.filter((path) => !this.wasMade(path));
        for (const path of [...next.deleted, ...next.cleared]) { this.makes.remove(path); this.writes.remove(path); }
        for (const path of removed) { this.removes.add(path); }
        for (const path of [...next.written, ...next.created, ...next.restored]) { this.removes.remove(path); }
        for (const path of [...next.written, ...rewritten]) { this.writes.add(path); }
        for (const path of fresh) { this.makes.add(path); }
        for (const path of next.redirected) { this.redirects.add(path); }
        for (const path of used) { if (!this.makes.has(path) && !this.redirects.has(path)) { this.uses.add(path); } }
    }

    /** The line made it, so it did not exist before it. */
    private wasMade(path: string): boolean {
        return this.makes.has(path) || this.redirects.has(path) && !this.uses.has(path);
    }
}
