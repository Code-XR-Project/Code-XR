import * as fs from 'fs';
import * as path from 'path';
import type { CachedPayload } from './gitAnalysisSessionContext';
import type { ComparisonSource, HistoryDrillView, HistoryTarget } from './historicalComparisonModels';

/**
 * One file or folder of a Git analysis, in every version that the movie or
 * the comparison shows. A folder needs no new analysis: its files are rows
 * that each version already has. A file has its functions read in each one.
 */

type Row = Record<string, unknown>;

/** One version of the project: where it comes from and the rows of its whole target. */
export interface HistoryVersion {
    readonly source: ComparisonSource;
    readonly payload: CachedPayload;
}

export interface HistoryDrillRequest {
    readonly target: HistoryTarget;
    readonly view: Omit<HistoryDrillView, 'baseRevision'>;
    readonly signal: AbortSignal;
    readonly onProgress?: (completed: number, total: number) => void;
}

/** What moving inside a Git analysis needs from it (evolutionDrill.ts, comparisonDrill.ts). */
export interface HistoryDrillSource<Result> {
    /** The result for the whole target, or null while there is none. */
    whole(): Result | null;
    /** Goes back to the whole result as the current one. */
    showWhole(): Result | null;
    /** Whether some version has this file or folder. */
    hasTarget(target: HistoryTarget): boolean;
    /** The same analysis for one file or folder; rejects when the signal stops it. */
    drill(request: HistoryDrillRequest): Promise<Result>;
    /** Rows of the newest version, and in how many versions the target exists. */
    describe(result: Result): { rowCount: number; present: number; total: number };
}

/** What the services lend to it. */
export interface HistoryDrillWork {
    readonly staticRoot: string;
    readonly readFile: (source: ComparisonSource, relativePath: string) => Promise<CachedPayload>;
    /** Numbers shared with the whole results, so a page never takes one for another. */
    readonly nextRevision: () => number;
}

/** How many versions of a file are read at once, like the frames of a movie. */
const FILE_VERSION_WORKERS = 4;

/** Folder of the datasets, inside the one of the drill-down: an export leaves it out. */
export const HISTORY_DRILL_FOLDER = 'drilldown/history';
/** Datasets kept: the one on the table and the one before it, which a page may still be reading. */
const KEPT_DATASETS = 2;

/**
 * The rows of one folder, told from the folder down: `drillPath` starts at the
 * folder itself, so its city has the folder as its one top district. The scale
 * of every metric stays the one of the whole project.
 */
export function rowsUnderFolder(rows: readonly Row[], folder: string): Row[] {
    const prefix = `${folder}/`;
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    return rows.filter((row) => String(row.relativePath ?? '').startsWith(prefix)).map((row) => {
        const relativePath = String(row.relativePath).slice(prefix.length);
        return { ...row, relativePath, drillPath: `${name}/${relativePath}` };
    });
}

/**
 * From one version to the next a function is told by its name; `sameName`
 * counts, from 2, the ones of a file that repeat it. Its signature would do,
 * but a guest is not sent it (guestView.ts), and a card is for everyone.
 */
export function numberSameNamed(rows: readonly Row[]): Row[] {
    const seen = new Map<string, number>();
    return rows.map((row) => {
        const name = String(row.functionName ?? '');
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        return count > 1 ? { ...row, sameName: count } : row;
    });
}

/** Whether any version has this file or folder. */
export function historyHasTarget(versions: readonly HistoryVersion[], target: HistoryTarget): boolean {
    const isTarget = target.kind === 'file'
        ? (row: Row): boolean => row.relativePath === target.relativePath
        : (row: Row): boolean => String(row.relativePath ?? '').startsWith(`${target.relativePath}/`);
    return versions.some((version) => version.payload.payload.some(isTarget));
}

/** Every version cut down to the target, in the same order; one without it is `missingTarget`. */
export async function drillVersions(
    versions: readonly HistoryVersion[],
    request: HistoryDrillRequest,
    readFile: (source: ComparisonSource, relativePath: string) => Promise<CachedPayload>,
): Promise<HistoryVersion[]> {
    const { target } = request;
    if (target.kind === 'directory') {
        return versions.map(({ source, payload }) => {
            const rows = rowsUnderFolder(payload.payload, target.relativePath);
            return { source, payload: { payload: rows, missingTarget: rows.length === 0, warnings: payload.warnings } };
        });
    }
    const drilled = new Array<HistoryVersion>(versions.length);
    let next = 0;
    let completed = 0;
    request.onProgress?.(0, versions.length);
    const work = async (): Promise<void> => {
        while (next < versions.length && !request.signal.aborted) {
            const index = next;
            next += 1;
            const { source } = versions[index];
            const payload = await readFile(source, target.relativePath);
            drilled[index] = { source, payload: { ...payload, payload: numberSameNamed(payload.payload) } };
            completed += 1;
            request.onProgress?.(completed, versions.length);
        }
    };
    await Promise.all(Array.from({ length: Math.min(FILE_VERSION_WORKERS, versions.length) }, work));
    request.signal.throwIfAborted();
    return drilled;
}

/** `<staticRoot>/drilldown/history/<name>`, made again from nothing, and the URL it is served at. */
export async function makeDrillDatasetFolder(staticRoot: string, name: string): Promise<{ folder: string; url: string }> {
    const parent = path.join(staticRoot, ...HISTORY_DRILL_FOLDER.split('/'));
    const folder = path.join(parent, name);
    await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await fs.promises.mkdir(folder, { recursive: true });
    await dropOldDatasets(parent, name.replace(/\d+$/, ''));
    return { folder, url: `/${HISTORY_DRILL_FOLDER}/${name}` };
}

/** The datasets of one analysis are `<prefix><revision>`: the last ones stay. */
async function dropOldDatasets(parent: string, prefix: string): Promise<void> {
    const revisionOf = (name: string): number => Number(name.slice(prefix.length));
    const names = (await fs.promises.readdir(parent))
        .filter((name) => name.startsWith(prefix) && Number.isSafeInteger(revisionOf(name)))
        .sort((left, right) => revisionOf(right) - revisionOf(left));
    await Promise.all(names.slice(KEPT_DATASETS).map((name) =>
        fs.promises.rm(path.join(parent, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)));
}
