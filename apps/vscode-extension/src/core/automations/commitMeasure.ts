import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFunctionMetrics, type FunctionMetric } from '../metrics/functionMetrics';
import { computeArchitectureSmells, type ArchitectureSmellsInput } from '../dependencies/architectureSmells';
import { countLines, measurementNeeds, type ChangedFileMetrics, type CommitMetrics, type FileSide } from './metricTrigger';
import type { AutomationTrigger } from './automations';

/** Runs git in a folder (no shell); rejects when git fails. The IDE passes its `runGit`, the extension `execFile`. */
export type GitRun = (cwd: string, args: readonly string[]) => Promise<{ readonly stdout: string }>;

/**
 * #950 (M10): what a commit did to the metrics the automations watch, shared
 * by the Code-XR IDE and the VS Code extension (Node only). Both sides of every file the commit changed are read from git (never
 * the working tree, which may hold edits that are not committed), written to
 * a temporary folder under their own names and measured with the backend's
 * functions mode; lines are counted from the same text. The dependency
 * cycles come from the backend's dependencies mode over the folder after the
 * commit, compared with the cycles the last measurement found (kept with the
 * project's automations), since the graph of an old commit would mean
 * checking it out.
 */

/** Files of one commit that are measured; a bigger commit is summarised by the analysis instead. */
export const MAX_MEASURED_FILES = 40;
/** A file bigger than this is counted, not measured. */
const MAX_MEASURED_BYTES = 1024 * 1024;

export interface CommitMeasureDeps {
    readonly git: GitRun;
    /** The backend's functions mode on one file (the IDE's `PythonEnvironmentService.functionMetrics`, the extension's `ExecutePython`). */
    functionMetrics(target: string, kind: 'file', root: string, signal?: AbortSignal): Promise<unknown>;
    /** The backend's dependencies mode over the folder (`nodes`, `edges`). */
    dependencyGraph(root: string, signal?: AbortSignal): Promise<unknown>;
}

/** Files a commit changed relative to `root` (the open folder, which may be inside the repository). */
export async function changedFiles(git: GitRun, root: string, from: string, to: string): Promise<string[]> {
    const { stdout } = await git(root, ['diff', '--name-only', '--relative', '--no-renames', '-z', from, to, '--', '.']);
    return stdout.split('\0').filter(Boolean).map((file) => file.replace(/\\/g, '/'));
}

/** The text of `file` at `revision`, or null when it is not there (added or deleted by the commit). */
async function textAt(git: GitRun, root: string, revision: string, file: string): Promise<string | null> {
    try {
        const { stdout } = await git(root, ['show', `${revision}:./${file}`]);
        return stdout;
    } catch {
        return null;
    }
}

async function functionsOf(deps: CommitMeasureDeps, at: { readonly scratch: string; readonly side: string; readonly file: string; readonly text: string }, signal?: AbortSignal): Promise<readonly FunctionMetric[] | null> {
    const { scratch, side, file, text } = at;
    if (Buffer.byteLength(text) > MAX_MEASURED_BYTES) {
        return null;
    }
    const folder = path.join(scratch, side);
    const target = path.join(folder, ...file.split('/'));
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, text, 'utf8');
    try {
        const [measured] = parseFunctionMetrics(await deps.functionMetrics(target, 'file', folder, signal));
        return measured ? measured.functions : [];
    } catch {
        // A language the backend does not measure: no functions, the lines still count.
        return null;
    }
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
    const files: ChangedFileMetrics[] = [];
    if (needs.functions || needs.lines) {
        const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'codexr-automation-'));
        try {
            for (const file of input.files.slice(0, MAX_MEASURED_FILES)) {
                const side = async (name: 'before' | 'after', revision: string): Promise<FileSide | null> => {
                    const text = await textAt(deps.git, input.root, revision, file);
                    if (text === null) {
                        return null;
                    }
                    return { lines: countLines(text), functions: needs.functions ? await functionsOf(deps, { scratch, side: name, file, text }, signal) : null };
                };
                files.push({ path: file, before: await side('before', input.from), after: await side('after', input.to) });
            }
        } finally {
            await fs.promises.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    if (!needs.cycles) {
        return { files };
    }
    const cyclesAfter = await dependencyCycles(deps, input.root, signal);
    return { files, cyclesBefore: input.cyclesBefore, cyclesAfter };
}
