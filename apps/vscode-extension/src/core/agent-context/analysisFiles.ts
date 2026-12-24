import * as fs from 'fs';
import * as path from 'path';
import { normalize } from '../artefacts/readings';
import type { ArchitectureSmellsReport } from '../dependencies/architectureSmells';
import type { ForecastDataset } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';

/**
 * The files a Code-XR analysis writes into its static folder, read for the
 * agent queries (#632). Every reader is read-only and bounded:
 * - `data.json`: one metrics record per analysed file (always there);
 * - `dependency-graph.json`: the project graph, with `architectureSmells` (#624);
 * - `forecast/forecast.json`: the last Code Forecast (#618), written when the
 *   person opens the Forecast mode;
 * - `evolution/revision-N/`: the last project-evolution movie, its manifest
 *   carrying the detected `anomalies` (#622).
 */

export interface FileMetrics {
    readonly relativePath: string;
    readonly language?: string;
    readonly [metric: string]: unknown;
}

const MAX_JSON_BYTES = 64 * 1024 * 1024;

export const NO_ANALYSIS = 'No Code-XR analysis is open for this project. Ask the person to run a Code-XR XR analysis of the project folder first (in VS Code: the Code-XR view, "Analyze Project"); agents cannot start one.';
export const NO_GRAPH = 'The dependency graph is not ready yet: Code-XR computes it in the background once the analysis opens (opening the Dependency graph mode in the XR scene also does). Try again in a moment.';
export const NO_EVOLUTION = 'The project-evolution movie is not ready yet: Code-XR makes one in the background shortly after the analysis opens, in a Git repository (running Project evolution in the XR scene also does). Try again later.';
export const NO_FORECAST = 'No Code Forecast yet: it learns from the Git history when the person opens the Forecast mode in the XR scene (it is not computed in the background). Ask them to open it once.';

export async function readJson(file: string): Promise<unknown> {
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_JSON_BYTES) {
        throw new Error(`${path.basename(file)} is too large to read.`);
    }
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown;
}

export function inScope(file: string, scope: string): boolean {
    return !scope || file === scope || file.startsWith(`${scope}/`);
}

export function recordsOf(data: unknown): FileMetrics[] {
    return Array.isArray(data)
        ? data.filter((item): item is FileMetrics => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>)['relativePath'] === 'string')
            .map((item) => ({ ...item, relativePath: normalize(item.relativePath) }))
        : [];
}

/** The metric records of the analysis in `root`; a missing or unreadable data.json reads as "no analysis". */
export async function readMetrics(root: string): Promise<FileMetrics[]> {
    try {
        return recordsOf(await readJson(path.join(root, 'data.json')));
    } catch {
        throw new Error(NO_ANALYSIS);
    }
}

/**
 * The analysed folder (absolute), from data.json's records: a record's
 * `filePath` is absolute and ends with its `relativePath`. Null when no
 * record says (a moved or exported analysis).
 */
export function analysedFolderOf(records: readonly FileMetrics[]): string | null {
    for (const record of records.slice(0, 20)) {
        const filePath = typeof record['filePath'] === 'string' ? record['filePath'].replace(/\\/g, '/') : '';
        if (path.isAbsolute(filePath) && filePath.endsWith(`/${record.relativePath}`)) {
            return filePath.slice(0, -record.relativePath.length - 1) || '/';
        }
    }
    return null;
}

export interface GraphNode {
    readonly id: string;
    readonly kind?: string;
    readonly relativePath?: string;
    readonly label?: string;
    readonly external?: boolean;
    readonly metrics?: Record<string, number | string>;
}
export interface GraphEdge { readonly source: string; readonly target: string; readonly kind?: string; readonly occurrences?: number }
export interface DependencyGraph {
    readonly nodes: readonly GraphNode[];
    readonly edges: readonly GraphEdge[];
    readonly architectureSmells?: ArchitectureSmellsReport;
}

export function graphOf(value: unknown): DependencyGraph {
    const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const smells = record['architectureSmells'];
    return {
        nodes: Array.isArray(record['nodes']) ? record['nodes'] as GraphNode[] : [],
        edges: Array.isArray(record['edges']) ? record['edges'] as GraphEdge[] : [],
        ...(smells && typeof smells === 'object' && Array.isArray((smells as Record<string, unknown>)['smells']) ? { architectureSmells: smells as ArchitectureSmellsReport } : {}),
    };
}

/** The dependency graph of the analysis, or null while it is not written. */
export async function readDependencyGraph(root: string): Promise<DependencyGraph | null> {
    try {
        return graphOf(await readJson(path.join(root, 'dependency-graph.json')));
    } catch {
        return null;
    }
}

/** The last forecast, or null when none was computed (or the file is not one). */
export async function readForecast(root: string): Promise<ForecastDataset | null> {
    try {
        const value = await readJson(path.join(root, 'forecast', 'forecast.json')) as Partial<ForecastDataset> | null;
        return value && value.schemaVersion === 1 && Array.isArray(value.files) ? value as ForecastDataset : null;
    } catch {
        return null;
    }
}

export interface EvolutionFrame {
    readonly label?: string;
    readonly date?: string;
    readonly url?: string;
    readonly source?: { readonly commitSha?: string; readonly description?: string; readonly timestamp?: number };
}

export interface EvolutionMovie {
    readonly revision: number;
    readonly frames: readonly EvolutionFrame[];
    readonly anomalies: readonly EvolutionAnomaly[];
}

/** The last movie's number (the highest `revision-N`), or null. */
async function latestEvolutionRevision(root: string): Promise<number | null> {
    try {
        const revisions = (await fs.promises.readdir(path.join(root, 'evolution')))
            .map((name) => /^revision-(\d+)$/.exec(name)?.[1])
            .filter((value): value is string => !!value)
            .map(Number);
        return revisions.length > 0 ? Math.max(...revisions) : null;
    } catch {
        return null;
    }
}

function evolutionManifestFile(root: string, revision: number): string {
    return path.join(root, 'evolution', `revision-${revision}`, 'manifest.json');
}

/** Where the last movie's manifest is, or null when there is no movie. */
export async function latestEvolutionManifestFile(root: string): Promise<string | null> {
    const revision = await latestEvolutionRevision(root);
    return revision === null ? null : evolutionManifestFile(root, revision);
}

/** The manifest of the last project-evolution movie under `root`, or null. */
export async function readEvolutionManifest(root: string): Promise<EvolutionMovie | null> {
    const revision = await latestEvolutionRevision(root);
    if (revision === null) {
        return null;
    }
    try {
        const manifest = await readJson(evolutionManifestFile(root, revision)) as { frames?: unknown; anomalies?: unknown };
        return {
            revision,
            frames: Array.isArray(manifest.frames) ? manifest.frames as EvolutionFrame[] : [],
            anomalies: Array.isArray(manifest.anomalies) ? manifest.anomalies as EvolutionAnomaly[] : [],
        };
    } catch {
        return null;
    }
}

/** What the risk, the briefing and the story of a file join; a part is null while the analysis does not have it. */
export interface AnalysisArtefacts {
    readonly records: readonly FileMetrics[];
    readonly forecast: ForecastDataset | null;
    readonly graph: DependencyGraph | null;
    readonly movie: EvolutionMovie | null;
}

/** Reads them all at once; rejects like `readMetrics` when there is no analysis. */
export async function readAnalysisArtefacts(root: string): Promise<AnalysisArtefacts> {
    const [records, forecast, graph, movie] = await Promise.all([
        readMetrics(root), readForecast(root), readDependencyGraph(root), readEvolutionManifest(root),
    ]);
    return { records, forecast, graph, movie };
}

/** The frames of the last movie with their records, oldest first. */
export async function readEvolution(root: string): Promise<{ frame: EvolutionFrame; records: FileMetrics[] }[] | null> {
    const movie = await readEvolutionManifest(root);
    if (!movie) {
        return null;
    }
    const out: { frame: EvolutionFrame; records: FileMetrics[] }[] = [];
    for (const [index, frame] of movie.frames.entries()) {
        const name = path.basename(frame.url ?? `data${index + 1}.json`);
        if (!/^data\d+\.json$/.test(name)) {
            continue;
        }
        out.push({ frame, records: recordsOf(await readJson(path.join(root, 'evolution', `revision-${movie.revision}`, name))) });
    }
    return out;
}

/** A frame's "when": its date and commit label ("2026-12-02 7b78325"). */
export function frameWhen(frame: EvolutionFrame | undefined): string {
    return [frame?.date, frame?.label].filter(Boolean).join(' ') || '?';
}
