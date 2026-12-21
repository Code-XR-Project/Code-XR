import { startsTurn, type AgentSessionState, type ToolKind, type TranscriptItem } from '../../shared/agentSession.ts';
import { MAX_HIGHLIGHT_FILES, MAX_HIGHLIGHT_FUNCTIONS, type SceneHighlightFile } from '../../shared/sceneHighlight.ts';
import { workspaceRelative } from '../chatFootprint.ts';

/**
 * #541 (O38): what "Show in scene" sends for a finished turn: the files the
 * turn edited, as workspace paths, and the functions its metric delta names
 * (#520). Built from the transcript alone (the turn's diffs and the locations
 * of its edit tools, as the agent reported them, plus the files and functions
 * of its metric delta). Pure, so it is unit-tested.
 */

const EDIT_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'delete', 'move']);

/** Where the turn ending at `turnEndIndex` starts: the user message before it, or 0. */
export function turnStartOf(items: readonly TranscriptItem[], turnEndIndex: number): number {
    for (let cursor = Math.min(turnEndIndex, items.length) - 1; cursor >= 0; cursor -= 1) {
        if (startsTurn(items[cursor])) {
            return cursor;
        }
    }
    return 0;
}

/** The index of the last finished turn's `turn-end`, or -1. */
export function lastTurnEndIndex(items: readonly TranscriptItem[]): number {
    for (let index = items.length - 1; index >= 0; index -= 1) {
        if (items[index]?.kind === 'turn-end') {
            return index;
        }
    }
    return -1;
}

/**
 * The files (and functions) of the turn whose `turn-end` is at
 * `turnEndIndex`, in the order the turn touched them. A worktree chat's paths
 * map onto the same paths of the project, which is what the scene shows.
 */
export function turnHighlightFiles(
    state: Pick<AgentSessionState, 'items' | 'workspaceRoot' | 'worktree'>,
    turnEndIndex: number,
): SceneHighlightFile[] {
    const end = state.items[turnEndIndex];
    if (!end || end.kind !== 'turn-end') {
        return [];
    }
    const roots = [state.worktree?.cwd, state.workspaceRoot].filter((root): root is string => typeof root === 'string' && root !== '');
    const order: string[] = [];
    const functions = new Map<string, Set<string>>();
    const add = (path: string | null): void => {
        if (path !== null && !functions.has(path) && order.length < MAX_HIGHLIGHT_FILES) {
            order.push(path);
            functions.set(path, new Set());
        }
    };
    for (const item of state.items.slice(turnStartOf(state.items, turnEndIndex), turnEndIndex)) {
        if (item.kind !== 'tool' || item.status === 'failed') {
            continue;
        }
        for (const block of item.content) {
            if (block.type === 'diff') {
                add(workspaceRelative(block.path, roots));
            }
        }
        if (EDIT_KINDS.has(item.toolKind)) {
            for (const location of item.locations) {
                add(workspaceRelative(location.path, roots));
            }
        }
    }
    const delta = end.metricDelta;
    for (const file of delta?.files ?? []) {
        add(workspaceRelative(file.path, roots));
    }
    for (const fn of delta?.functions ?? []) {
        if (fn.status === 'removed') {
            continue;
        }
        const path = workspaceRelative(fn.path, roots);
        add(path);
        const names = path === null ? undefined : functions.get(path);
        if (names && names.size < MAX_HIGHLIGHT_FUNCTIONS) {
            names.add(fn.name);
        }
    }
    return order.map((path) => {
        const names = [...(functions.get(path) ?? [])];
        return names.length > 0 ? { path, functions: names } : { path };
    });
}
