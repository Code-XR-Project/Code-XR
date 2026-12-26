/**
 * Function floors of the agent city: every building is split into one floor
 * per function of its file (bottom to top in source order), so the scene can
 * show WHICH function the agent works on, and build a new floor when it
 * writes a new one.
 *
 * Input: the functions of each file as it is now (the backend's functions
 * mode) and the lines each step wrote or read (patch hunks, read windows).
 * A step's lines are in the numbering of the file right after that step, so
 * they are carried forward through every later edit of the same file before
 * they are matched with the functions' spans.
 *
 * A function is new (its floor is built during the playback) when its
 * signature line was added by a write step whose removed lines did not
 * mention its name; the earliest such step builds it. A function a write
 * removed (its definition among the removed lines) that the file no longer
 * has gets a floor that stands until that step and comes down in it, so the
 * timeline shows the file as it was at every step. Pure: no fs.
 */
import type {
    AgentFlowFile,
    AgentFlowFloor,
    AgentFlowFunctionSpan,
    AgentFlowStepFloors,
    AgentTraceHunk,
    AgentTraceLineTouch,
} from './agentFlowModels';

/** Floors a building carries at most; a file with more functions is drawn as one block. */
export const MAX_FLOORS_PER_FILE = 80;
/** Floors a city carries at most (one InstancedMesh draws them all). */
export const MAX_FLOORS_TOTAL = 12000;

interface LineRange {
    start: number;
    end: number;
}

/** A step as the floors need it: its seq, files and line touches (root-relative). */
export interface FloorStepInput {
    seq: number;
    kind: string;
    files: number[];
    lineTouches: ReadonlyArray<AgentTraceLineTouch>;
}

export interface FloorsResult {
    /** Per step seq, the floors it touched; only steps with line data. */
    stepFloors: Map<number, AgentFlowStepFloors[]>;
    floorCount: number;
    /** Files left as one block because they have too many functions. */
    tooMany: number;
}

/** The identifier a function is known by: `Class.method(a, b)` -> `method`. */
export function functionIdentifier(name: string): string {
    const head = String(name || '').split('(')[0];
    const parts = head.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
    return parts[parts.length - 1] ?? '';
}

function isAnonymous(name: string): boolean {
    return !name || name === 'function' || /^\(?anonymous\)?$/i.test(name) || name === '<lambda>';
}

interface SpanNode {
    fn: AgentFlowFunctionSpan;
    children: SpanNode[];
}

/** Nests the spans by containment (input sorted by start, longest first). */
function spanTree(sorted: AgentFlowFunctionSpan[]): SpanNode[] {
    const roots: SpanNode[] = [];
    const stack: SpanNode[] = [];
    for (const fn of sorted) {
        while (stack.length > 0 && stack[stack.length - 1].fn.lineEnd < fn.lineStart) { stack.pop(); }
        const node: SpanNode = { fn, children: [] };
        if (stack.length > 0) { stack[stack.length - 1].children.push(node); } else { roots.push(node); }
        stack.push(node);
    }
    return roots;
}

/** A node's floors: itself, or its children when it is an anonymous wrapper (an IIFE, a module callback). */
function floorsOf(node: SpanNode): AgentFlowFunctionSpan[] {
    if (isAnonymous(node.fn.name) && node.children.length >= 2) { return node.children.flatMap(floorsOf); }
    return [node.fn];
}

/**
 * The functions a building's floors stand for, in source order: the
 * outermost ones, since a closure or a callback is part of its parent's
 * floor; an anonymous wrapper around several functions (an IIFE, a module
 * callback) is opened up so its functions are the floors.
 */
export function floorFunctions(functions: ReadonlyArray<AgentFlowFunctionSpan>): AgentFlowFunctionSpan[] {
    const sorted = functions
        .filter((fn) => Number.isFinite(fn.lineStart) && fn.lineStart > 0)
        .map((fn) => ({ name: String(fn.name || 'function'), lineStart: Math.floor(fn.lineStart), lineEnd: Math.max(Math.floor(fn.lineStart), Math.floor(fn.lineEnd || fn.lineStart)) }))
        .sort((a, b) => a.lineStart - b.lineStart || b.lineEnd - a.lineEnd);
    return spanTree(sorted).flatMap(floorsOf);
}

function sortedHunks(hunks: ReadonlyArray<AgentTraceHunk>): AgentTraceHunk[] {
    return hunks
        .filter((hunk) => Number.isFinite(hunk.oldStart) && Number.isFinite(hunk.newStart))
        .slice()
        .sort((a, b) => a.oldStart - b.oldStart);
}

/** A line of a hunk after it: exact for one the edit left alone, the matching line of the new text for a rewritten one. */
function lineInHunk(line: number, hunk: AgentTraceHunk): number {
    let old = hunk.oldStart;
    let now = hunk.newStart;
    for (const [keptOld, keptNew, count] of hunk.kept ?? []) {
        if (line < keptOld) { return now + Math.min(line - old, Math.max(0, keptNew - now - 1)); }
        if (line < keptOld + count) { return keptNew + line - keptOld; }
        old = keptOld + count;
        now = keptNew + count;
    }
    return Math.max(1, now + Math.min(line - old, Math.max(0, hunk.newStart + hunk.newLines - now - 1)));
}

/**
 * Where line `line` (numbering before an edit) ends up after it. A line the
 * edit rewrote lands on the matching line of the hunk's new text (clamped);
 * a line below a hunk moves by the hunk's growth.
 */
export function mapLineThrough(line: number, hunks: ReadonlyArray<AgentTraceHunk>): number {
    let delta = 0;
    for (const hunk of hunks) {
        const oldLines = Math.max(0, hunk.oldLines);
        const newLines = Math.max(0, hunk.newLines);
        if (oldLines === 0) {
            // A pure insertion after line `oldStart` (unified diff convention).
            if (line <= hunk.oldStart) { return line + delta; }
            delta += newLines;
            continue;
        }
        if (line < hunk.oldStart) { return line + delta; }
        if (line <= hunk.oldStart + oldLines - 1) {
            return lineInHunk(line, hunk);
        }
        delta += newLines - oldLines;
    }
    return Math.max(1, line + delta);
}

/** The lines a write hunk changed, new numbering: its added runs and removal points, else its whole new range. */
function hunkRanges(hunk: AgentTraceHunk): LineRange[] {
    const ranges: LineRange[] = [];
    for (const run of hunk.added ?? []) {
        if (Array.isArray(run) && run.length === 2) { ranges.push({ start: run[0], end: Math.max(run[0], run[1]) }); }
    }
    for (const at of hunk.removedAt ?? []) { ranges.push({ start: at, end: at }); }
    if (ranges.length === 0) {
        const start = Math.max(1, hunk.newStart);
        ranges.push({ start, end: start + Math.max(0, hunk.newLines - 1) });
    }
    return ranges;
}

function touchRanges(touch: AgentTraceLineTouch): LineRange[] {
    if (touch.hunks && touch.hunks.length > 0) { return touch.hunks.flatMap(hunkRanges); }
    if (Number.isFinite(touch.start)) {
        const start = Math.max(1, Math.floor(touch.start as number));
        return [{ start, end: Math.max(start, Math.floor(Number.isFinite(touch.end) ? touch.end as number : start)) }];
    }
    return [];
}

interface FileEdit {
    seq: number;
    hunks: AgentTraceHunk[];
}

/** Carries a range from the numbering after step `seq` to the file as it is now. */
function forward(range: LineRange, seq: number, edits: ReadonlyArray<FileEdit>): LineRange {
    let { start, end } = range;
    // The edits come in order: only those after the step count, read from the end.
    let first = edits.length;
    while (first > 0 && edits[first - 1].seq > seq) { first -= 1; }
    for (const edit of edits.slice(first)) {
        start = mapLineThrough(start, edit.hunks);
        end = mapLineThrough(end, edit.hunks);
    }
    return { start, end: Math.max(start, end) };
}

function overlapping(floors: ReadonlyArray<AgentFlowFloor>, ranges: ReadonlyArray<LineRange>): number[] {
    const hit: number[] = [];
    floors.forEach((floor, index) => {
        if (ranges.some((range) => range.start <= floor.lineEnd && range.end >= floor.lineStart)) { hit.push(index); }
    });
    return hit;
}

interface FileTouch {
    seq: number;
    kind: string;
    touch: AgentTraceLineTouch;
}

/** The runs a write added, in the file's numbering now. */
function addedNow(touch: AgentTraceLineTouch, seq: number, edits: ReadonlyArray<FileEdit>): LineRange[] {
    return (touch.hunks ?? []).flatMap((hunk) => (hunk.added ?? []).map(([start, end]) => forward({ start, end }, seq, edits)));
}

/** True when a write at `seq` added the floor's signature line without removing its name. */
function writeBuilds(floor: AgentFlowFloor, seq: number, added: LineRange[], removed: Set<string>): boolean {
    if (floor.diedStep !== undefined) { return false; }
    if (floor.bornStep >= 0 && floor.bornStep <= seq) { return false; }
    const signatureAdded = added.some((range) => range.start <= floor.lineStart && range.end >= floor.lineStart);
    return signatureAdded && !removed.has(functionIdentifier(floor.name));
}

/** The new functions: signature line added by a write that did not remove the name. */
function markBorn(floors: AgentFlowFloor[], touches: ReadonlyArray<FileTouch>, edits: ReadonlyArray<FileEdit>, createdBy: number): void {
    if (createdBy >= 0) {
        // A file the agent created: every function it has was written by the session.
        for (const floor of floors) { floor.bornStep = createdBy; }
    }
    for (const { seq, kind, touch } of touches) {
        if (kind !== 'write' || !touch.hunks?.length) { continue; }
        const removed = new Set(touch.removedIdentifiers ?? []);
        const added = addedNow(touch, seq, edits);
        for (const floor of floors) {
            if (writeBuilds(floor, seq, added, removed)) { floor.bornStep = seq; }
        }
    }
}

/**
 * Floors for the functions the session removed: a write whose removed lines
 * defined a function the file no longer has. The floor stands from when the
 * function was written (a write that defined it, the file's creation, or
 * before the session) until the step that removed it, at the point where it
 * was. A name defined again later is a rewrite, not a removal.
 */
function removedFloors(
    spans: ReadonlyArray<AgentFlowFunctionSpan>,
    touches: ReadonlyArray<FileTouch>,
    edits: ReadonlyArray<FileEdit>,
    createdBy: number,
): AgentFlowFloor[] {
    const alive = new Set(spans.map((fn) => functionIdentifier(fn.name)));
    const definedAt = new Map<string, number>();
    const out: AgentFlowFloor[] = [];
    for (const { seq, kind, touch } of touches) {
        if (kind !== 'write') { continue; }
        const { readded, removals } = definitionChanges(touch, alive);
        for (const [name, at] of removals) {
            if (out.some((floor) => floor.name === name && floor.diedStep === seq)) { continue; }
            out.push(dyingFloor(name, at, seq, edits, definedAt.get(name) ?? bornWithFile(createdBy, seq)));
            definedAt.delete(name);
        }
        for (const name of readded) { if (!definedAt.has(name)) { definedAt.set(name, seq); } }
    }
    return out;
}

/** The functions a write re-adds, and the ones it removes for good (gone at the end, not re-added). */
function definitionChanges(touch: AgentTraceLineTouch, alive: ReadonlySet<string>): { readded: Set<string>; removals: Array<[string, number]> } {
    const hunks = touch.hunks ?? [];
    const readded = new Set(hunks.flatMap((hunk) => (hunk.addedDefs ?? []).map(([name]) => name)));
    const removals = hunks.flatMap((hunk) => hunk.removedDefs ?? []).filter(([name]) => !alive.has(name) && !readded.has(name));
    return { readded, removals };
}

/** A function with no recorded definition was born with its file, when the file was created earlier. */
function bornWithFile(createdBy: number, seq: number): number {
    return createdBy >= 0 && createdBy < seq ? createdBy : -1;
}

/** The floor of a function removed at `seq`, at its removal point in today's numbering. */
function dyingFloor(name: string, at: number, seq: number, edits: ReadonlyArray<FileEdit>, born: number): AgentFlowFloor {
    const point = forward({ start: at, end: at }, seq, edits).start;
    return { name, lineStart: point, lineEnd: point, bornStep: born, diedStep: seq };
}

/** Records that step `seq` touched `floors` of `file` (merging touches of the same file). */
function addStepFloors(stepFloors: Map<number, AgentFlowStepFloors[]>, seq: number, file: number, floors: number[]): void {
    const list = stepFloors.get(seq) ?? [];
    const existing = list.find((entry) => entry.file === file);
    const merged = existing ? [...new Set([...existing.floors, ...floors])] : floors;
    merged.sort((a, b) => a - b);
    if (existing) { existing.floors = merged; } else { list.push({ file, floors: merged }); }
    stepFloors.set(seq, list);
}

/** Every file's line touches in step order, read in one pass over the session. */
function touchesByFile(steps: ReadonlyArray<FloorStepInput>, files: ReadonlyArray<AgentFlowFile>): Map<string, FileTouch[]> {
    const indexByPath = new Map(files.map((file) => [file.path, file.index]));
    const byFile = new Map<string, FileTouch[]>();
    for (const step of steps) {
        for (const touch of step.lineTouches) {
            const index = indexByPath.get(touch.path);
            if (index === undefined || !step.files.includes(index)) { continue; }
            const list = byFile.get(touch.path) ?? [];
            list.push({ seq: step.seq, kind: step.kind, touch });
            byFile.set(touch.path, list);
        }
    }
    for (const list of byFile.values()) { list.sort((a, b) => a.seq - b.seq); }
    return byFile;
}

/**
 * Functions by path, exact first. The agent's spelling of a path and the
 * disk's can differ in case (Windows, macOS): an exact miss falls back to a
 * case-insensitive match, or that building never gets its floors (#465).
 */
function functionLookup(
    functionsByPath: ReadonlyMap<string, ReadonlyArray<AgentFlowFunctionSpan>>,
): (filePath: string | undefined) => ReadonlyArray<AgentFlowFunctionSpan> | undefined {
    const folded = new Map<string, ReadonlyArray<AgentFlowFunctionSpan>>();
    for (const [key, value] of functionsByPath) {
        if (!folded.has(key.toLowerCase())) { folded.set(key.toLowerCase(), value); }
    }
    return (filePath) => (filePath === undefined ? undefined : functionsByPath.get(filePath) ?? folded.get(filePath.toLowerCase()));
}

/**
 * A file's functions now. A file moved away keeps, until the move, the
 * functions its new path has; a path gone from disk answers [] (#465), which
 * means "nothing here", so the new path's functions still win.
 */
function functionsOfFile(
    lookup: (filePath: string | undefined) => ReadonlyArray<AgentFlowFunctionSpan> | undefined,
    file: AgentFlowFile,
    files: AgentFlowFile[],
    movedTo: ReadonlyMap<number, number>,
): ReadonlyArray<AgentFlowFunctionSpan> | undefined {
    const own = lookup(file.path);
    const moved = movedTo.get(file.index);
    if (own?.length || moved === undefined) { return own; }
    return lookup(files[moved]?.path) ?? own;
}

/**
 * Gives every file with known functions its floors (in place) and returns
 * which floors each step touched. `createdBy` maps a file index to the seq of
 * the step that created the file.
 */
export function buildFloors(
    files: AgentFlowFile[],
    steps: ReadonlyArray<FloorStepInput>,
    functionsByPath: ReadonlyMap<string, ReadonlyArray<AgentFlowFunctionSpan>>,
    createdBy: ReadonlyMap<number, number> = new Map(),
    movedTo: ReadonlyMap<number, number> = new Map(),
): FloorsResult {
    const stepFloors = new Map<number, AgentFlowStepFloors[]>();
    let floorCount = 0;
    let tooMany = 0;
    const lookup = functionLookup(functionsByPath);
    const touches = touchesByFile(steps, files);
    for (const file of files) {
        const functions = functionsOfFile(lookup, file, files, movedTo);
        const spans = functions ? floorFunctions(functions) : [];
        if (spans.length === 0) { continue; }
        if (spans.length > MAX_FLOORS_PER_FILE || floorCount + spans.length > MAX_FLOORS_TOTAL) { tooMany += 1; continue; }
        file.floors = fileFloors(file, spans, touches.get(file.path) ?? [], createdBy.get(file.index) ?? -1, stepFloors);
        floorCount += spans.length;
    }
    return { stepFloors, floorCount, tooMany };
}

/** One file's floors, recording which of them each step touched into `stepFloors`. */
function fileFloors(
    file: AgentFlowFile,
    spans: AgentFlowFunctionSpan[],
    touches: ReadonlyArray<FileTouch>,
    createdBy: number,
    stepFloors: Map<number, AgentFlowStepFloors[]>,
): AgentFlowFloor[] {
    const edits: FileEdit[] = touches
        .filter((entry) => entry.kind === 'write' && entry.touch.hunks?.length)
        .map((entry) => ({ seq: entry.seq, hunks: sortedHunks(entry.touch.hunks ?? []) }));
    const floors: AgentFlowFloor[] = spans.map((fn) => ({ name: fn.name, lineStart: fn.lineStart, lineEnd: fn.lineEnd, bornStep: -1 }));
    markBorn(floors, touches, edits, createdBy);
    floors.push(...removedFloors(spans, touches, edits, createdBy));
    floors.sort((a, b) => a.lineStart - b.lineStart || (a.diedStep ?? Infinity) - (b.diedStep ?? Infinity));
    for (const { seq, touch } of touches) {
        const ranges = touchRanges(touch).map((range) => forward(range, seq, edits));
        if (ranges.length === 0) { continue; }
        const hit = overlapping(floors, ranges).filter((index) => !(floors[index].diedStep !== undefined && (floors[index].diedStep as number) <= seq));
        // The floors this step built are part of what it wrote.
        floors.forEach((floor, index) => { if (floor.bornStep === seq && !hit.includes(index)) { hit.push(index); } });
        addStepFloors(stepFloors, seq, file.index, hit);
    }
    return floors;
}
