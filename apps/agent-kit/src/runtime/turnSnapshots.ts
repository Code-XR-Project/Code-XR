import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isSupportedExtension } from '@codexr/core/analysis/languages/supportedLanguages';
import type { LastTurn } from '@codexr/core/server/analysis/lastTurn';

/**
 * How the project's files were at each prompt of a chat (#1152), so
 * `/code-xr turn` sees every change of a turn, whatever made it: Claude's
 * edit tools, a script, `sed`, a formatter. The chat's transcript cannot
 * tell: of a shell command it keeps only the command and its output.
 *
 * A snapshot is a Git tree, written with an index and an object folder of
 * our own under the kit's storage: the repository's index, objects, refs and
 * hooks are never touched, ignored files stay out, and only what changed
 * since the previous prompt is read again. Nothing leaves this computer.
 */

interface TurnRecord {
    readonly prompt: string;
    readonly at: number;
    readonly tree: string;
    /** Files that are not kept and changed since the prompt before. */
    readonly moved?: readonly string[];
}

/** The files as they are at one moment. */
interface Snapshot {
    readonly tree: string;
    /** Files that are not kept and changed since the last prompt. */
    readonly moved: readonly string[];
    /** Every file that is not kept, and its size and date. */
    readonly leftOut: Readonly<Record<string, string>>;
}

const MAX_TURNS = 20;
const PROMPT_CHARS = 200;
const KEEP_MS = 7 * 24 * 3600 * 1000;
const STALE_LOCK_MS = 10_000;
/** Untracked files over this, or beyond this many, are data or build output more often than code. */
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 5000;
/** All the untracked files one prompt can add: they are copied before Claude starts, for each chat (#1328). */
const MAX_UNTRACKED_TOTAL_BYTES = 20 * 1024 * 1024;
/** Files of one turn read for measuring; the rest are only named. */
const MAX_FILES_READ = 300;
/** Files that are not kept and changed in one turn: this many are named. */
const MAX_MOVED = 300;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/** Settings of the person's Git that would run programs, or write outside our folder, on `git add`. */
const GIT_CONFIG = [
    `core.hooksPath=${os.devNull}`, 'core.fsmonitor=false', 'core.untrackedCache=false', 'core.splitIndex=false', 'core.safecrlf=false',
    'filter.lfs.clean=', 'filter.lfs.process=', 'filter.lfs.required=false',
].flatMap((setting) => ['-c', setting]);

/** A prompt the person typed for Claude: not our own command, not a background task's notice. */
const isTurnPrompt = (prompt: string): boolean => !/^\s*(\/code-xr\b|<task-notification>)/.test(prompt);

export class TurnSnapshots {
    /** One at a time: they share an index. */
    private queue: Promise<unknown> = Promise.resolve();
    private pruned = false;

    /** `dir` exists once the person used /code-xr in this project: before that nothing is kept. */
    public constructor(private readonly root: string, private readonly dir: string) {}

    public enable(): void {
        fs.mkdirSync(this.dir, { recursive: true });
    }

    /** A prompt was sent: keeps how the files are now, before Claude works on it. Never throws. */
    public promptSent(sessionId: string, prompt: string): Promise<void> {
        if (!isTurnPrompt(prompt) || !isSessionId(sessionId) || !fs.existsSync(this.dir)) {
            return Promise.resolve();
        }
        return this.enqueue(async () => {
            this.prune();
            const before = this.records(sessionId);
            const { tree, moved, leftOut } = await this.snapshot(sessionId);
            fs.writeFileSync(this.leftOutFile(sessionId), JSON.stringify(leftOut));
            const records = [...before, {
                prompt: prompt.replace(/\s+/g, ' ').trim().slice(0, PROMPT_CHARS), at: Date.now(), tree,
                ...(before.length && moved.length ? { moved: moved.slice(0, MAX_MOVED) } : {}),
            }];
            fs.writeFileSync(this.recordsFile(sessionId), JSON.stringify(records.slice(-MAX_TURNS)));
        }).catch(() => undefined);
    }

    /** How many turns of the chat are kept. */
    public count(sessionId: string): number {
        return isSessionId(sessionId) ? this.records(sessionId).length : 0;
    }

    /** What changed from the `back`th last prompt (1: the last) to the next one, or to now; null when it is not kept. */
    public turn(sessionId: string, back: number): Promise<LastTurn | null> {
        return this.enqueue(async () => {
            const records = isSessionId(sessionId) ? this.records(sessionId) : [];
            const record = records[records.length - back];
            if (!record) {
                return null;
            }
            const next = records[records.length - back + 1] ?? await this.now(sessionId);
            const { files, unmeasured } = await this.changes(sessionId, record.tree, next.tree);
            const [ignored, measured] = [await this.nowIgnored(sessionId), new Set(files.map((file) => file.path))];
            return {
                prompt: record.prompt, complete: true, files: files.filter((file) => !ignored.has(file.path)),
                unmeasured: [...new Set([...unmeasured, ...(next.moved ?? [])])].filter((file) => !ignored.has(file) && !measured.has(file)),
            };
        });
    }

    /** The files between two prompts. What it leaves out stays out too, or each `turn` would keep another part of it. */
    private async now(sessionId: string): Promise<Snapshot> {
        const snapshot = await this.snapshot(sessionId);
        const before = this.leftOutBefore(sessionId);
        const more = Object.keys(snapshot.leftOut).filter((file) => !before.has(file));
        if (more.length) {
            // Without a date: they changed since the last prompt.
            fs.writeFileSync(this.leftOutFile(sessionId), JSON.stringify({ ...Object.fromEntries(before), ...Object.fromEntries(more.map((file) => [file, ''])) }));
        }
        return snapshot;
    }

    /** The chats were deleted (clean-chats): so is what was kept of them. */
    public forget(sessionIds: readonly string[]): void {
        for (const id of sessionIds.filter(isSessionId)) {
            fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
        }
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private recordsFile(sessionId: string): string {
        return path.join(this.dir, sessionId, 'turns.json');
    }

    private leftOutFile(sessionId: string): string {
        return path.join(this.dir, sessionId, 'left-out.json');
    }

    private records(sessionId: string): TurnRecord[] {
        try {
            const records: unknown = JSON.parse(fs.readFileSync(this.recordsFile(sessionId), 'utf8'));
            return Array.isArray(records) ? records as TurnRecord[] : [];
        } catch {
            return [];
        }
    }

    /** Once per process: drops the chats not used for a week. */
    private prune(): void {
        if (this.pruned) {
            return;
        }
        this.pruned = true;
        for (const id of fs.readdirSync(this.dir)) {
            // The folder's own date too: another window may be keeping its chat's first prompt right now (#1264).
            const used = Math.max(...[this.recordsFile(id), path.join(this.dir, id)].map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0));
            if (Date.now() - used > KEEP_MS) {
                fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
            }
        }
    }

    private git(sessionId: string, args: readonly string[], input?: string): Promise<Buffer> {
        const own = path.join(this.dir, sessionId);
        return runGit(this.root, args, {
            GIT_INDEX_FILE: path.join(own, 'index'),
            GIT_OBJECT_DIRECTORY: path.join(own, 'objects'),
        }, input);
    }

    private async snapshot(sessionId: string): Promise<Snapshot> {
        const own = path.join(this.dir, sessionId);
        if (!fs.existsSync(path.join(own, 'index'))) {
            await this.prepare(own);
        }
        // Ours run one at a time: an old lock is of a Git that was killed, and every next one would fail (#1264).
        const lock = path.join(own, 'index.lock');
        if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > STALE_LOCK_MS) {
            fs.rmSync(lock, { force: true });
        }
        // A file that cannot be read keeps its previous version: the rest still counts.
        const grown = await this.grown(sessionId);
        await this.git(sessionId, ['add', '-u', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'], ['.', ...grown.map((file) => `:(exclude,literal)${file}`)].join('\0')).catch(() => undefined);
        const { kept, moved, leftOut } = this.chooseUntracked(sessionId, splitZero(await this.git(sessionId, ['ls-files', '-z', '--others', '--exclude-standard'])), grown);
        if (kept.length) {
            await this.git(sessionId, ['--literal-pathspecs', 'add', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'], kept.join('\0')).catch(() => undefined);
        }
        return { tree: String(await this.git(sessionId, ['write-tree'])).trim(), moved, leftOut };
    }

    /** The files kept before that changed and are too big by now: their contents would not be measured, and each prompt would copy them whole. */
    private async grown(sessionId: string): Promise<string[]> {
        // A file written again with the same contents did not change: Git compares only dates below.
        await this.git(sessionId, ['update-index', '-q', '--ignore-submodules', '--refresh']).catch(() => undefined);
        const fields = splitZero(await this.git(sessionId, ['diff-files', '-z', '--name-status', '--relative', '--ignore-submodules']));
        const states = fields.flatMap((state, i) => (i % 2 ? [] : [{ state, file: fields[i + 1] ?? '' }]));
        // One in conflict is kept whatever its size: with it unmerged there is no tree at all.
        const unmerged = new Set(states.filter(({ state }) => state === 'U').map(({ file }) => file));
        return states.map(({ file }) => file).filter((file) => !unmerged.has(file) && (this.statOf(file)?.size ?? 0) > MAX_UNTRACKED_BYTES);
    }

    /** Undefined when it is gone, also when one of its folders is a file by now. */
    private statOf(file: string): fs.Stats | undefined {
        try {
            return fs.lstatSync(path.join(this.root, file));
        } catch {
            return undefined;
        }
    }

    /** Files kept before the project ignored them: Git still follows them in our index, and they are nobody's change. */
    private async nowIgnored(sessionId: string): Promise<Set<string>> {
        const args = ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard'];
        const [ours, theirs] = await Promise.all([this.git(sessionId, args), runGit(this.root, args)]);
        const followed = new Set(splitZero(theirs));
        return new Set(splitZero(ours).filter((file) => !followed.has(file)));
    }

    /**
     * The new files to keep: source code first, then the small ones, up to a
     * limit (#1328). What is left out once stays out, or a later prompt would
     * tell it as new; that it changed is told, without its contents. So are the `grown` ones.
     */
    private chooseUntracked(sessionId: string, untracked: readonly string[], grown: readonly string[]): { kept: string[]; moved: string[]; leftOut: Record<string, string> } {
        const before = this.leftOutBefore(sessionId);
        const files = [...untracked, ...grown];
        // Asking the disk about each file takes time: beyond this many, what was left out is taken as it was (those without a state are new).
        const asBefore = new Set(files.filter((file) => before.get(file)).slice(MAX_UNTRACKED_FILES));
        const states = files.filter((file) => !asBefore.has(file)).flatMap((file) => {
            const stat = this.statOf(file);
            return stat ? [{ file, size: stat.size, state: `${stat.size} ${stat.mtimeMs}`, code: isSupportedExtension(path.extname(file)) }] : [];
        });
        const kept: string[] = [];
        let total = 0;
        for (const { file, size } of states.filter((entry) => !before.has(entry.file)).sort((a, b) => Number(b.code) - Number(a.code) || a.size - b.size)) {
            if (kept.length < MAX_UNTRACKED_FILES && size <= MAX_UNTRACKED_BYTES && total + size <= MAX_UNTRACKED_TOTAL_BYTES) {
                kept.push(file);
                total += size;
            }
        }
        const keeps = new Set(kept);
        const left = new Map([...states.filter(({ file }) => !keeps.has(file)).map(({ file, state }) => [file, state] as const), ...[...asBefore].map((file) => [file, before.get(file) ?? ''] as const)]);
        const moved = [...[...left].filter(([file, state]) => before.get(file) !== state).map(([file]) => file), ...[...before.keys()].filter((file) => !left.has(file) && !fs.existsSync(path.join(this.root, file)))];
        return { kept, moved, leftOut: Object.fromEntries(left) };
    }

    private leftOutBefore(sessionId: string): Map<string, string> {
        try {
            return new Map(Object.entries(JSON.parse(fs.readFileSync(this.leftOutFile(sessionId), 'utf8')) as Record<string, string>));
        } catch {
            return new Map();
        }
    }

    /** Starts from the repository's own index and objects, so the first snapshot reads only what is not committed. */
    private async prepare(own: string): Promise<void> {
        fs.mkdirSync(path.join(own, 'objects', 'info'), { recursive: true });
        const [objects, index] = (await Promise.all(['objects', 'index'].map((name) => runGit(this.root, ['rev-parse', '--git-path', name]))))
            .map((answer) => path.resolve(this.root, String(answer).replace(/\r?\n$/, ''))) as [string, string];
        fs.writeFileSync(path.join(own, 'objects', 'info', 'alternates'), `${objects.replace(/\\/g, '/')}\n`);
        const stat = fs.statSync(index, { throwIfNoEntry: false });
        if (stat) {
            const copy = path.join(own, 'index');
            fs.copyFileSync(index, copy);
            // Git trusts a file's recorded state only when it is older than the index: the copy keeps the original's age.
            fs.utimesSync(copy, stat.atime, stat.mtime);
        }
    }

    private async changes(sessionId: string, from: string, to: string): Promise<Pick<LastTurn, 'files' | 'unmeasured'>> {
        const changed = parseRawDiff(await this.git(sessionId, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '-M', '--relative', '--ignore-submodules', from, to]));
        const read = changed.slice(0, MAX_FILES_READ);
        const texts = parseBatch(await this.git(sessionId, ['cat-file', '--batch'], read.flatMap((entry) => [entry.before, entry.after]).filter(Boolean).map((id) => `${id}\n`).join('')));
        const files: LastTurn['files'][number][] = [];
        const unmeasured = changed.slice(MAX_FILES_READ).map((entry) => entry.path);
        for (const entry of read) {
            const before = entry.before ? texts.get(entry.before) : null;
            const after = entry.after ? texts.get(entry.after) : null;
            if (before === undefined || after === undefined) {
                unmeasured.push(entry.path);
            } else {
                files.push({ path: entry.path, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}), before, after });
            }
        }
        return { files, unmeasured };
    }
}

/** A chat's id names a folder: nothing else may. */
function isSessionId(value: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
}

function runGit(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}, input = ''): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const child = execFile('git', [...GIT_CONFIG, ...args], {
            cwd, encoding: 'buffer', maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0' },
        }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
        // Git can end before reading it all; its exit code says what happened.
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(input);
    });
}

const splitZero = (output: Buffer): string[] => output.toString('utf8').split('\0').filter(Boolean);

interface ChangedFile {
    readonly path: string;
    readonly oldPath?: string;
    /** The blob's id; null where the file does not exist. */
    readonly before: string | null;
    readonly after: string | null;
}

/** `diff-tree --raw -z`: `:<mode> <mode> <id> <id> <status>`, then the path (two for a rename). */
function parseRawDiff(output: Buffer): ChangedFile[] {
    const fields = splitZero(output);
    const files: ChangedFile[] = [];
    const blob = (id: string | undefined): string | null => (!id || /^0+$/.test(id) ? null : id);
    for (let i = 0; i < fields.length; i++) {
        const [, , before, after, status = ''] = (fields[i] as string).split(' ');
        const first = fields[++i] ?? '';
        const renamed = /^[RC]/.test(status);
        files.push({ path: renamed ? fields[++i] ?? '' : first, ...(renamed ? { oldPath: first } : {}), before: blob(before), after: blob(after) });
    }
    return files;
}

/** `cat-file --batch`: `<id> blob <size>\n<content>\n`; binary and very large files are left out. */
function parseBatch(output: Buffer): Map<string, string> {
    const texts = new Map<string, string>();
    for (let at = 0; at < output.length;) {
        const end = output.indexOf(10, at);
        const [id = '', type, length] = output.toString('utf8', at, end).split(' ');
        at = end + 1;
        if (type !== 'blob') {
            continue;
        }
        const content = output.subarray(at, at + Number(length));
        at += Number(length) + 1;
        if (content.length <= MAX_TEXT_BYTES && !content.includes(0)) {
            texts.set(id, content.toString('utf8'));
        }
    }
    return texts;
}
