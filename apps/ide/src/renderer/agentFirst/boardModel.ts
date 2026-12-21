import { groupBoard, latestStep, orderPermissionOptions, pendingPermission, type BoardColumn, type BoardColumnId, type BoardPendingPermission, type BoardStep, type BoardStepKind } from '@codexr/core/agent-board/agentBoard';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentSessionState, ProjectSessions, SessionSummary } from '../../shared/agentSession.ts';

/**
 * #530 (O27): the IDE half of the agent board's model. The grouping, order,
 * latest step and keyboard moves are the core's (`core/agent-board`); this
 * joins them with the IDE's session types and its words. No DOM.
 */

/** The board is one editor tab, whatever the window shows. */
export const BOARD_TAB_ID = 'board:agents';

/** Throttle of the board's redraws and reloads while agents stream events, ms. */
export const BOARD_THROTTLE_MS = 300;

export interface BoardCard {
    readonly id: string;
    readonly title: string;
    readonly status: SessionSummary['status'];
    readonly unread: boolean;
    readonly updatedAt: string;
    readonly agentName: string;
    readonly projectName: string;
    readonly projectRoot: string;
    /** The project open in this window: its chats open here; another project's open the folder first. */
    readonly current: boolean;
    readonly step: BoardStep | null;
    /** The approval the card answers inline, only while the chat waits for one. */
    readonly permission: BoardPendingPermission | null;
}

const COLUMN_KEYS: Readonly<Record<BoardColumnId, MessageKey>> = {
    approval: 'board.column.approval',
    working: 'board.column.working',
    done: 'board.column.done',
    error: 'board.column.error',
    idle: 'board.column.idle',
};

const STEP_KEYS: Readonly<Record<BoardStepKind, MessageKey>> = {
    permission: 'board.step.permission',
    tool: 'board.step.tool',
    plan: 'board.step.plan',
    message: 'board.step.message',
};

export function columnLabel(id: BoardColumnId): string {
    return t(COLUMN_KEYS[id]);
}

/** What the step line is, for screen readers ("Running tool: Read a.ts"). */
export function stepLabel(step: BoardStep): string {
    return t(STEP_KEYS[step.kind], { text: step.text });
}

/** Whether the board needs the chat's transcript: only cards outside the collapsed idle column show a step. */
export function needsDetail(session: Pick<SessionSummary, 'status' | 'unread'>): boolean {
    return session.status !== 'idle' || session.unread;
}

/**
 * The board's columns from the projects list and the transcripts read so far
 * (`details`, by chat id). A detail older than the summary still gives its
 * step; the approval comes only from a chat that waits now.
 */
export function buildBoard(projects: readonly ProjectSessions[], details: ReadonlyMap<string, Pick<AgentSessionState, 'items' | 'plan'>>): BoardColumn<BoardCard>[] {
    const cards: BoardCard[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            const detail = needsDetail(session) ? details.get(session.id) : undefined;
            const permission = session.status === 'awaiting' && detail ? pendingPermission(detail.items) : null;
            cards.push({
                id: session.id,
                title: session.title,
                status: session.status,
                unread: session.unread,
                updatedAt: session.updatedAt,
                agentName: session.agentName,
                projectName: project.name,
                projectRoot: project.root,
                current: project.current,
                step: detail ? latestStep(detail.items, detail.plan) : null,
                permission: permission ? { ...permission, options: orderPermissionOptions(permission.options) } : null,
            });
        }
    }
    return groupBoard(cards);
}

/**
 * The chats whose transcript should be read again: those the board shows a
 * step for, whose summary moved since the copy it has (or that it has none of).
 */
export function staleDetails(projects: readonly ProjectSessions[], details: ReadonlyMap<string, Pick<AgentSessionState, 'updatedAt'>>): string[] {
    const ids: string[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            if (needsDetail(session) && details.get(session.id)?.updatedAt !== session.updatedAt) {
                ids.push(session.id);
            }
        }
    }
    return ids;
}

/** Whether an event of a chat changes the board's columns (the list must be read again), not only a card's step. */
export function movesColumns(type: string): boolean {
    return type === 'status' || type === 'turn-end' || type === 'title' || type === 'permission' || type === 'permission-resolved' || type === 'user' || type === 'read';
}

/**
 * #537: of the chats a `sessions-activity` message names, those whose
 * transcript the board should read again: the ones it lists and shows a step
 * for. Chats it does not list yet arrive with the next `sessions-changed`.
 */
export function activityToRead(projects: readonly ProjectSessions[], sessionIds: readonly string[]): string[] {
    const wanted = new Set(sessionIds);
    const ids: string[] = [];
    for (const project of projects) {
        for (const session of project.sessions) {
            if (wanted.has(session.id) && needsDetail(session)) {
                ids.push(session.id);
            }
        }
    }
    return ids;
}
