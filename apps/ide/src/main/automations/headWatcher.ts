import fs from 'node:fs';
import path from 'node:path';
import type { HeadMove } from '@codexr/core/automations/commitTrigger';
import type { GitRunner } from '../git/gitRunner.ts';

/**
 * #950 (M10): watches the HEAD of the repository a folder is in, for the
 * commit and metric automations. HEAD is read from the git directory's files
 * (`HEAD`, the branch's ref file, `packed-refs`) every few seconds, so no
 * process starts while nothing changes and it works the same on every OS
 * (`fs.watch` misses atomic renames on some of them). When HEAD moves, git is
 * asked once for the parents of both commits and the subject of the new one.
 * Git runs only in a trusted folder: the caller starts the watcher only then.
 */

export interface HeadMoveEvent {
    readonly move: HeadMove;
    readonly subject: string;
}

export interface HeadWatcherOptions {
    readonly root: string;
    readonly git: GitRunner;
    readonly onMove: (event: HeadMoveEvent) => void;
    readonly intervalMs?: number;
    readonly log?: (line: string) => void;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Reads the commit HEAD points at from the git directory's files; null when there is none yet. */
export async function readHead(gitDir: string, commonDir: string): Promise<string | null> {
    const head = (await fs.promises.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
    if (SHA.test(head)) {
        return head;
    }
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
    if (!ref || ref.includes('..')) {
        return null;
    }
    for (const dir of [gitDir, commonDir]) {
        try {
            const value = (await fs.promises.readFile(path.join(dir, ...ref.split('/')), 'utf8')).trim();
            if (SHA.test(value)) {
                return value;
            }
        } catch {
            // Not a loose ref here: try the next place.
        }
    }
    try {
        const packed = await fs.promises.readFile(path.join(commonDir, 'packed-refs'), 'utf8');
        for (const line of packed.split(/\r?\n/)) {
            const [sha, name] = line.split(' ');
            if (name === ref && sha && SHA.test(sha)) {
                return sha;
            }
        }
    } catch {
        // No packed refs.
    }
    return null;
}

async function parentsOf(git: GitRunner, root: string, sha: string): Promise<string[]> {
    try {
        const { stdout } = await git(root, ['rev-list', '--parents', '-n', '1', sha]);
        return stdout.trim().split(/\s+/).slice(1);
    } catch {
        return [];
    }
}

export class HeadWatcher {
    private readonly options: HeadWatcherOptions;
    private dirs: { gitDir: string; commonDir: string } | null = null;
    private last: string | null = null;
    private timer: NodeJS.Timeout | null = null;
    private polling: Promise<void> | null = null;
    private stopped = false;

    constructor(options: HeadWatcherOptions) {
        this.options = options;
    }

    /** Resolves once the first HEAD is known (it is the baseline: no move is reported for it). False outside a repository. */
    async start(): Promise<boolean> {
        try {
            const { stdout } = await this.options.git(this.options.root, ['rev-parse', '--absolute-git-dir', '--git-common-dir']);
            const [gitDir, common] = stdout.split(/\r?\n/).map((line) => line.trim());
            if (!gitDir || !common) {
                return false;
            }
            this.dirs = { gitDir, commonDir: path.resolve(this.options.root, common) };
            this.last = await readHead(this.dirs.gitDir, this.dirs.commonDir).catch(() => null);
        } catch {
            return false;
        }
        if (this.stopped) {
            return false;
        }
        this.timer = setInterval(() => void this.poll(), this.options.intervalMs ?? 3000);
        this.timer.unref?.();
        return true;
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** One check (the timer's; tests call it directly). */
    poll(): Promise<void> {
        this.polling ??= this.check().finally(() => {
            this.polling = null;
        });
        return this.polling;
    }

    private async check(): Promise<void> {
        if (!this.dirs || this.stopped) {
            return;
        }
        try {
            const current = await readHead(this.dirs.gitDir, this.dirs.commonDir).catch(() => null);
            const previous = this.last;
            if (!current || current === previous) {
                return;
            }
            this.last = current;
            const { git, root } = this.options;
            const [currentParents, previousParents, subject] = await Promise.all([
                parentsOf(git, root, current),
                previous ? parentsOf(git, root, previous) : Promise.resolve([]),
                git(root, ['log', '-1', '--format=%s', current]).then((result) => result.stdout.trim(), () => ''),
            ]);
            if (!this.stopped) {
                this.options.onMove({ move: { previous, current, currentParents, previousParents }, subject });
            }
        } catch (error) {
            this.options.log?.(`Could not read HEAD: ${String(error)}`);
        }
    }
}
