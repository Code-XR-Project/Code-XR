import type { EvolutionAnomaly } from './evolutionAnomalies';

export type AnalysisTableMode =
    | 'selection'
    | 'single'
    | 'historical-compare'
    | 'project-evolution'
    | 'dependency-graph'
    | 'agent-flow'
    | 'drill-down'
    | 'forecast'
    | 'futures';

export type GitReferenceType = 'branch' | 'tag' | 'commit';
export type GitRevisionType = 'working-copy' | 'branch' | 'tag' | 'commit' | 'merge';
export type GitAnalysisExclusionCode =
    | 'target-missing'
    | 'no-analyzable-content'
    | 'invalid-payload'
    | 'analysis-failed'
    | 'limit-exceeded';

export interface GitAnalysisExclusion {
    /** Source id; kept as `id` for backwards compatibility with skippedRevisions. */
    id: string;
    label: string;
    commitSha?: string;
    code: GitAnalysisExclusionCode;
    stage: 'index' | 'analysis';
    reason: string;
}

export interface GitAnalysisEligibility {
    scannedSourceCount: number;
    usableSourceCount: number;
    excludedSources: GitAnalysisExclusion[];
}

export type ComparisonSource =
    | {
        id: 'working-copy';
        kind: 'workingCopy';
        label: string;
        activeBranch: string | null;
        dirty: boolean;
        live: true;
        revisionType: GitRevisionType;
    }
    | {
        id: string;
        kind: 'gitRef';
        refType: GitReferenceType;
        refName: string;
        commitSha: string;
        label: string;
        description?: string;
        /** Committer date (YYYY-MM-DD) of the ref's target commit, if known. */
        date?: string;
        /**
         * Committer time (Unix epoch seconds) of the ref's target commit.
         * `date` is day-granular, so same-day refs are indistinguishable by
         * it; ordering and range membership need this precise key.
         */
        timestamp?: number;
        live: false;
        revisionType: GitRevisionType;
        parentCount: number;
    };

export interface HistoricalComparisonRequest {
    leftSourceId: string;
    rightSourceId: string;
}

export interface ComparisonDataset {
    source: ComparisonSource;
    url: string;
    itemCount: number;
    missingTarget: boolean;
    warnings: string[];
}

export interface ComparisonMetricDelta {
    metric: string;
    left: number;
    right: number;
    delta: number;
}

export interface ComparisonDeltaSummary {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
    metrics: ComparisonMetricDelta[];
}

export interface HistoricalComparisonResult {
    revision?: number;
    mode: 'historical-compare';
    left: ComparisonDataset;
    right: ComparisonDataset;
    delta: ComparisonDeltaSummary;
    generatedAt: string;
    /** Set while the comparison shows one file or folder of its target. */
    drill?: HistoryDrillView;
}

export interface HistoricalComparisonReferences {
    repositoryRoot: string;
    targetRelativePath: string;
    workingTreeDirty: boolean;
    activeBranch: string | null;
    sources: ComparisonSource[];
    pageSize: number;
    activeRequest?: HistoricalComparisonRequest | null;
    eligibility?: GitAnalysisEligibility;
    /**
     * The job running (or last run) for this mode, so a client that joins
     * mid-job shows the same state as everyone else (S6).
     */
    job?: AnalysisJobSnapshot | null;
    /**
     * The repository is a partial clone (`--filter`): revisions whose files
     * were never downloaded cannot be compared, and CodeXR does not fetch
     * them. `notice` says so before anyone picks one (EVO-10).
     */
    partialClone?: boolean;
    notice?: string | null;
}

/** What the room sees of a long analysis job (JobRunner's JobStatus). */
export interface AnalysisJobSnapshot {
    id: string;
    state: 'queued' | 'running' | 'cancelled' | 'failed' | 'done';
    startedAt: string;
    endedAt?: string;
    error?: string;
}

export interface HistoricalComparisonProgress {
    /** `cancelled`: the job was stopped by a user (LivePanel Cancel, mode leave). */
    state: 'idle' | 'analyzing' | 'ready' | 'error' | 'cancelled';
    message: string;
    revision?: number;
    /** The job this progress belongs to. */
    jobId?: string;
}

/**
 * What `GET /api/historical/status` answers (HIST-13): the state of the
 * comparison job, so a LivePanel that loaded late or lost its SSE stream can
 * catch up instead of waiting on an event it missed.
 */
export interface HistoricalComparisonStatus {
    /** idle: nothing running (never ran, or the last job was cancelled); running; done; error. */
    state: 'idle' | 'running' | 'done' | 'error';
    /** The current job's id, or the last one's once it ended. */
    jobId: string | null;
    /** The revision of the last successful comparison (still on screen after a cancel), or null. */
    revision: number | null;
    /** The sentence to show for `error`; null otherwise. */
    message: string | null;
}

export interface ProjectEvolutionRequest {
    mode: 'auto' | 'range' | 'manual';
    startSourceId?: string;
    endSourceId?: string;
    sourceIds?: string[];
    maxFrames?: number;
}

export interface ProjectEvolutionFrame {
    index: number;
    source: ComparisonSource;
    label: string;
    date: string;
    url: string;
    itemCount: number;
    missingTarget: boolean;
    warnings: string[];
}

export interface ProjectEvolutionResult {
    revision: number;
    mode: 'project-evolution';
    frames: ProjectEvolutionFrame[];
    generatedAt: string;
    manifestUrl: string;
    /**
     * Gone since 1.2.1: frames are loaded by their own immutable `url`
     * (EVO-5). Kept optional so a movie exported by 1.2.0 still parses.
     */
    bridgeUrl?: string;
    excludedSources: GitAnalysisExclusion[];
    /**
     * Unusual transitions between frames (#622), computed once on the host
     * when the movie is written. Optional: movies from older versions have none.
     */
    anomalies?: EvolutionAnomaly[];
    /** Set while the movie shows one file or folder of its target. */
    drill?: HistoryDrillView;
}

export interface ProjectEvolutionReferences extends Omit<HistoricalComparisonReferences, 'activeRequest'> {
    activeRequest: ProjectEvolutionRequest | null;
    suggestedSourceIds: string[];
    maxFrames: number;
}

export interface ProjectEvolutionProgress {
    state: 'idle' | 'analyzing' | 'ready' | 'error';
    message: string;
    revision?: number;
    frameIndex?: number;
    frameCount?: number;
    /**
     * Revisions finished so far (analyzed or discarded) out of `frameCount`.
     * Only ever grows and reaches `frameCount`, unlike `frameIndex`, which
     * names whichever of the parallel workers spoke last (EVO-14).
     */
    completed?: number;
    /** The job this progress belongs to. */
    jobId?: string;
}

/**
 * Rebuild a file path exactly as the normal analysis publishes it for the
 * ORIGINAL analyzed target (Python's normalize_path_for_babia: forward
 * slashes, no drive letter). Evolution and historical analyses run in
 * per-commit temp copies, so their raw paths would paint a different boats
 * tree per frame; anchoring the path to the original target keeps the
 * quarters identical to the normal analysis of the same directory.
 */
export function buildBabiaStyleFilePath(originalTargetPath: string, relativePath: string): string {
    let prefix = String(originalTargetPath || '').replace(/\\/g, '/');
    if (/^[a-zA-Z]:/.test(prefix)) {
        prefix = prefix.slice(2);
    }
    prefix = prefix.replace(/\/+/g, '/').replace(/\/+$/, '');
    const suffix = String(relativePath || '').replace(/^\/+/, '');
    return `${prefix}/${suffix}`.replace(/\/+/g, '/');
}

/** One file or folder inside the analysed folder: relative, with forward slashes. */
export interface HistoryTarget {
    readonly kind: 'directory' | 'file';
    readonly relativePath: string;
}

/**
 * What the result of a Git analysis says when it shows one file or folder of
 * the movie or the comparison instead of its whole target (historyDrill.ts).
 */
export interface HistoryDrillView extends HistoryTarget {
    /** Path field the city's tree splits: 'drillPath' for a folder, 'treePath' for a file. */
    readonly treeField: string;
    /** Revision of the whole movie or comparison this one comes from. */
    readonly baseRevision: number;
    /** The controller's charts and fields for the functions of a file; null for a folder. */
    readonly controllerSchema: object | null;
}
