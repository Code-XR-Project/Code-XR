import type { FunctionMetric } from '../metrics/functionMetrics';
import { MAX_MEASURED_BYTES, textAtRevision } from '../metrics/branchMetricsCompare';
import { runOnFileVersions, type FileSetMetricsRunner } from '../metrics/fileVersionMeasure';
import { AFTER_DIR, BEFORE_DIR, sideFunctions, type FileVersions } from '../metrics/fileVersionMetrics';
import { computeArchitectureSmells, type ArchitectureSmellsInput } from '../dependencies/architectureSmells';
import { countLines, measurementNeeds, type ChangedFileMetrics, type CommitMetrics, type FileSide } from './metricTrigger';
import type { AutomationTrigger } from './automations';

/** Runs git in a folder (no shell); rejects when git fails. The IDE passes its `runGit`, the extension `execFile`. */
export type GitRun = (cwd: string, args: readonly string[]) => Promise<{ readonly stdout: string }>;

/**
 * #950 (M10): what a commit did to the metrics the automations watch, shared
 * by the Code-XR IDE and the VS Code extension (Node only). Both sides of every file the commit changed are read from git (never
 * the working tree, which may hold edits that are not committed) and measured
 * with one run of the backend's functions mode (fileVersionMeasure.ts); lines are counted from the same text. The dependency
 * cycles come from the backend's dependencies mode over the folder after the
 * commit, compared with the cycles the last measurement found (kept with the
 * project's automations), since the graph of an old commit would mean
 * checking it out.
 */

/** Files of one commit that are measured; a bigger commit is summarised by the analysis instead. */
export const MAX_MEASURED_FILES = 40;

export interface CommitMeasureDeps {
    readonly git: GitRun;
    /** The backend's functions mode on a set of files (the IDE's `PythonEnvironmentService`, the extension's `ExecutePython`). */
    readonly measureFiles: FileSetMetricsRunner;
    /** The backend's dependencies mode over the folder (`nodes`, `edges`). */
    dependencyGraph(root: string, signal?: AbortSignal): Promise<unknown>;
}

/** Files a commit changed relative to `root` (the open folder, which may be inside the repository). */
export async function changedFiles(git: GitRun, root: string, from: string, to: string): Promise<string[]> {
    const { stdout } = await git(root, ['diff', '--name-only', '--relative', '--no-renames', '-z', from, to, '--', '.']);
    return stdout.split('\0').filter(Boolean).map((file) => file.replace(/\\/g, '/'));
}

/** The functions of both versions of every file, by path; a side is missing when the backend does not measure it. */
async function functionsOf(versions: readonly FileVersions[], run: FileSetMetricsRunner, signal?: AbortSignal): Promise<Record<'before' | 'after', Map<string, readonly FunctionMetric[]>>> {
    const measurable = (text: string | null) => (text !== null && Buffer.byteLength(text) <= MAX_MEASURED_BYTES ? text : null);
    let payload: unknown = [];
    try {
        payload = await runOnFileVersions(versions.map(({ path, before, after }) => ({ path, before: measurable(before), after: measurable(after) })), run, { signal });
    } catch {
        // No backend: no functions, the lines still count.
    }
    const side = (folder: string) => new Map(sideFunctions(payload, folder).map((file) => [file.path, file.functions]));
    return { before: side(BEFORE_DIR), after: side(AFTER_DIR) };
}

/** The dependency cycles of a folder, each as the sorted paths of its modules. */
export async function dependencyCycles(deps: Pick<CommitMeasureDeps, 'dependencyGraph'>, root: string, signal?: AbortSignal): Promise<string[][]> {
    const dataset = await deps.dependencyGraph(root, signal) as ArchitectureSmellsInput | null;
    if (!dataset || !Array.isArray(dataset.nodes) || !Array.isArray(dataset.edges)) {
        throw new Error('The dependency analysis returned no graph.');
    }
    const labels = new Map(dataset.nodes.map((node) => [node.id, (node.relativePath ?? node.label ?? node.id).replace(/\\/g, '/')]));
    return computeArchitectureSmells(dataset).smells
        .filter((smell) => smell.kind === 'cycle')
        .map((smell) => smell.nodeIds.map((id) => labels.get(id) ?? id).sort());
}

/**
 * Measures a commit for `triggers`. `cyclesBefore` is the project's last
 * known cycles (null: none known yet, the result is then a baseline only).
 */
export async function measureCommit(
    deps: CommitMeasureDeps,
    input: { readonly root: string; readonly from: string; readonly to: string; readonly files: readonly string[]; readonly triggers: readonly AutomationTrigger[]; readonly cyclesBefore: readonly (readonly string[])[] | null },
    signal?: AbortSignal,
): Promise<CommitMetrics> {
    const needs = measurementNeeds(input.triggers);
    let files: ChangedFileMetrics[] = [];
    if (needs.functions || needs.lines) {
        const git = async (args: readonly string[]) => (await deps.git(input.root, args)).stdout;
        const versions: FileVersions[] = [];
        for (const file of input.files.slice(0, MAX_MEASURED_FILES)) {
            versions.push({ path: file, before: await textAtRevision(git, input.from, file), after: await textAtRevision(git, input.to, file) });
        }
        const functions = needs.functions ? await functionsOf(versions, deps.measureFiles, signal) : null;
        const side = (name: 'before' | 'after', { path, [name]: text }: FileVersions): FileSide | null => (
            text === null ? null : { lines: countLines(text), functions: functions?.[name].get(path) ?? null });
        files = versions.map((version) => ({ path: version.path, before: side('before', version), after: side('after', version) }));
    }
    if (!needs.cycles) {
        return { files };
    }
    const cyclesAfter = await dependencyCycles(deps, input.root, signal);
    return { files, cyclesBefore: input.cyclesBefore, cyclesAfter };
}
