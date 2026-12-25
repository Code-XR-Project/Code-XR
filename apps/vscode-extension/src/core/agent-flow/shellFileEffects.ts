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
    /** What changed place, [from, to]. */
    moved: Array<[string, string]>;
    /** Removed or moved words that need not be a file or a folder (`rm -rf src`): only who knows the project can say. */
    bare: string[];
    /** Every operand of a removal, the ones that need not be a file too (`rm -rf tmp`). */
    cleared: string[];
    /** Files it cannot have worked without: they were there. */
    needed: string[];
    /** It told Git of the changes: from here on, a folder brought back lacks what was removed. */
    staged: boolean;
    /** What it brings back comes from a commit, whatever Git was told. */
    fromCommit: boolean;
}

export const noEffects = (): FileEffects => ({ written: [], created: [], deleted: [], moved: [], bare: [], restored: [], cleared: [], needed: [], staged: false, fromCommit: false });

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
        for (const key of [...this.inside.get(samePath(path)) ?? []]) { this.drop(key); }
    }

    /** Takes out `path` alone. */
    public removeFile(path: string): void {
        if (this.has(path)) { this.drop(samePath(path)); }
    }

    private drop(key: string): void {
        this.paths.delete(key);
        for (const folder of withFolders(key)) { this.inside.get(folder)?.delete(key); }
    }
}

/**
 * What a line did once its commands have run in their order: a file made and
 * then removed was never there (`mv Foo.ts tmp.ts && mv tmp.ts foo.ts`), and
 * one removed and then written again is. One the line needed before is no new
 * file (`jq . a.json > tmp.json && mv tmp.json a.json`).
 */
export class LineEffects {
    private readonly writes = new FileSet();
    private readonly makes = new FileSet();
    private readonly removes = new FileSet();
    private readonly needs = new FileSet();
    private readonly bareWords = new FileSet();
    /** Where what this line moved was before it, by where it is now. */
    private readonly origins = new Map<string, [string, string]>();
    private readonly broughtBack = new FileSet();
    private readonly scratch = new Set<string>();
    private staged = false;

    public get written(): string[] { return this.writes.list(); }
    public get created(): string[] { return this.makes.list(); }
    public get deleted(): string[] { return this.removes.list(); }
    public get moved(): Array<[string, string]> { return [...this.origins.values()]; }
    public get bare(): string[] { return this.bareWords.list(); }
    public get restored(): string[] { return this.broughtBack.list(); }
    public get toldGit(): boolean { return this.staged; }
    /** The removed ones that the line itself had written: only who knows the project can say if they were there before. */
    public get maybeOwn(): string[] { return this.removes.list().filter((path) => this.scratch.has(path)); }

    /** The next command. */
    public add(next: FileEffects): void {
        const old = (path: string) => !this.makes.has(path);
        const removed = next.deleted.filter(old);
        // What the line itself wrote says nothing of what was there.
        for (const path of next.needed.filter((needed) => old(needed) && !this.writes.has(needed))) { this.needs.add(path); }
        for (const path of removed.filter((gone) => this.writes.has(gone) && !this.needs.has(gone))) { this.scratch.add(path); }
        for (const path of next.bare.filter(old)) { this.bareWords.add(path); }
        this.follow(next);
        for (const path of [...next.deleted, ...next.cleared]) { this.makes.remove(path); this.writes.remove(path); }
        for (const path of removed) { this.removes.add(path); }
        for (const path of [...next.written, ...next.created]) { this.removes.removeFile(path); this.bareWords.removeFile(path); }
        this.restore(next);
        for (const path of next.written) { this.writes.add(path); }
        for (const path of next.created) { (this.needs.has(path) ? this.writes : this.makes).add(path); }
    }

    /** `mv a t && mv t b` moved a to b; what the line itself made and then moved comes from nowhere. */
    private follow({ moved, created, deleted, cleared }: FileEffects): void {
        const pairs = moved.flatMap(([from, to]): Array<[string, string]> => {
            const before = this.origins.get(samePath(from));
            if (before) { return [[before[0], to]]; }
            return this.makes.has(from) ? [] : [[from, to]];
        });
        for (const path of [...created, ...deleted, ...cleared, ...moved.map(([from]) => from)]) { this.origins.delete(samePath(path)); }
        for (const pair of pairs) { this.origins.set(samePath(pair[1]), pair); }
    }

    private restore({ restored, staged, fromCommit }: FileEffects): void {
        this.staged ||= staged;
        for (const path of restored) {
            if (this.staged && !fromCommit) { this.removes.removeFile(path); } else { this.removes.remove(path); }
            this.bareWords.remove(path);
            this.broughtBack.add(path);
        }
    }
}
