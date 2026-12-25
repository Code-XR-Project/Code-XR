import fs from 'node:fs';
import path from 'node:path';

/**
 * The watches behind `workspace.createFileSystemWatcher` (#259): one per
 * folder, shared by all the watchers of all the extensions. Node's own
 * recursive watch reads the whole tree for each caller, `node_modules`
 * included: 0.4 s and 50 MB each in a project of 40,000 files, and
 * language extensions ask for five or ten.
 *
 * It also remembers which files there are, so that saving one is a change
 * and not a creation.
 */

export type FileEvent = 'created' | 'changed' | 'deleted';
/** `relative` uses `/`; folders are reported like files. */
export type FileListener = (event: FileEvent, relative: string) => void;

/** One save makes several events, and one by rename a deletion and a creation: they are read together. */
const BATCH_MS = 50;
const SKIPPED = new Set(['.git', 'node_modules']);

function isSkipped(relative: string): boolean {
    return relative.split('/').some((name) => SKIPPED.has(name));
}

const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);

class FolderWatch {
    readonly listeners = new Set<FileListener>();
    private readonly base: string;
    private readonly recursive: boolean;
    /** Windows and macOS watch a whole tree with one handle; Linux needs one per folder. */
    private readonly native: boolean;
    /** What there is, by relative path: a folder's inode, or null for a file. */
    private readonly known = new Map<string, number | null>();
    private readonly watchers = new Map<string, fs.FSWatcher>();
    private readonly pending = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private closed = false;

    constructor(base: string, recursive: boolean) {
        this.base = base;
        this.recursive = recursive;
        this.native = recursive && (process.platform === 'win32' || process.platform === 'darwin');
        void this.add('', false);
    }

    close(): void {
        this.closed = true;
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.watchers.forEach((watcher) => watcher.close());
        this.watchers.clear();
    }

    private absolute(relative: string): string {
        return path.join(this.base, ...relative.split('/'));
    }

    private watch(folder: string): void {
        if (this.watchers.has(folder) || (this.native && folder !== '')) {
            return;
        }
        try {
            const watcher = fs.watch(this.absolute(folder), { recursive: this.native, persistent: false }, (_event, name) => {
                if (name) {
                    this.touched(join(folder, name.toString().split(path.sep).join('/')));
                }
            });
            watcher.on('error', () => watcher.close());
            this.watchers.set(folder, watcher);
        } catch {
            // Gone meanwhile, or no watches left: its changes are not reported.
        }
    }

    /** Watches a folder and what it holds; `announce` tells the listeners about each entry found. */
    private async add(folder: string, announce: boolean): Promise<void> {
        this.watch(folder);
        const entries = await fs.promises.readdir(this.absolute(folder), { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (this.closed) {
                return;
            }
            const relative = join(folder, entry.name);
            if (SKIPPED.has(entry.name) || this.known.has(relative)) {
                continue;
            }
            const stat = entry.isDirectory() ? await fs.promises.lstat(this.absolute(relative)).catch(() => null) : null;
            this.known.set(relative, stat?.ino ?? null);
            if (announce) {
                this.fire('created', relative);
            }
            if (stat && this.recursive) {
                await this.add(relative, announce);
            }
        }
    }

    private touched(relative: string): void {
        if (this.closed || isSkipped(relative)) {
            return;
        }
        this.pending.add(relative);
        this.timer ??= setTimeout(() => {
            this.timer = null;
            const paths = [...this.pending];
            this.pending.clear();
            void Promise.all(paths.map((entry) => this.compare(entry)));
        }, BATCH_MS);
    }

    private async compare(relative: string): Promise<void> {
        const stat = await fs.promises.lstat(this.absolute(relative)).catch(() => null);
        if (this.closed) {
            return;
        }
        const was = this.known.get(relative);
        const folder = stat?.isDirectory() ? stat.ino : null;
        // Another folder under the same name, as after a checkout: its watch follows the old one.
        if (was !== undefined && (!stat || was !== folder)) {
            this.remove(relative);
        }
        if (!stat) {
            return;
        }
        if (this.known.has(relative)) {
            if (folder === null) {
                this.fire('changed', relative);
            }
            return;
        }
        this.known.set(relative, folder);
        this.fire('created', relative);
        if (folder !== null && this.recursive) {
            await this.add(relative, true);
        }
    }

    /** Forgets an entry and, for a folder, everything below it. */
    private remove(relative: string): void {
        const below = typeof this.known.get(relative) === 'number' ? [...this.known.keys()].filter((entry) => entry.startsWith(`${relative}/`)) : [];
        for (const entry of [...below, relative]) {
            this.watchers.get(entry)?.close();
            this.watchers.delete(entry);
            if (this.known.delete(entry)) {
                this.fire('deleted', entry);
            }
        }
    }

    private fire(event: FileEvent, relative: string): void {
        for (const listener of [...this.listeners]) {
            listener(event, relative);
        }
    }
}

const watches = new Map<string, FolderWatch>();

/**
 * Calls `listener` for what changes in `base`: in the whole tree, or only
 * among its own entries. Returns the function that stops it.
 */
export function watchFolder(base: string, recursive: boolean, listener: FileListener): () => void {
    const key = `${recursive ? 'tree' : 'folder'}:${path.resolve(base)}`;
    let watch = watches.get(key);
    if (!watch) {
        watch = new FolderWatch(base, recursive);
        watches.set(key, watch);
    }
    const shared = watch;
    // Its own function, so that the same listener can watch twice.
    const own: FileListener = (event, relative) => listener(event, relative);
    shared.listeners.add(own);
    return () => {
        shared.listeners.delete(own);
        if (shared.listeners.size === 0 && watches.get(key) === shared) {
            watches.delete(key);
            shared.close();
        }
    };
}
