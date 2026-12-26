import * as fs from 'fs';
import * as path from 'path';
import { DrillFileCache } from './drillDownFileCache';
import type { FileCacheIo, FreshnessReport, SeedEntry } from './drillDownFileCache';
import { isDirectoryRows, normalizeBabiaPath } from './drillDownDataset';
import type { DrillTargetKind } from './drillDownModels';

/**
 * What the drill-down needs from the analysis backend. Folder datasets are
 * assembled file by file, so only files without a current result are sent
 * to Python (the same per-file summaries the incremental re-analysis uses).
 */
export interface DrillAnalyzer {
    /** The files the analysis of a folder watches: style sheets and others that it does not measure too. */
    listFolderFiles(folderAbsolutePath: string, deep: boolean): Promise<string[]>;
    /** Whether the analysis of a folder has this file: its own file policy. */
    measures(absolutePath: string): boolean;
    /** Per-file summary rows (the directory analysis' row shape) for these files. */
    analyzeFiles(absolutePaths: readonly string[], signal: AbortSignal): Promise<unknown[]>;
    /** Writes in these rows the heat of each one against the hottest of them. */
    scaleHeat(rows: unknown[]): void;
    /** Function rows of one file (the file analysis). */
    analyzeFunctions(absolutePath: string, signal: AbortSignal): Promise<unknown[]>;
    /** Stat and SHA-256 of a file, for the cache. */
    readonly io: FileCacheIo;
}

/** What the session already knows: its rows and the hashes they were computed from. */
export interface DrillSessionSeed {
    readonly rows: readonly unknown[];
    readonly hashes: ReadonlyArray<{ filePath: string; hash: string; size?: number; mtimeMs?: number }>;
    /** Saved files whose new hash is known and whose rows are still the old ones: their re-analysis has not ended. */
    readonly outdated?: Iterable<string>;
}

/** A dataset ready to draw. */
export interface DrillDataset {
    readonly rows: unknown[];
    readonly source: 'cache' | 'analysis';
    readonly analyzed: number;
    readonly reused: number;
    /** The source files of the folder, when it has more than one analysis takes. */
    readonly found?: number;
}

export interface DrillDatasetBuilderOptions {
    readonly analyzer: DrillAnalyzer;
    readonly readSessionSeed?: () => DrillSessionSeed | null;
    /** Folder analyses walk sub-folders (the session's own depth). */
    readonly deep: boolean;
    readonly batchSize: number;
    readonly caseInsensitive: boolean;
    /** The server's static root; datasets go to `<staticRoot>/drilldown/`. */
    readonly staticRoot: string;
}

const DATASET_FOLDER = 'drilldown';

/** The most files one analysis draws: MAX_ANALYZED_FILES in the backend's directory_scan_utils.py. */
const MAX_FOLDER_FILES = 5000;

const byText = (left: string, right: string): number => (left < right ? -1 : Number(left > right));

/** The order in which the analysis of a folder reads it, which says what stays out at the limit: the files of a folder, then its subfolders. */
function inReadingOrder(files: readonly string[]): string[] {
    const folders = new Map(files.map((file) => [path.dirname(file), path.dirname(file).split(path.sep)]));
    const compareFolders = (left: readonly string[], right: readonly string[]): number => {
        const at = left.findIndex((name, index) => name !== right[index]);
        return at < 0 || at >= right.length ? left.length - right.length : byText(left[at], right[at]);
    };
    return [...files].sort((left, right) => {
        const [leftFolder, rightFolder] = [path.dirname(left), path.dirname(right)];
        return leftFolder === rightFolder ? byText(left, right) : compareFolders(folders.get(leftFolder) ?? [], folders.get(rightFolder) ?? []);
    });
}

/**
 * The rows of a drilled target (#334), analysing only what the caches
 * cannot answer: files with no result yet, or whose content hash changed.
 */
export class DrillDatasetBuilder {
    private readonly options: DrillDatasetBuilderOptions;
    /** Directory-analysis row of each file, by content hash. */
    private readonly fileRows: DrillFileCache<unknown>;
    /** Function rows of each file analysed on its own, by content hash. */
    private readonly functionRows: DrillFileCache<unknown[]>;
    private seeded = false;
    /** The files in the rows of the session: a save may bring one in that a new analysis leaves out. */
    private sessionFiles: ReadonlySet<string> = new Set();
    /** Of its hottest file: the heat of a folder is on the scale of the city it was opened from. */
    private sessionPeak = 0;
    private datasetRevision = 0;
    /** The datasets a page may be reading, the one on the table last. */
    private readonly served: string[] = [];

    constructor(options: DrillDatasetBuilderOptions) {
        this.options = options;
        this.fileRows = new DrillFileCache<unknown>(options.analyzer.io, { caseInsensitive: options.caseInsensitive });
        this.functionRows = new DrillFileCache<unknown[]>(options.analyzer.io, { caseInsensitive: options.caseInsensitive, maxEntries: 200 });
    }

    /** The session re-analysed: its rows and hashes are read again before the next jump. */
    public invalidateSeed(): void {
        this.seeded = false;
    }

    public clear(): void {
        this.fileRows.clear();
        this.functionRows.clear();
    }

    public async compute(absolutePath: string, kind: DrillTargetKind, signal: AbortSignal): Promise<DrillDataset> {
        this.seedFromSession();
        return kind === 'file'
            ? this.computeFile(absolutePath, signal)
            : this.computeFolder(absolutePath, signal);
    }

    /**
     * Writes a dataset under the static root and returns its URL, or null when
     * nobody waits for it any more once it is on disk (`isWanted`).
     */
    public async write(rows: unknown[], isWanted: () => boolean = () => true): Promise<string | null> {
        const folder = path.join(this.options.staticRoot, DATASET_FOLDER);
        const remove = (name: string): Promise<void> => fs.promises.rm(path.join(folder, name), { force: true }).catch(() => undefined);
        const name = `drill-${++this.datasetRevision}.json`;
        await fs.promises.mkdir(folder, { recursive: true });
        await fs.promises.writeFile(path.join(folder, name), JSON.stringify(rows), 'utf8');
        if (!isWanted()) {
            await remove(name);
            return null;
        }
        // Keep the previous dataset: a peer may still be fetching it.
        this.served.push(name);
        if (this.served.length > 2) {
            void remove(this.served.shift() as string);
        }
        return `/${DATASET_FOLDER}/${name}`;
    }

    private async computeFile(absolutePath: string, signal: AbortSignal): Promise<DrillDataset> {
        const report = await this.functionRows.check([absolutePath]);
        const cached = report.reused.get(absolutePath) as unknown[] | undefined;
        if (cached) {
            return { rows: cached, source: 'cache', analyzed: 0, reused: 1 };
        }
        const marks = await this.functionRows.mark([absolutePath]);
        const rows = await this.options.analyzer.analyzeFunctions(absolutePath, signal);
        if (!Array.isArray(rows)) {
            throw new Error('The analysis returned no rows.');
        }
        await this.functionRows.store([{ filePath: absolutePath, value: rows }], marks);
        return { rows, source: 'analysis', analyzed: 1, reused: 0 };
    }

    private async computeFolder(absolutePath: string, signal: AbortSignal): Promise<DrillDataset> {
        const watched = await this.options.analyzer.listFolderFiles(absolutePath, this.options.deep);
        const sources = watched.filter((file) => this.options.analyzer.measures(file) || this.sessionFiles.has(this.fileRows.keyOf(file)));
        const cut = sources.length > MAX_FOLDER_FILES;
        // By path, as the rows of an analysis are.
        const files = (cut ? inReadingOrder(sources).slice(0, MAX_FOLDER_FILES) : sources).sort(byText);
        const report = await this.fileRows.check(files);
        const fresh = await this.analyzeStale(report.stale, signal);
        const rows = assembleFolderRows(absolutePath, files, fresh, report);
        // Each batch comes with a heat of its own scale.
        this.options.analyzer.scaleHeat([...rows, { recentCommits: this.sessionPeak }]);
        return {
            rows,
            source: report.stale.length ? 'analysis' : 'cache',
            analyzed: report.stale.length,
            reused: report.reused.size,
            ...(cut ? { found: sources.length } : {}),
        };
    }

    /** Sends the stale files to Python in batches and caches each result by hash. */
    private async analyzeStale(stale: readonly string[], signal: AbortSignal): Promise<Map<string, unknown>> {
        const fresh = new Map<string, unknown>();
        const batchSize = Math.max(1, this.options.batchSize);
        for (let index = 0; index < stale.length; index += batchSize) {
            if (signal.aborted) {
                throw new Error('Superseded by a newer request.');
            }
            const batch = stale.slice(index, index + batchSize);
            const marks = await this.fileRows.mark(batch);
            const rows = await this.options.analyzer.analyzeFiles(batch, signal);
            const byKey = new Map<string, unknown>();
            for (const row of Array.isArray(rows) ? rows : []) {
                const filePath = rowFilePath(row);
                if (filePath) {
                    byKey.set(this.fileRows.keyOf(filePath), row);
                }
            }
            const results: Array<{ filePath: string; value: unknown }> = [];
            for (const file of batch) {
                const row = byKey.get(this.fileRows.keyOf(file));
                if (row) {
                    fresh.set(file, row);
                    results.push({ filePath: file, value: row });
                }
            }
            await this.fileRows.store(results, marks);
        }
        return fresh;
    }

    /**
     * Seeds the file cache with the rows the table already has: every file of
     * a directory session's analysis, with the hash the session tracks for it.
     * Read again after each re-analysis, so a saved file is never served stale.
     */
    private seedFromSession(): void {
        if (this.seeded) {
            return;
        }
        this.seeded = true;
        const seed = this.options.readSessionSeed?.();
        if (seed && Array.isArray(seed.rows) && isDirectoryRows(seed.rows)) {
            this.sessionFiles = new Set(seed.rows.map((row) => this.fileRows.keyOf(rowFilePath(row) ?? '')));
            this.sessionPeak = seed.rows.reduce<number>((peak, row) => Math.max(peak, Number((row as { recentCommits?: unknown } | null)?.recentCommits) || 0), 0);
            this.fileRows.seed(this.seedEntries(seed));
        }
    }

    /** Without the saved files: the old row under the new hash would be taken for current from then on. */
    private currentRows(seed: DrillSessionSeed): readonly unknown[] {
        const outdated = new Set(Array.from(seed.outdated ?? [], (filePath) => this.fileRows.keyOf(filePath)));
        return outdated.size ? seed.rows.filter((row) => !outdated.has(this.fileRows.keyOf(rowFilePath(row) ?? ''))) : seed.rows;
    }

    private seedEntries(seed: DrillSessionSeed): Array<SeedEntry<unknown>> {
        const hashes = new Map<string, { hash: string; size?: number; mtimeMs?: number }>();
        for (const entry of seed.hashes ?? []) {
            if (entry?.filePath && entry.hash) {
                hashes.set(this.fileRows.keyOf(entry.filePath), entry);
            }
        }
        const entries: Array<SeedEntry<unknown>> = [];
        for (const row of this.currentRows(seed)) {
            const filePath = rowFilePath(row);
            if (filePath) {
                const known = hashes.get(this.fileRows.keyOf(filePath));
                entries.push({ filePath, value: row, hash: known?.hash ?? null, size: known?.size ?? null, mtimeMs: known?.mtimeMs ?? null });
            }
        }
        return entries;
    }
}

/** The folder's rows in file order, `relativePath` re-rooted at the folder as its own analysis writes it, plus `drillPath` (the tree path). */
function assembleFolderRows(
    folderAbsolutePath: string,
    files: readonly string[],
    fresh: ReadonlyMap<string, unknown>,
    report: FreshnessReport,
): unknown[] {
    const folderKey = normalizeBabiaPath(folderAbsolutePath);
    const prefix = folderKey === '/' ? '/' : `${folderKey}/`;
    const folderName = folderKey.slice(folderKey.lastIndexOf('/') + 1) || 'root';
    const rows: unknown[] = [];
    for (const file of files) {
        const row = fresh.get(file) ?? report.reused.get(file);
        if (!row || typeof row !== 'object') {
            continue;
        }
        const normalized = normalizeBabiaPath(rowFilePath(row) || file);
        const relativePath = normalized.toLowerCase().startsWith(prefix.toLowerCase())
            ? normalized.slice(prefix.length)
            : normalized;
        // The tree path of the drilled city: the folder itself is its one top
        // district, so files at the folder's top level still stand in a district.
        rows.push({ ...(row as Record<string, unknown>), relativePath, drillPath: `${folderName}/${relativePath}` });
    }
    return rows;
}

/** A row's file path (directory rows carry `filePath`; legacy ones `file_path`). */
export function rowFilePath(row: unknown): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    const record = row as Record<string, unknown>;
    const value = typeof record.filePath === 'string' ? record.filePath : record.file_path;
    return typeof value === 'string' && value ? value : null;
}
