/**
 * Folds a session's agent trace events into the dataset the XR runtime
 * draws: the city (laid out once from the base metrics), the steps and
 * turns, the agent's path between files, per-file touches and metric deltas,
 * the blast radius of its edits and the session's process metrics. Pure:
 * the service reads files and calls this; tests call it directly.
 *
 * The phases live in sibling modules: steps and turns in agentFlowSteps.ts,
 * touches, deltas, blast radius and session metrics in agentFlowMetrics.ts.
 * This module owns the files of the city and assembles the dataset.
 */
import {
    AGENT_FLOW_SCHEMA_VERSION,
    AGENT_FLOW_TABLE,
    type AgentFlowDataset,
    type AgentFlowFile,
    type AgentFlowFileFunctions,
    type AgentFlowFileMetrics,
    type AgentFlowSessionInfo,
    type AgentTraceEvent,
} from './agentFlowModels';
import { type CityLayout, type LayoutRect, layoutCity, PLATE_HEIGHT } from './agentFlowLayout';
import { isWindowsRoot, relativeToRoot } from './agentFlowPaths';
import { foldTraceEvents, type MutableStep } from './agentFlowSteps';
import { settleStanding } from './agentFlowStanding';
import { buildLifecycle, type LifecycleResult } from './agentFlowLifecycle';
import { buildFloors } from './agentFlowFloors';
import { foldersMade, type TreeChanges } from './shellCommandClassifier';
import { attachTurnSummaries } from './agentFlowTurnSummary';
import { applyMetricDeltas, computeBlastRadius, foldTouches, round, sessionMetrics, TOUCHING_KINDS } from './agentFlowMetrics';

export { relativeToRoot } from './agentFlowPaths';

/** Most buildings a city carries; touched files always make it. */
export const AGENT_FLOW_FILE_BUDGET = 900;

export interface AgentFlowBuildInput {
    /** Absolute analysed root, any separator style. */
    root: string;
    /** The root as the disk names it, when `root` goes through a link: the agent's own paths start there. */
    realRoot?: string;
    session: AgentFlowSessionInfo;
    events: ReadonlyArray<AgentTraceEvent>;
    /** Metrics when the session was opened: they fix the city. */
    baseMetrics: ReadonlyArray<AgentFlowFileMetrics>;
    /** When those metrics were measured: they already hold the edits made before. Unset: before the session. */
    baseMeasuredAt?: number;
    /** Metrics now (the live re-analysis), for real deltas. */
    currentMetrics?: ReadonlyArray<AgentFlowFileMetrics>;
    /** Dependency edges `[importer, imported]`, root-relative paths. */
    dependencyEdges?: ReadonlyArray<readonly [string, string]>;
    revision: number;
    now?: number;
    /** A previous layout to keep (so a rebuild never moves a building). */
    layout?: CityLayout;
    /** The functions of each file as it is now: one floor per function. */
    functions?: ReadonlyArray<AgentFlowFileFunctions>;
}

export interface AgentFlowBuildResult {
    dataset: AgentFlowDataset;
    layout: CityLayout;
}

function heightOf(loc: number, maxLoc: number): number {
    if (maxLoc <= 0 || loc <= 0) { return AGENT_FLOW_TABLE.minHeight; }
    const ratio = Math.sqrt(Math.min(1, loc / maxLoc));
    return AGENT_FLOW_TABLE.minHeight + (AGENT_FLOW_TABLE.maxHeight - AGENT_FLOW_TABLE.minHeight) * ratio;
}

// ---- 2. Files: base city + files outside the analysis ----------------------

function metricsByPath(root: string, list: ReadonlyArray<AgentFlowFileMetrics>): Map<string, AgentFlowFileMetrics> {
    const byPath = new Map<string, AgentFlowFileMetrics>();
    for (const metrics of list) {
        const rel = relativeToRoot(root, metrics.path) ?? metrics.path.replace(/\\/g, '/');
        byPath.set(rel, { ...metrics, path: rel });
    }
    return byPath;
}

function collectTouchedPaths(steps: MutableStep[], baseByPath: Map<string, AgentFlowFileMetrics>): Set<string> {
    const touchedPaths = new Set<string>();
    for (const step of steps) {
        // A failed call names files that may not exist (a mistyped path): it adds no building.
        if (!TOUCHING_KINDS.has(step.kind) || step.noEffect) { continue; }
        for (const path of [...step.paths, ...step.createdPaths, ...step.deletedPaths]) { touchedPaths.add(path); }
    }
    // A search scope or `ls dir` names a folder: it touches nothing by itself.
    const knownDirs = new Set<string>();
    for (const path of baseByPath.keys()) {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i += 1) { knownDirs.add(parts.slice(0, i).join('/')); }
    }
    for (const path of [...touchedPaths]) {
        if (knownDirs.has(path)) { touchedPaths.delete(path); }
    }
    return touchedPaths;
}

/** On Windows `SRC\\A.ts` is `src/a.ts`: the steps take the spelling of the analysis, or one file would be two buildings. */
function useAnalysedSpelling(root: string, steps: MutableStep[], baseByPath: Map<string, AgentFlowFileMetrics>): void {
    if (!isWindowsRoot(root)) { return; }
    const known = knownFilesByLowerCase(steps, baseByPath);
    const spelled = (paths: string[]): string[] => [...new Set(paths.map((path) => known.get(path.toLowerCase()) ?? path))];
    for (const step of steps) {
        step.paths = spelled(step.paths);
        step.createdPaths = spelled(step.createdPaths);
        step.deletedPaths = spelled(step.deletedPaths);
        if (step.tree) {
            const one = (path: string): string => known.get(path.toLowerCase()) ?? path;
            step.tree.moved = step.tree.moved.map(([from, to]) => [one(from), one(to)]);
        }
        step.lineTouches = step.lineTouches.map((touch) => ({ ...touch, path: known.get(touch.path.toLowerCase()) ?? touch.path }));
    }
}

/** Files of a removed or moved folder that a step names, the largest first: enough to see it happen. */
const FOLDER_FILES_MAX = 300;

/**
 * `rm -rf src/old` and `mv src/a src/b` name folders: the step gets the files
 * that stood in them, and each one comes down or changes place.
 */
function expandFolders(steps: MutableStep[], baseByPath: Map<string, AgentFlowFileMetrics>): void {
    const standing = new Set(baseByPath.keys());
    const made: string[] = [];
    const gone: GoneFiles = { files: new Set(), staged: new Set() };
    const inside = (folder: string): string[] => [...standing].filter((path) => path.startsWith(`${folder}/`));
    const isFolder = (path: string): boolean => path === '' || inside(path).length > 0
        || made.some((folder) => path === folder || path.endsWith(`/${folder}`) || folder.endsWith(`/${path}`));
    for (const step of steps) {
        if (step.noEffect) { continue; }
        made.push(...foldersMade(step.command));
        if (step.tree) { applyTree(step, step.tree, (path) => standing.has(path) || inside(path).length > 0, gone); }
        const named = { deleted: [...step.deletedPaths], created: [...step.createdPaths] };
        for (const folder of named.deleted) {
            const files = standing.has(folder) ? [] : inside(folder);
            if (files.length > 0) { expandFolder(step, folder, files, baseByPath, movedTo(folder, named, isFolder, step.tree)); }
        }
        noteStanding(step, standing);
        step.deletedPaths.filter((path) => baseByPath.has(path)).forEach((path) => gone.files.add(path));
        if (step.tree?.staged) { gone.staged = new Set(gone.files); }
    }
}

/** The files there are after the step. */
function noteStanding(step: MutableStep, standing: Set<string>): void {
    for (const path of step.createdPaths) { standing.add(path); }
    if (step.kind === 'write') { step.paths.filter((path) => !step.deletedPaths.includes(path)).forEach((path) => standing.add(path)); }
    for (const path of step.deletedPaths) { standing.delete(path); }
}

/** Files of the project the session removed; Git no longer brings the `staged` ones back with their folder. */
interface GoneFiles { files: Set<string>; staged: Set<string> }

/** The removed files Git brings back when it is asked for these files and folders ('' is the whole project). */
function bringBack(places: readonly string[], gone: GoneFiles): string[] {
    const isIn = (path: string, place: string): boolean => path === place
        || !gone.staged.has(path) && (place === '' || path.startsWith(`${place}/`));
    const back = [...gone.files].filter((path) => places.some((place) => isIn(path, place)));
    for (const path of back) { gone.files.delete(path); gone.staged.delete(path); }
    return back;
}

/** What a command says without a dot or a slash (`rm -rf src`) counts when it is of the project, and Git brings back what was removed. */
function applyTree(step: MutableStep, tree: TreeChanges, stands: (path: string) => boolean, gone: GoneFiles): void {
    const removed = tree.bare.filter((path) => stands(path) && !step.deletedPaths.includes(path));
    const added = tree.moved.filter(([from]) => removed.includes(from)).map(([, to]) => to);
    const back = tree.restored.length === 0 ? [] : bringBack(tree.restored, gone);
    if (removed.length + back.length === 0) { return; }
    step.kind = 'write';
    step.deletedPaths.push(...removed);
    step.createdPaths.push(...added, ...back);
    step.paths = [...new Set([...step.paths, ...removed, ...added, ...back])];
}

/** Where a folder went: the path the step names for it (`target`) and the one it has now. */
interface FolderMove { target: string; now: string }

/** `mv src/a src/b` puts it inside src/b when that folder is there, and renames it otherwise. Null: removed. */
function movedTo(folder: string, named: { deleted: string[]; created: string[] }, isFolder: (path: string) => boolean, tree: TreeChanges | null): FolderMove | null {
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    const target = named.created.find((path) => path === name || path.endsWith(`/${name}`));
    if (target !== undefined) {
        const parent = target.slice(0, Math.max(0, target.length - name.length - 1));
        // Several things moved at once go inside a folder that is there.
        const together = named.created.filter((path) => path.startsWith(`${parent}/`)).length > 1;
        return { target, now: together || isFolder(parent) ? target : parent };
    }
    // `git mv src/v1.2 src/v1.3`: a name with a dot looks like a file's.
    const only = tree?.moved.find(([from]) => from === folder)?.[1];
    return only === undefined ? null : { target: only, now: isFolder(only) ? `${only}/${name}` : only };
}

function expandFolder(step: MutableStep, folder: string, files: string[], baseByPath: Map<string, AgentFlowFileMetrics>, move: FolderMove | null): void {
    const largest = files.sort((a, b) => (baseByPath.get(b)?.loc ?? 0) - (baseByPath.get(a)?.loc ?? 0)).slice(0, FOLDER_FILES_MAX);
    const without = (paths: string[]): string[] => paths.filter((path) => path !== folder && path !== move?.target);
    const created = move ? largest.map((path) => move.now + path.slice(folder.length)) : [];
    step.deletedPaths = [...without(step.deletedPaths), ...largest];
    step.createdPaths = [...without(step.createdPaths), ...created];
    step.paths = [...without(step.paths), ...largest, ...created];
    step.tree?.moved.push(...created.map((to, i): [string, string] => [largest[i], to]));
}

/** The analysed files and those the session names, keyed by their lower-cased path (first spelling wins). */
function knownFilesByLowerCase(steps: MutableStep[], baseByPath: Map<string, AgentFlowFileMetrics>): Map<string, string> {
    const known = new Map<string, string>();
    const add = (path: string): void => { if (!known.has(path.toLowerCase())) { known.set(path.toLowerCase(), path); } };
    for (const path of baseByPath.keys()) { add(path); }
    for (const step of steps) { [...step.paths, ...step.createdPaths].forEach(add); }
    return known;
}

/**
 * A search's printed matches (#457, #323) become its files when they name a
 * file of the analysis (or one the session already touches), matched case
 * insensitively as a fallback for Windows spellings. Anything else is noise.
 */
function applySearchHits(steps: MutableStep[], baseByPath: Map<string, AgentFlowFileMetrics>): void {
    if (!steps.some((step) => step.hitPaths.length > 0)) { return; }
    const known = knownFilesByLowerCase(steps, baseByPath);
    for (const step of steps) {
        for (const hit of step.hitPaths) {
            const path = baseByPath.has(hit) ? hit : known.get(hit.toLowerCase());
            if (path && !step.paths.includes(path)) { step.paths.push(path); }
        }
    }
}

function budgetWarning(shown: number, total: number): string {
    return `The city shows ${shown} of ${total} files: the largest ones and every file the agent touched.`;
}

/**
 * The files of the city, chosen once per session: with more files than the
 * budget, a file touched later goes to the strip beside the city. Choosing
 * again would push another file out and move every building.
 */
function applyFileBudget(
    baseByPath: Map<string, AgentFlowFileMetrics>,
    touchedPaths: Set<string>,
    previous: CityLayout | undefined,
    warnings: string[],
): AgentFlowFileMetrics[] {
    const baseList = [...baseByPath.values()];
    if (baseList.length <= AGENT_FLOW_FILE_BUDGET) { return baseList; }
    if (previous) {
        const kept = previous.basePaths.map((path) => baseByPath.get(path)).filter((file) => file !== undefined);
        const inCity = new Set(previous.basePaths);
        const beside = [...touchedPaths].filter((path) => baseByPath.has(path) && !inCity.has(path)).length;
        warnings.push(budgetWarning(kept.length + beside, baseByPath.size));
        return kept;
    }
    const keep = baseList.filter((file) => touchedPaths.has(file.path));
    const rest = baseList.filter((file) => !touchedPaths.has(file.path)).sort((a, b) => b.loc - a.loc);
    const kept = [...keep, ...rest.slice(0, Math.max(0, AGENT_FLOW_FILE_BUDGET - keep.length))];
    warnings.push(budgetWarning(kept.length, baseByPath.size));
    return kept;
}

function resolveLayout(
    previous: CityLayout | undefined,
    baseList: AgentFlowFileMetrics[],
    inBase: Set<string>,
    extraPaths: string[],
): CityLayout {
    const missingFromLayout = previous
        ? [...inBase, ...extraPaths].some((path) => !previous.files.has(path))
        : true;
    if (previous && !missingFromLayout) { return previous; }
    // Every file keeps its place in the strip, whatever order the steps name
    // them in now (a sub-agent's older steps can land late): new ones go last.
    const strip = new Set(previous ? [...previous.files.keys()].filter((path) => !inBase.has(path)) : []);
    for (const path of extraPaths) { strip.add(path); }
    return layoutCity(
        baseList.map((file) => ({ path: file.path, weight: Math.max(1, file.loc) })),
        [...strip].map((path) => ({ path, weight: 1 })),
        AGENT_FLOW_TABLE,
        true,
    );
}

function makeFile(index: number, path: string, rect: LayoutRect, metrics: AgentFlowFileMetrics | undefined, maxLoc: number): AgentFlowFile {
    const slash = path.lastIndexOf('/');
    const loc = metrics?.loc ?? 0;
    const file: AgentFlowFile = {
        index,
        path,
        name: slash >= 0 ? path.slice(slash + 1) : path,
        dir: slash >= 0 ? path.slice(0, slash) : '',
        loc,
        x: round(rect.x), z: round(rect.z), w: round(rect.w), d: round(rect.d), baseY: round(rect.y ?? 0),
        h: round(heightOf(loc, maxLoc)),
        touches: { reads: 0, writes: 0, searches: 0, executes: 0 },
        firstStep: -1,
        lastStep: -1,
        turns: [],
        created: false,
        deleted: false,
        delta: null,
        dependents: -1,
    };
    if (metrics?.language) { file.language = metrics.language; }
    if (metrics?.complexity !== undefined) { file.complexity = metrics.complexity; }
    if (metrics?.functions !== undefined) { file.functions = metrics.functions; }
    return file;
}

interface CityFiles {
    files: AgentFlowFile[];
    indexByPath: Map<string, number>;
    layout: CityLayout;
}

function buildCityFiles(
    input: AgentFlowBuildInput,
    steps: MutableStep[],
    baseByPath: Map<string, AgentFlowFileMetrics>,
    currentByPath: Map<string, AgentFlowFileMetrics>,
    warnings: string[],
): CityFiles {
    const touchedPaths = collectTouchedPaths(steps, baseByPath);
    const baseList = applyFileBudget(baseByPath, touchedPaths, input.layout, warnings);
    const inBase = new Set(baseList.map((file) => file.path));
    const extraPaths = [...touchedPaths].filter((path) => !inBase.has(path));
    const layout = resolveLayout(input.layout, baseList, inBase, extraPaths);

    // The strip in its layout's order, so that a file keeps its index too.
    const drawnBeside = new Set(extraPaths);
    const allPaths = [...baseList.map((file) => file.path), ...[...layout.files.keys()].filter((path) => drawnBeside.has(path))];
    // A loop, not a spread: a huge project would overflow the call stack.
    let maxLoc = 1;
    for (const file of [...baseList, ...currentByPath.values()]) { maxLoc = Math.max(maxLoc, file.loc); }
    const files: AgentFlowFile[] = [];
    const indexByPath = new Map<string, number>();
    for (const path of allPaths) {
        const rect = layout.files.get(path);
        if (!rect) { continue; }
        const file = makeFile(files.length, path, rect, currentByPath.get(path) ?? baseByPath.get(path), maxLoc);
        file.outside = !inBase.has(path);
        indexByPath.set(path, file.index);
        files.push(file);
    }
    return { files, indexByPath, layout };
}

function datasetDistricts(layout: CityLayout): AgentFlowDataset['districts'] {
    return layout.districts.map((district) => ({
        path: district.path, depth: district.depth,
        x: round(district.x), z: round(district.z), w: round(district.w), d: round(district.d),
        y: round(district.y ?? (district.depth - 1) * PLATE_HEIGHT),
    }));
}

/** Floors for every file whose functions are known; returns the floors each step touched. */
function applyFloors(
    input: AgentFlowBuildInput,
    files: AgentFlowFile[],
    steps: MutableStep[],
    lifecycle: LifecycleResult,
    warnings: string[],
): Map<number, NonNullable<AgentFlowDataset['steps'][number]['floors']>> {
    if (!input.functions || input.functions.length === 0) { return new Map(); }
    const functionsByPath = new Map<string, AgentFlowFileFunctions['functions']>();
    for (const entry of input.functions) {
        const rel = relativeToRoot(input.root, entry.path) ?? entry.path.replace(/\\/g, '/');
        functionsByPath.set(rel, entry.functions);
    }
    const createdBy = new Map<number, number>();
    const movedTo = new Map<number, number>();
    for (const [seq, change] of [...lifecycle.steps].sort((a, b) => a[0] - b[0])) {
        for (const index of change.created) { if (!createdBy.has(index)) { createdBy.set(index, seq); } }
        for (const [from, to] of change.moves) { movedTo.set(from, to); }
    }
    const result = buildFloors(files, steps, functionsByPath, createdBy, movedTo);
    if (result.tooMany > 0) {
        warnings.push(`${result.tooMany} file(s) have too many functions to draw as floors and stay one block.`);
    }
    return result.stepFloors;
}

export function buildAgentFlowDataset(input: AgentFlowBuildInput): AgentFlowBuildResult {
    const warnings: string[] = [];
    const now = input.now ?? Date.now();
    const rootName = input.root.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || 'project';

    // ---- 1. Steps and turns, actors -----------------------------------------
    const { steps, turns, actors, turnDeltas, outside, mcpServers } = foldTraceEvents([input.root, input.realRoot ?? input.root], input.session.agent, input.events);
    if (outside > 0) {
        warnings.push(`${outside} location(s) outside the analysed folder were left out.`);
    }

    // ---- 2. Files ------------------------------------------------------------
    const baseByPath = metricsByPath(input.root, input.baseMetrics);
    const currentByPath = metricsByPath(input.root, input.currentMetrics ?? []);
    useAnalysedSpelling(input.root, steps, baseByPath);
    expandFolders(steps, baseByPath);
    const stood = settleStanding(steps, baseByPath.keys(), input.baseMeasuredAt);
    applySearchHits(steps, baseByPath);
    const { files, indexByPath, layout } = buildCityFiles(input, steps, baseByPath, currentByPath, warnings);

    // ---- 3-6. Touches, deltas, blast radius, session metrics ----------------
    const touches = foldTouches(steps, turns, files, indexByPath);
    const totalDelta = applyMetricDeltas({
        steps, turns, files, indexByPath, baseByPath, currentByPath, turnDeltas, baseMeasuredAt: input.baseMeasuredAt ?? -Infinity,
    });
    const { blastRadius, unreadDependents } = computeBlastRadius(files, indexByPath, input.dependencyEdges);

    // ---- 7. Lifecycle: which files exist at every step ----------------------
    const lifecycle = buildLifecycle(steps.map((step) => ({
        seq: step.seq, createdPaths: step.createdPaths, deletedPaths: step.deletedPaths, movedPaths: step.tree?.moved,
        files: step.noEffect || !TOUCHING_KINDS.has(step.kind) ? [] : step.files,
    })), files.length, indexByPath);
    files.forEach((file) => { file.existed = lifecycle.existed[file.index] || stood.has(file.path); });

    // ---- 8. Function floors -------------------------------------------------
    const stepFloors = applyFloors(input, files, steps, lifecycle, warnings);

    const dataset: AgentFlowDataset = {
        schemaVersion: AGENT_FLOW_SCHEMA_VERSION,
        revision: input.revision,
        generatedAt: new Date(now).toISOString(),
        rootName,
        session: input.session,
        actors,
        files,
        districts: datasetDistricts(layout),
        turns,
        steps: steps.map(({ paths: _paths, createdPaths: _created, deletedPaths: _deleted, tree: _tree, lineTouches: _lines, hitPaths: _hits, mcpRef: _mcp, ...step }) => {
            const floors = stepFloors.get(step.seq);
            const change = lifecycle.steps.get(step.seq);
            return {
                ...step,
                ...(floors ? { floors } : {}),
                ...(change ? { created: change.created, deleted: change.deleted, ...(change.moves.length ? { moves: change.moves } : {}) } : {}),
            };
        }),
        transitions: touches.transitions,
        metrics: sessionMetrics({
            steps, turns, files, touches, unreadDependents, totalDelta, sessionStartedAt: input.session.startedAt,
        }),
        blastRadius,
        mcpServers,
        warnings,
    };
    // ---- 9. Turn summaries (#1127): read from the finished steps and floors --
    attachTurnSummaries(dataset);
    return { dataset, layout };
}
