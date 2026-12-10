import * as fs from 'fs';
import * as path from 'path';

/**
 * The live state of a project's Code-XR analysis, as a host hands it to the
 * Code-XR MCP server of external agents (IDE O22 #524, VS Code #632). An
 * agent starts its MCP server once, often before the analysis exists; a
 * folder fixed on the command line would then read "no analysis" for the
 * whole chat. The host instead rewrites a small JSON file (atomically)
 * whenever an analysis opens, refreshes or closes, and the server reads it
 * on every call.
 *
 * Beside it, `<name>.functions.json` holds the per-function metrics a host
 * measures (data.json has per-file records only), for `get_functions`.
 *
 * Ported from the IDE's agents/tools/analysisState.ts; `targetRoot` is new
 * and optional, so the IDE's files still read.
 */

export type AnalysisRefreshState = 'settled' | 'pending' | 'paused';

export interface AnalysisLiveState {
    /** The static folder of the analysis (absolute), or null when none is open. */
    readonly analysisDir: string | null;
    /**
     * The analysed folder (absolute), when the host knows it. Paths in the
     * analysis are relative to it; when it is a sub-folder of the project the
     * server also accepts project-relative paths. Absent: derived from data.json.
     */
    readonly targetRoot?: string | null;
    readonly refreshState: AnalysisRefreshState;
    /** Moves by at least 1 per finished refresh of the analysis' data.json. */
    readonly revision: number;
    /** Whether the analysis follows changes on disk (off: data.json is not refreshed at all). */
    readonly following: boolean;
    /** When the host wrote this state (ISO 8601). */
    readonly updatedAt: string;
}

/** What a host knows of an analysis, before it is stamped and written. */
export type AnalysisSceneState = Omit<AnalysisLiveState, 'updatedAt'>;

/** The state written when a project has no analysis open. */
export const NO_SCENE_STATE: AnalysisSceneState = { analysisDir: null, refreshState: 'settled', revision: 0, following: true };

/** One function as `get_functions` reads it (the core's FunctionMetric). */
export interface FunctionRecord {
    readonly name: string;
    readonly lineStart: number;
    readonly lineEnd: number;
    /** Lines of code (NLOC). */
    readonly lineCount: number;
    readonly complexity: number;
    readonly parameters: number;
}

export interface FunctionFile {
    /** Relative to the project root, with forward slashes. */
    readonly path: string;
    readonly functions: readonly FunctionRecord[];
}

export interface FunctionsSnapshot {
    readonly updatedAt?: string;
    readonly files: readonly FunctionFile[];
}

const REFRESH_STATES: readonly string[] = ['settled', 'pending', 'paused'];
const MAX_STATE_BYTES = 64 * 1024;
const MAX_FUNCTIONS_BYTES = 64 * 1024 * 1024;

/** The functions file that goes with a state file. */
export function functionsFileOf(stateFile: string): string {
    return stateFile.replace(/(\.json)?$/i, '.functions.json');
}

function absoluteOrNull(value: unknown): string | null | undefined {
    if (value === null) {
        return null;
    }
    return typeof value === 'string' && path.isAbsolute(value) ? value : undefined;
}

/** A state file's contents, or null when it is not one (a hand-edited or foreign file reads as absent). */
export function parseLiveState(text: string): AnalysisLiveState | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object') {
        return null;
    }
    const record = value as Record<string, unknown>;
    const analysisDir = absoluteOrNull(record['analysisDir']);
    if (analysisDir === undefined) {
        return null;
    }
    const targetRoot = absoluteOrNull(record['targetRoot']);
    const refreshState = REFRESH_STATES.includes(String(record['refreshState'])) ? record['refreshState'] as AnalysisRefreshState : 'settled';
    const revision = Number.isFinite(record['revision']) ? record['revision'] as number : 0;
    const updatedAt = String(record['updatedAt'] ?? '');
    return {
        analysisDir,
        ...(targetRoot !== undefined ? { targetRoot } : {}),
        refreshState,
        revision,
        following: record['following'] !== false,
        updatedAt,
    };
}

/** The state file, or null when it is missing or not readable as one. */
export async function readLiveState(file: string): Promise<AnalysisLiveState | null> {
    try {
        const stat = await fs.promises.stat(file);
        if (stat.size > MAX_STATE_BYTES) {
            return null;
        }
        return parseLiveState(await fs.promises.readFile(file, 'utf8'));
    } catch {
        return null;
    }
}

/** Writes a state file atomically (temp file + rename), stamped now; the server may read it at any moment. */
export async function writeLiveState(file: string, state: AnalysisSceneState, now: Date = new Date()): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporary, `${JSON.stringify({ ...state, updatedAt: now.toISOString() }, null, 2)}\n`, 'utf8');
    await fs.promises.rename(temporary, file);
}

function isFunction(value: unknown): value is FunctionRecord {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record['name'] === 'string'
        && ['lineStart', 'lineEnd', 'lineCount', 'complexity', 'parameters'].every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]));
}

/** A functions snapshot from its JSON, keeping only well-formed entries; null when it is not one. */
export function parseFunctionsSnapshot(value: unknown): FunctionsSnapshot | null {
    if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>)['files'])) {
        return null;
    }
    const record = value as { files: unknown[]; updatedAt?: unknown };
    const files: FunctionFile[] = [];
    for (const file of record.files) {
        if (!file || typeof file !== 'object') {
            continue;
        }
        const entry = file as Record<string, unknown>;
        if (typeof entry['path'] !== 'string' || !Array.isArray(entry['functions'])) {
            continue;
        }
        files.push({ path: entry['path'].replace(/\\/g, '/'), functions: entry['functions'].filter(isFunction) });
    }
    return { files, ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}) };
}

export async function readFunctionsSnapshot(file: string): Promise<FunctionsSnapshot | null> {
    try {
        const stat = await fs.promises.stat(file);
        if (stat.size > MAX_FUNCTIONS_BYTES) {
            return null;
        }
        return parseFunctionsSnapshot(JSON.parse(await fs.promises.readFile(file, 'utf8')));
    } catch {
        return null;
    }
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** "14:02" today, "2026-12-04 14:02" on another day (local time). */
export function formatAnalysisTime(when: Date, now: Date): string {
    const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
    const sameDay = when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
    return sameDay ? time : `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${time}`;
}

/**
 * The line every answer starts with: how old the analysis is and whether a
 * refresh is on its way, so an agent knows when the numbers may lag its own
 * edits. `analysedAt` is data.json's modification time (the last analysis or
 * refresh); `state` is null when the host gave no state file.
 */
export function analysisPreamble(analysedAt: Date | null, state: AnalysisLiveState | null, now: Date = new Date()): string {
    const parts = [analysedAt ? `Code-XR analysis from ${formatAnalysisTime(analysedAt, now)}` : 'Code-XR analysis'];
    if (state) {
        if (!state.following) {
            parts.push('not following changes on disk (newer edits are not measured)');
        } else if (state.refreshState === 'pending') {
            parts.push('refresh pending');
        } else if (state.refreshState === 'paused') {
            parts.push('refresh paused while the scene shows another mode');
        } else {
            parts.push('up to date');
        }
    }
    return `[${parts.join('; ')}]`;
}

/** The warning for a file edited after the analysis measured it, or null when it is not newer. */
export function staleFileWarning(relativePath: string, modifiedAt: Date, analysedAt: Date, now: Date = new Date()): string | null {
    // A second of slack: file systems with coarse timestamps report a file written in the same instant as newer.
    if (modifiedAt.getTime() <= analysedAt.getTime() + 1000) {
        return null;
    }
    return `Warning: ${relativePath} changed at ${formatAnalysisTime(modifiedAt, now)}, after this analysis; its numbers may be out of date until the analysis refreshes.`;
}
