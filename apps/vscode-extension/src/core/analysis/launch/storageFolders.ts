/**
 * Where each launch kind keeps its generated files in workspace storage.
 *
 * One table read by the launchers (where to write) and by startup cleanup
 * (what to sweep). Cleanup used to sweep `storage/analysis`, a folder nothing
 * writes, so the real folders grew without bound (LAUNCHER-14).
 *
 * Deliberately pure, with zero imports.
 */
export const ANALYSIS_STORAGE_FOLDERS = Object.freeze({
    file: 'fileAnalysis',
    directory: 'directoryAnalysis',
    visualizeDOM: 'visualizeDOMAnalysis',
});

/** An old root nothing writes any more; still swept so it disappears. */
export const LEGACY_ANALYSIS_STORAGE_FOLDER = 'analysis';

/**
 * Per-session historical comparison snapshots (`<root>/<session>/snapshots`).
 * Not a launcher folder, but a crash or kill leaves it behind just the same,
 * so startup cleanup sweeps it too (HIST-8).
 */
export const HISTORICAL_COMPARISON_STORAGE_FOLDER = 'historical-comparisons';

/** Per-session caches of the other modes (`<root>/<session>/...`), left behind the same way. */
export const DEPENDENCY_GRAPH_STORAGE_FOLDER = 'dependency-graphs';
export const PROJECT_EVOLUTION_STORAGE_FOLDER = 'project-evolution';
export const GIT_EXPORT_STORAGE_FOLDER = 'export-git';

/** Every root startup cleanup sweeps, and closing an analysis empties of its own files. */
export function getSweptStorageFolders(): string[] {
    return [
        ...Object.values(ANALYSIS_STORAGE_FOLDERS),
        LEGACY_ANALYSIS_STORAGE_FOLDER,
        HISTORICAL_COMPARISON_STORAGE_FOLDER,
        DEPENDENCY_GRAPH_STORAGE_FOLDER,
        PROJECT_EVOLUTION_STORAGE_FOLDER,
        GIT_EXPORT_STORAGE_FOLDER,
    ];
}
