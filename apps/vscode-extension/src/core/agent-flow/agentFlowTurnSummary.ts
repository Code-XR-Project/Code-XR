/**
 * The summary of one turn of an agent session (#1127, docs/agent-flow/turn-summary.md):
 * what the turn left behind when it closed, the "git diff when the turn
 * closes" of #413 point 5, read from the steps the dataset already holds.
 *
 * - files created, edited, deleted and moved (net over the turn: a file the
 *   turn created and then removed is not listed);
 * - per changed file, the function floors it added, removed and changed,
 *   when the file's functions are known;
 * - lines added and removed (the write steps' diff counts);
 * - the test commands it ran (execute steps whose command runs tests, see
 *   `isTestCommand`) with pass / fail / none, and the failed steps;
 * - its duration.
 *
 * Pure: reads a finished dataset (no mutable builder state), so the builder
 * attaches it at the end and tests call it on any dataset.
 */
import type { AgentFlowDataset, AgentFlowStep } from './agentFlowModels';
import type {
    AgentFlowTestResult,
    AgentFlowTurnFileChange,
    AgentFlowTurnSummary,
    AgentFlowTurnTestRun,
} from './agentFlowTurnSummaryTypes';
import { isTestStep, stepCommand } from './testCommands';

/** Most test runs a summary lists (the latest are kept); the count stays exact. */
export const TURN_SUMMARY_MAX_TESTS = 12;
/** Most floor names listed per file and kind (the counts stay exact). */
export const TURN_SUMMARY_MAX_FLOOR_NAMES = 8;

/** A step's own result: failed status or a non-zero exit is a fail, done or exit 0 a pass. */
export function stepResult(step: Pick<AgentFlowStep, 'status' | 'exitCode'>): AgentFlowTestResult {
    if (step.status === 'failed') { return 'fail'; }
    if (step.exitCode !== undefined && step.exitCode !== null) { return Number(step.exitCode) === 0 ? 'pass' : 'fail'; }
    return step.status === 'done' ? 'pass' : 'none';
}

function isFailedStep(step: AgentFlowStep): boolean {
    if (step.status === 'failed') { return true; }
    return step.kind === 'execute' && step.exitCode !== undefined && step.exitCode !== null && Number(step.exitCode) !== 0;
}

interface FileChanges {
    created: Set<number>;
    deleted: Set<number>;
    /** Created and removed again inside the turn: never part of the net change. */
    transient: Set<number>;
    /** Deleted and brought back inside the turn: its content may differ, an edit. */
    recreated: Set<number>;
    moves: Array<[number, number]>;
    written: Set<number>;
    /** Written by a step that moved nothing: its content changed, not only its name. */
    edited: Set<number>;
}

function isGone(changes: FileChanges, index: number): boolean {
    return changes.deleted.has(index) || changes.transient.has(index);
}

function noteDeleted(changes: FileChanges, index: number): void {
    if (changes.created.has(index)) {
        changes.created.delete(index);
        changes.transient.add(index);
    } else {
        changes.deleted.add(index);
    }
    changes.recreated.delete(index);
}

function noteCreated(changes: FileChanges, index: number): void {
    changes.transient.delete(index);
    if (changes.deleted.has(index)) {
        changes.deleted.delete(index);
        changes.recreated.add(index);
    } else {
        changes.created.add(index);
    }
}

/** Folds the turn's steps, in order, into the net change to which files exist. */
function foldFileChanges(steps: AgentFlowStep[]): FileChanges {
    const changes: FileChanges = {
        created: new Set(), deleted: new Set(), transient: new Set(), recreated: new Set(), moves: [], written: new Set(), edited: new Set(),
    };
    for (const step of steps.filter((candidate) => candidate.kind === 'write' && !candidate.noEffect)) {
        (step.deleted ?? []).forEach((index) => noteDeleted(changes, index));
        (step.created ?? []).forEach((index) => noteCreated(changes, index));
        (step.moves ?? []).forEach(([from, to]) => changes.moves.push([from, to]));
        // Something written to exists: a write after a delete brings the file back.
        step.files.filter((index) => isGone(changes, index) && !step.deleted?.includes(index)).forEach((index) => noteCreated(changes, index));
        step.files.forEach((index) => changes.written.add(index));
        if (!step.moves?.length) { step.files.forEach((index) => changes.edited.add(index)); }
    }
    return changes;
}

/** Every move of the turn from its first name to its last: `a` to `b` to `c` is `a` to `c`. */
function joinedMoves(moves: ReadonlyArray<[number, number]>): Array<[number, number]> {
    const cameFrom = new Map<number, number>();
    for (const [from, to] of moves) {
        const origin = cameFrom.get(from) ?? from;
        cameFrom.delete(from);
        cameFrom.set(to, origin);
    }
    return [...cameFrom].map(([to, from]) => [from, to]);
}

/** Moves whose two ends survived the turn (the source gone, the destination there). */
function netMoves(changes: FileChanges): Array<[number, number]> {
    const moved: Array<[number, number]> = [];
    for (const [from, to] of joinedMoves(changes.moves)) {
        // Back under its first name, and nothing else wrote it: the turn left it as it was.
        if (from === to && !changes.moves.flat().some((index) => changes.edited.has(index))) { changes.written.delete(to); }
        if (!changes.deleted.has(from) || !changes.created.has(to)) { continue; }
        changes.deleted.delete(from);
        changes.created.delete(to);
        moved.push([from, to]);
    }
    return moved;
}

function capNames(names: string[]): string[] {
    return names.length > TURN_SUMMARY_MAX_FLOOR_NAMES ? names.slice(0, TURN_SUMMARY_MAX_FLOOR_NAMES) : names;
}

interface FloorChange { added: string[]; removed: string[]; changed: string[]; counts: { added: number; removed: number; changed: number } }

/** The floors of `fileIndex` the turn's writes touched, each once. */
function rewrittenFloors(steps: AgentFlowStep[], fileIndex: number): number[] {
    const touched = new Set<number>();
    for (const step of steps) {
        if (step.kind !== 'write') { continue; }
        (step.floors ?? []).filter((entry) => entry.file === fileIndex).forEach((entry) => entry.floors.forEach((floor) => touched.add(floor)));
    }
    return [...touched];
}

/** The floors (functions) of one file the turn built, took down and rewrote; null when its functions are unknown. */
function floorChanges(dataset: AgentFlowDataset, fileIndex: number, seqs: Set<number>, steps: AgentFlowStep[], moveSeqs: Set<number>): FloorChange | null {
    const floors = dataset.files[fileIndex]?.floors;
    if (!floors || floors.length === 0) { return null; }
    const added: number[] = [];
    const removed: number[] = [];
    floors.forEach((floor, index) => {
        // A move brings the functions it carries along: they are not new.
        if (seqs.has(floor.bornStep) && !moveSeqs.has(floor.bornStep)) { added.push(index); }
        if (floor.diedStep !== undefined && seqs.has(floor.diedStep)) { removed.push(index); }
    });
    const changed = rewrittenFloors(steps, fileIndex).filter((floor) => !added.includes(floor) && !removed.includes(floor));
    const name = (index: number): string => floors[index]?.name ?? '?';
    const changedList = changed.sort((a, b) => a - b);
    return {
        added: capNames(added.map(name)),
        removed: capNames(removed.map(name)),
        changed: capNames(changedList.map(name)),
        counts: { added: added.length, removed: removed.length, changed: changedList.length },
    };
}

/** Lines added / removed per file: a write step's counts belong to its file when it names one. */
function linesByFile(steps: AgentFlowStep[]): Map<number, { added: number; removed: number }> {
    const byFile = new Map<number, { added: number; removed: number }>();
    for (const step of steps) {
        if (step.kind !== 'write' || step.files.length !== 1) { continue; }
        if (step.added === undefined && step.removed === undefined) { continue; }
        const entry = byFile.get(step.files[0]) ?? { added: 0, removed: 0 };
        entry.added += step.added ?? 0;
        entry.removed += step.removed ?? 0;
        byFile.set(step.files[0], entry);
    }
    return byFile;
}

function testRuns(steps: AgentFlowStep[]): { runs: AgentFlowTurnTestRun[]; total: number } {
    const runs: AgentFlowTurnTestRun[] = [];
    for (const step of steps) {
        if (isTestStep(step)) { runs.push({ seq: step.seq, command: stepCommand(step) ?? '', result: stepResult(step) }); }
    }
    return { runs: runs.slice(-TURN_SUMMARY_MAX_TESTS), total: runs.length };
}

/** The turn's verdict on tests: the last run that finished, `none` without one. */
function lastResult(runs: AgentFlowTurnTestRun[]): AgentFlowTestResult {
    for (let i = runs.length - 1; i >= 0; i -= 1) {
        if (runs[i].result !== 'none') { return runs[i].result; }
    }
    return 'none';
}

/** The seqs of the steps that moved a file to `to` (none without a `from`). */
function moveSteps(steps: AgentFlowStep[], from: number | undefined, to: number): Set<number> {
    if (from === undefined) { return new Set(); }
    return new Set(steps.filter((step) => (step.moves ?? []).some(([, end]) => end === to)).map((step) => step.seq));
}

/** What every row of one turn reads. */
interface RowContext {
    dataset: AgentFlowDataset;
    lines: Map<number, { added: number; removed: number }>;
    seqs: Set<number>;
    steps: AgentFlowStep[];
}

function fileRow(context: RowContext, file: number, change: AgentFlowTurnFileChange['change'], from?: number): AgentFlowTurnFileChange {
    const { dataset, lines, seqs, steps } = context;
    const row: AgentFlowTurnFileChange = { file, change };
    if (from !== undefined) { row.from = from; }
    // A moved file's lines were written under either name.
    const counted = [lines.get(file), from !== undefined ? lines.get(from) : undefined].filter((entry) => entry !== undefined);
    if (counted.length) {
        row.added = counted.reduce((sum, entry) => sum + entry.added, 0);
        row.removed = counted.reduce((sum, entry) => sum + entry.removed, 0);
    }
    const floors = change === 'deleted' ? null : floorChanges(dataset, file, seqs, steps, moveSteps(steps, from, file));
    if (floors) { row.floors = floors; }
    return row;
}

/** The summary of turn `turnIndex` of `dataset`, or null when there is no such turn. */
export function summarizeTurn(
    dataset: AgentFlowDataset,
    turnIndex: number,
    ownSteps: AgentFlowStep[] = dataset.steps.filter((step) => step.turn === turnIndex),
): AgentFlowTurnSummary | null {
    const turn = dataset.turns.find((candidate) => candidate.index === turnIndex);
    if (!turn) { return null; }
    const steps = ownSteps.sort((a, b) => a.seq - b.seq);
    const seqs = new Set(steps.map((step) => step.seq));
    const changes = foldFileChanges(steps);
    const moved = netMoves(changes);
    const movedEnds = new Set(moved.flat());
    const created = [...changes.created].sort((a, b) => a - b);
    const deleted = [...changes.deleted].sort((a, b) => a - b);
    const edited = [...changes.written]
        .filter((index) => !changes.created.has(index) && !changes.deleted.has(index) && !changes.transient.has(index) && !movedEnds.has(index))
        .sort((a, b) => a - b);
    const context: RowContext = { dataset, lines: linesByFile(steps), seqs, steps };
    const files: AgentFlowTurnFileChange[] = [
        ...created.map((file) => fileRow(context, file, 'created')),
        ...moved.map(([from, to]) => fileRow(context, to, 'moved', from)),
        ...edited.map((file) => fileRow(context, file, 'edited')),
        ...deleted.map((file) => fileRow(context, file, 'deleted')),
    ];

    const withFloors = files.filter((row) => row.floors);
    const floors = withFloors.length === 0 ? null : withFloors.reduce((sum, row) => ({
        added: sum.added + (row.floors?.counts.added ?? 0),
        removed: sum.removed + (row.floors?.counts.removed ?? 0),
        changed: sum.changed + (row.floors?.counts.changed ?? 0),
    }), { added: 0, removed: 0, changed: 0 });

    const diffSteps = steps.filter((step) => step.kind === 'write' && (step.added !== undefined || step.removed !== undefined));
    const tests = testRuns(steps);
    const lastAt = steps.reduce((latest, step) => Math.max(latest, step.at), steps[0]?.at ?? turn.startedAt);
    const endAt = turn.endedAt ?? lastAt;
    return {
        closed: turn.endedAt !== null || dataset.turns.some((other) => other.index > turnIndex),
        created,
        edited,
        deleted,
        moved,
        files,
        floors,
        linesAdded: diffSteps.length ? diffSteps.reduce((sum, step) => sum + (step.added ?? 0), 0) : null,
        linesRemoved: diffSteps.length ? diffSteps.reduce((sum, step) => sum + (step.removed ?? 0), 0) : null,
        tests: tests.runs,
        testRuns: tests.total,
        testResult: lastResult(tests.runs),
        failures: steps.filter(isFailedStep).length,
        steps: steps.length,
        durationMs: Math.max(0, endAt - turn.startedAt),
    };
}

/** Sets `summary` on every turn of the dataset (in place) and returns it. */
export function attachTurnSummaries(dataset: AgentFlowDataset): AgentFlowDataset {
    const byTurn = new Map<number, AgentFlowStep[]>();
    for (const step of dataset.steps) {
        const steps = byTurn.get(step.turn);
        if (steps) { steps.push(step); } else { byTurn.set(step.turn, [step]); }
    }
    for (const turn of dataset.turns) {
        const summary = summarizeTurn(dataset, turn.index, byTurn.get(turn.index) ?? []);
        if (summary) { turn.summary = summary; }
    }
    return dataset;
}
