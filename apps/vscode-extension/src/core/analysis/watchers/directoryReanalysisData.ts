import * as fs from 'fs';
import * as path from 'path';

/**
 * One analyzed file as the Python backend writes it into data.json. Only the
 * fields this module reads are named; the rest of the record passes through.
 */
export interface AnalysisFileEntry {
    filePath?: string | null;
    file_path?: string | null;
    relativePath?: unknown;
    fileName?: unknown;
    status?: string;
    language?: string;
    totalLines?: number;
    codeLines?: number;
    commentLines?: number;
    blankLines?: number;
    functionCount?: number;
    classCount?: number;
    cyclomaticComplexityNumber?: number;
    maxComplexity?: number;
    [field: string]: unknown;
}

/** The XR data.json: a flat array of file entries. */
export type XRAnalysisData = AnalysisFileEntry[];

/** The LivePanel data.json: file entries plus a summary block. */
export interface LivePanelAnalysisData {
    files?: AnalysisFileEntry[];
    summary?: Record<string, unknown>;
    [field: string]: unknown;
}

interface LivePanelSummary {
    totalFiles: number;
    totalFilesAnalyzed: number;
    totalFilesNotAnalyzed: number;
    totalLines: number;
    totalLinesOfCode: number;
    totalComments: number;
    totalBlankLines: number;
    totalFunctions: number;
    totalClasses: number;
    averageComplexity: number;
    languages: Record<string, number>;
}

export function isXRDataFormat(data: unknown): data is XRAnalysisData {
    return Array.isArray(data);
}

export function normalizeAnalysisPath(pathValue: string | null | undefined): string | null {
    if (!pathValue || typeof pathValue !== 'string') {
        return null;
    }

    let normalized = pathValue.replace(/\\/g, '/');
    if (/^[A-Za-z]:/.test(normalized)) {
        normalized = normalized.slice(2);
    }

    while (normalized.includes('//')) {
        normalized = normalized.replace(/\/\//g, '/');
    }

    return normalized;
}

export function getAnalysisEntryPathCandidates(entry: AnalysisFileEntry | null | undefined): string[] {
    const candidates = new Set<string>();
    const filePath = normalizeAnalysisPath(entry?.filePath);
    const legacyPath = normalizeAnalysisPath(entry?.file_path);

    if (filePath) {
        candidates.add(filePath);
    }
    if (legacyPath) {
        candidates.add(legacyPath);
    }

    return Array.from(candidates);
}

export function matchesAnalysisEntryPath(entry: AnalysisFileEntry | null | undefined, targetPath: string): boolean {
    const normalizedTarget = normalizeAnalysisPath(targetPath);
    if (!normalizedTarget) {
        return false;
    }

    return getAnalysisEntryPathCandidates(entry).includes(normalizedTarget);
}

/** Takes the entries of these files out of `entries`, in place; one pass, whatever the number of files. */
function removeEntries(entries: AnalysisFileEntry[], targetPaths: Iterable<string>): boolean {
    const removed = new Set<string>();
    for (const targetPath of targetPaths) {
        const normalized = normalizeAnalysisPath(targetPath);
        if (normalized) {
            removed.add(normalized);
        }
    }
    const kept = entries.filter((entry) => !getAnalysisEntryPathCandidates(entry).some((candidate) => removed.has(candidate)));
    if (kept.length === entries.length) {
        return false;
    }
    replaceContents(entries, kept);
    renormalizeHeat(entries);
    return true;
}

function replaceContents(entries: AnalysisFileEntry[], next: readonly AnalysisFileEntry[]): void {
    entries.length = next.length;
    next.forEach((entry, index) => {
        entries[index] = entry;
    });
}

/** The order of a full analysis: by path, with the separator of this system (`sorted()` in the backend). */
function orderKey(entry: AnalysisFileEntry): string {
    return (getAnalysisEntryPathCandidates(entry)[0] ?? '').split('/').join(path.sep);
}

/**
 * Puts each new entry where a full analysis would: a file already there keeps
 * its place, a new one goes in by path. Appending moved the building (or the
 * row) of the saved file to the end on every save.
 */
function upsertEntries(entries: AnalysisFileEntry[], incoming: readonly AnalysisFileEntry[]): void {
    const byPath = new Map<string, AnalysisFileEntry>();
    const withoutPath: AnalysisFileEntry[] = [];
    for (const entry of incoming) {
        const key = getAnalysisEntryPathCandidates(entry)[0];
        if (key) {
            byPath.set(key, entry);
        } else {
            withoutPath.push(entry);
        }
    }

    const placed = new Set<string>();
    const kept: AnalysisFileEntry[] = [];
    for (const entry of entries) {
        const key = getAnalysisEntryPathCandidates(entry).find((candidate) => byPath.has(candidate));
        if (key === undefined) {
            kept.push(entry);
        } else if (!placed.has(key)) {
            placed.add(key);
            kept.push(byPath.get(key)!);
        }
    }

    const added = [...byPath].filter(([key]) => !placed.has(key))
        .map(([, entry]) => ({ key: orderKey(entry), entry }))
        .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
    const merged: AnalysisFileEntry[] = [];
    let next = 0;
    for (const entry of kept) {
        if (next < added.length) {
            const key = orderKey(entry);
            while (next < added.length && added[next].key < key) {
                merged.push(added[next++].entry);
            }
        }
        merged.push(entry);
    }
    replaceContents(entries, [...merged, ...added.slice(next).map(({ entry }) => entry), ...withoutPath]);
    renormalizeHeat(entries);
}

export function hasMatchingXRFile(data: XRAnalysisData, filePath: string): boolean {
    return data.some((entry) => matchesAnalysisEntryPath(entry, filePath));
}

export function hasMatchingLivePanelFile(data: LivePanelAnalysisData, filePath: string): boolean {
    if (!data.files || !Array.isArray(data.files)) {
        return false;
    }

    return data.files.some((entry) => matchesAnalysisEntryPath(entry, filePath));
}

export function removeDeletedFileFromXRFormat(data: XRAnalysisData, deletedPath: string): boolean {
    return removeDeletedFiles(data, [deletedPath]);
}

export function removeDeletedFileFromLivePanelFormat(data: LivePanelAnalysisData, deletedPath: string): boolean {
    return removeDeletedFiles(data, [deletedPath]);
}

/** Takes the entries of deleted files out of a data.json, in either layout. */
export function removeDeletedFiles(data: XRAnalysisData | LivePanelAnalysisData, deletedPaths: Iterable<string>): boolean {
    const entries = isXRDataFormat(data) ? data : data.files;
    return Array.isArray(entries) && removeEntries(entries, deletedPaths);
}

/**
 * `heat` is normalised against the hottest file of the analysis (backend
 * git_heat.py), so a re-analysis of only the changed files leaves it relative
 * to that subset: re-derive it from every entry's `recentCommits` (#383).
 */
export function renormalizeHeat(entries: AnalysisFileEntry[]): void {
    const tracked = entries.filter((entry) => typeof entry?.recentCommits === 'number');
    if (tracked.length === 0) {
        return;
    }
    const peak = tracked.reduce((highest, entry) => Math.max(highest, entry.recentCommits as number), 0);
    for (const entry of tracked) {
        entry.heat = peak > 0 ? Math.round((Math.max(0, entry.recentCommits as number) / peak) * 1000) / 1000 : 0;
    }
}

export function upsertXRFiles(data: XRAnalysisData, entries: AnalysisFileEntry[]): boolean {
    upsertEntries(data, entries);
    return entries.length > 0;
}

export function upsertLivePanelFiles(data: LivePanelAnalysisData, entries: AnalysisFileEntry[]): boolean {
    data.files ??= [];
    upsertEntries(data.files, entries);
    return entries.length > 0;
}

export function resolveTrackedSystemPath(rootPath: string, entry: AnalysisFileEntry | null | undefined): string | null {
    const relativePath = typeof entry?.relativePath === 'string' ? entry.relativePath.trim() : '';
    if (relativePath) {
        const systemRelativePath = relativePath.split('/').join(path.sep).split('\\').join(path.sep);
        return path.normalize(path.resolve(rootPath, systemRelativePath));
    }

    const fileName = typeof entry?.fileName === 'string' ? entry.fileName.trim() : '';
    if (fileName) {
        return path.normalize(path.resolve(rootPath, fileName));
    }

    const directCandidates = [entry?.filePath, entry?.file_path]
        .filter((value): value is string => typeof value === 'string' && value.length > 0);

    for (const candidate of directCandidates) {
        const normalizedCandidate = path.normalize(candidate);
        if (path.isAbsolute(normalizedCandidate) && fs.existsSync(normalizedCandidate)) {
            return normalizedCandidate;
        }
    }

    return null;
}

export function recalculateLivePanelSummary(data: LivePanelAnalysisData): void {
    if (!data.files || !Array.isArray(data.files)) {
        return;
    }

    const summary: LivePanelSummary = {
        totalFiles: data.files.length,
        totalFilesAnalyzed: 0,
        totalFilesNotAnalyzed: 0,
        totalLines: 0,
        totalLinesOfCode: 0,
        totalComments: 0,
        totalBlankLines: 0,
        totalFunctions: 0,
        totalClasses: 0,
        averageComplexity: 0,
        languages: {} as Record<string, number>,
    };

    let totalComplexity = 0;
    let filesWithComplexity = 0;

    for (const file of data.files) {
        if (file.status === 'success') {
            summary.totalFilesAnalyzed++;
            summary.totalLines += file.totalLines || 0;
            summary.totalLinesOfCode += file.codeLines || 0;
            summary.totalComments += file.commentLines || 0;
            summary.totalBlankLines += file.blankLines || 0;
            summary.totalFunctions += file.functionCount || 0;
            summary.totalClasses += file.classCount || 0;

            const complexity = file.cyclomaticComplexityNumber || file.maxComplexity || 0;
            if (complexity > 0) {
                totalComplexity += complexity;
                filesWithComplexity++;
            }

            const language = file.language || 'Unknown';
            summary.languages[language] = (summary.languages[language] || 0) + 1;
        } else {
            summary.totalFilesNotAnalyzed++;
        }
    }

    summary.averageComplexity = filesWithComplexity > 0
        ? Math.round((totalComplexity / filesWithComplexity) * 100) / 100
        : 0;

    data.summary = { ...data.summary, ...summary };
}

/**
 * #577: the backend's file re-analysis is given absolute paths only, so it
 * writes each entry's `relativePath` as the bare file name (`loans.py`). The
 * full analysis writes it relative to the analysed folder
 * (`backend/services/loans.py`), and that is the key every reader of
 * data.json uses (the scene's layout, the IDE's metric queries and a turn's
 * metric delta): an edited file seemed to move to the root, and its real path
 * to be removed. Re-derives it from the path that was analysed, as
 * `createEmptyFileEntry` does; `entries[i]` is the result for `files[i]`.
 */
export function withRootRelativePaths(entries: AnalysisFileEntry[], files: readonly string[], rootPath: string): AnalysisFileEntry[] {
    return entries.map((entry, index) => {
        const file = files[index];
        if (!entry || typeof entry !== 'object' || typeof file !== 'string') {
            return entry;
        }
        const relativePath = normalizeAnalysisPath(path.relative(rootPath, file));
        return relativePath ? { ...entry, relativePath } : entry;
    });
}

export function createEmptyFileEntry(filePath: string, rootPath?: string): AnalysisFileEntry {
    const fileName = path.basename(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const publicFilePath = normalizeAnalysisPath(filePath) ?? filePath;
    const relativePath = rootPath
        ? normalizeAnalysisPath(path.relative(rootPath, filePath)) ?? fileName
        : fileName;

    return {
        fileName,
        filePath: publicFilePath,
        relativePath,
        language: getLanguageFromExtension(extension),
        timestamp: new Date().toISOString(),
        status: 'empty',
        totalLines: 0,
        codeLines: 0,
        commentLines: 0,
        blankLines: 0,
        commentRatio: 0,
        codeRatio: 0,
        blankRatio: 0,
        classCount: 0,
        functionCount: 0,
        complexity: {
            averageComplexity: 0,
            maxComplexity: 0,
            functionCount: 0,
            highComplexityFunctions: 0,
            criticalComplexityFunctions: 0,
        },
        functions: [],
        classes: [],
        maxComplexity: 0,
        cyclomaticComplexityNumber: 0,
        cyclomaticComplexityDensity: 0,
        highComplexityFunctions: 0,
        criticalComplexityFunctions: 0,
        averageFunctionParameters: 0,
        maxFunctionParameters: 0,
        averageFunctionLines: 0,
        maxFunctionLines: 0,
        averageFunctionNestingDepth: 0,
        maxFunctionNestingDepth: 0,
        averageCognitiveComplexity: 0,
        maxCognitiveComplexity: 0,
        averageMaintainabilityIndex: 0,
        minMaintainabilityIndex: 0,
        totalHalsteadVolume: 0,
        totalHalsteadBugs: 0,
        fileSizeBytes: 0,
        recentCommits: 0,
        heat: 0,
        file_path: publicFilePath,
    };
}

function getLanguageFromExtension(extension: string): string {
    const languageMap: Record<string, string> = {
        '.js': 'JavaScript',
        '.ts': 'TypeScript',
        '.tsx': 'TypeScript',
        '.jsx': 'JavaScript',
        '.py': 'Python',
        '.java': 'Java',
        '.cpp': 'C++',
        '.c': 'C',
        '.cs': 'C#',
        '.go': 'Go',
        '.rs': 'Rust',
        '.dart': 'Dart',
        '.sh': 'Shell',
        '.bash': 'Shell',
        '.ps1': 'PowerShell',
        '.psm1': 'PowerShell',
        '.r': 'R',
        '.rb': 'Ruby',
        '.php': 'PHP',
        '.swift': 'Swift',
        '.kt': 'Kotlin',
        '.scala': 'Scala',
        '.vue': 'Vue',
        '.html': 'HTML',
        '.css': 'CSS',
        '.scss': 'SCSS',
        '.less': 'LESS',
    };

    return languageMap[extension] || 'Unknown';
}
