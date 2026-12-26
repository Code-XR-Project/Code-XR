import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AFTER_DIR, BEFORE_DIR, fileVersionDeltas, type FileVersionDelta, type FileVersions } from './fileVersionMetrics';

/**
 * #946 (M6), reused by #948: measures two versions of a set of files with one
 * run of the backend's `functions` mode (more when the paths do not fit one
 * command line). The versions are written to a
 * temporary folder outside the project (`b/<path>` before, `h/<path>`
 * after), the backend is given exactly those files (`--files`, so no folder
 * scan and none of its excluded folder names apply), and the folder is
 * removed afterwards, whatever happened.
 */

/**
 * Runs the backend's functions mode on these absolute files, reporting
 * `relativePath` from `target` (`--type directory --target <target> --files
 * ...`). Each host supplies its own: the extension through ExecutePython, the
 * IDE through its Python environment service.
 */
export type FileSetMetricsRunner = (target: string, files: readonly string[], signal?: AbortSignal) => Promise<unknown>;

export interface MeasureVersionsOptions {
    /** Where the temporary folder is made (default: the system's temporary folder). */
    readonly tempRoot?: string;
    readonly signal?: AbortSignal;
}

/** The files of one run travel on its command line, which Windows limits to 32767 characters in all. */
const MAX_FILE_ARGUMENTS_LENGTH = 24000;

function commandLineBatches(files: readonly string[]): string[][] {
    const batches: string[][] = [];
    let length = 0;
    for (const file of files) {
        // Two quotes and a space around each path.
        const size = file.length + 3;
        const last = batches.at(-1);
        if (!last || length + size > MAX_FILE_ARGUMENTS_LENGTH) {
            batches.push([file]);
            length = size;
        } else {
            last.push(file);
            length += size;
        }
    }
    return batches;
}

/** The answers about these files together, from as few runs as their paths need. */
export async function runInBatches(root: string, files: readonly string[], run: FileSetMetricsRunner, signal?: AbortSignal): Promise<unknown> {
    const entries: unknown[] = [];
    for (const batch of commandLineBatches(files)) {
        const payload = await run(root, batch, signal);
        if (!Array.isArray(payload)) {
            return payload;
        }
        entries.push(...payload);
    }
    return entries;
}

/** A relative path safe to write under the temporary folder: no absolute path, no climbing out. */
export function isSafeRelativePath(value: string): boolean {
    const normalized = value.replace(/\\/g, '/');
    return normalized.length > 0 && !normalized.startsWith('/') && !/^[A-Za-z]:/.test(normalized) && !normalized.split('/').some((part) => part === '..' || part === '');
}

async function writeVersion(root: string, side: string, relative: string, text: string): Promise<string> {
    const target = path.join(root, side, ...relative.split('/'));
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, text, 'utf8');
    return target;
}

const isSafe = (version: FileVersions): boolean => isSafeRelativePath(version.path) && (!version.oldPath || isSafeRelativePath(version.oldPath));

/**
 * The backend's answer about both versions of every file, `relativePath`
 * under BEFORE_DIR or AFTER_DIR. Files with an unsafe path are left out; a
 * failed run rejects.
 */
export async function runOnFileVersions(versions: readonly FileVersions[], run: FileSetMetricsRunner, options: MeasureVersionsOptions = {}): Promise<unknown> {
    const safe = versions.filter(isSafe);
    if (safe.length === 0) {
        return [];
    }
    const root = await fs.promises.mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), 'codexr-versions-'));
    try {
        const files: string[] = [];
        for (const version of safe) {
            if (version.before !== null) {
                files.push(await writeVersion(root, BEFORE_DIR, (version.oldPath ?? version.path).replace(/\\/g, '/'), version.before));
            }
            if (version.after !== null) {
                files.push(await writeVersion(root, AFTER_DIR, version.path.replace(/\\/g, '/'), version.after));
            }
        }
        return await runInBatches(root, files, run, options.signal);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
}

/**
 * The delta of each file between its two versions. Files with an unsafe path
 * are returned unmeasured; a failed backend run rejects.
 */
export async function measureFileVersions(versions: readonly FileVersions[], run: FileSetMetricsRunner, options: MeasureVersionsOptions = {}): Promise<FileVersionDelta[]> {
    const payload = await runOnFileVersions(versions, run, options);
    return fileVersionDeltas(versions.map((version) => (isSafe(version) ? version : { ...version, before: null, after: null })), payload);
}

/** #948: the delta of one file between two texts (null: the file does not exist on that side). */
export async function measureTwoVersions(filePath: string, before: string | null, after: string | null, run: FileSetMetricsRunner, options: MeasureVersionsOptions = {}): Promise<FileVersionDelta> {
    const [delta] = await measureFileVersions([{ path: filePath, before, after }], run, options);
    return delta ?? { path: filePath, measured: false, before: null, after: null, delta: null, tone: 'unmeasured', functions: [] };
}
