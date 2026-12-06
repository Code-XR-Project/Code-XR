import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boardColumnOf, boardMove, compareBoardCards, groupBoard, latestStep, oneLine, orderPermissionOptions, pendingPermission, type BoardTranscriptItem } from '@codexr/core/agent-board/agentBoard';
import { applySessionEvent, changesAgentStep, emptySession, type AgentSessionState, type ProjectSessions, type SessionSummary } from '../src/shared/agentSession.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import { BOARD_TAB_ID, activityToRead, buildBoard, columnLabel, movesColumns, needsDetail, staleDetails, stepLabel } from '../src/renderer/agentFirst/boardModel.ts';
import { chatIdOf } from '../src/renderer/agentFirst/agentWorkbenchModel.ts';
import { changesIdOf } from '../src/renderer/agentFirst/changesModel.ts';

/** #530 (O27): the agent board: columns, order, the latest step, inline approvals and arrow keys. */

afterEach(() => setLocale('en'));

const at = (minute: number): string => `2026-12-05T10:${String(minute).padStart(2, '0')}:00.000Z`;

function summary(overrides: Partial<SessionSummary>): SessionSummary {
    return {
        id: 's', title: 'Chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p',
        createdAt: at(0), updatedAt: at(0), status: 'idle', unread: false, pendingChanges: 0,
        ...overrides,
    };
}

const ALLOW_REJECT = [
    { id: 'no', name: 'Reject', kind: 'reject_once' },
    { id: 'yes', name: 'Allow', kind: 'allow_once' },
    { id: 'always', name: 'Always allow', kind: 'allow_always' },
] as const;

describe('board columns (#530)', () => {
    it('places a chat by its status and whether it was read', () => {
        assert.equal(boardColumnOf({ status: 'awaiting', unread: false }), 'approval');
        assert.equal(boardColumnOf({ status: 'running', unread: true }), 'working');
        assert.equal(boardColumnOf({ status: 'idle', unread: true }), 'done');
        assert.equal(boardColumnOf({ status: 'idle', unread: false }), 'idle');
        assert.equal(boardColumnOf({ status: 'error', unread: true }), 'error');
        // A failure keeps its status until the next turn: once read it rests in Idle.
        assert.equal(boardColumnOf({ status: 'error', unread: false }), 'idle');
    });

    it('keeps every column, in board order, each newest first with a stable tie-break', () => {
        const columns = groupBoard([
            { id: 'b', title: 'Beta', status: 'running', unread: false, updatedAt: at(5) },
            { id: 'a', title: 'Alpha', status: 'running', unread: false, updatedAt: at(5) },
            { id: 'c', title: 'Gamma', status: 'running', unread: false, updatedAt: at(9) },
            { id: 'x', title: 'X', status: 'idle', unread: false, updatedAt: 'not a date' },
        ]);
        assert.deepEqual(columns.map((column) => column.id), ['approval', 'working', 'done', 'error', 'idle']);
        assert.deepEqual(columns[1]?.cards.map((card) => card.id), ['c', 'a', 'b']);
        assert.deepEqual(columns[4]?.cards.map((card) => card.id), ['x']);
        assert.equal(compareBoardCards({ id: 'a', title: 'T', status: 'idle', unread: false, updatedAt: at(1) }, { id: 'b', title: 'T', status: 'idle', unread: false, updatedAt: at(1) }), -1);
    });
});

describe('the latest step (#530)', () => {
    it('prefers the approval waited for, then a running tool, then the plan, then the last tool, then the answer', () => {
        const answer: BoardTranscriptItem = { kind: 'assistant', text: 'Done.\nAll   tests pass.' };
        const doneTool: BoardTranscriptItem = { kind: 'tool', id: 't1', title: 'Read src/a.ts', status: 'completed' };
        const runningTool: BoardTranscriptItem = { kind: 'tool', id: 't2', title: 'npm test', status: 'in_progress' };
        const ask: BoardTranscriptItem = { kind: 'permission', id: 'p1', title: 'Run rm -rf build?', options: ALLOW_REJECT };
        const plan = [{ content: 'Write the tests', status: 'in_progress' }] as const;
        assert.deepEqual(latestStep([answer]), { kind: 'message', text: 'Done. All tests pass.' });
        assert.deepEqual(latestStep([doneTool, answer]), { kind: 'tool', text: 'Read src/a.ts' });
        assert.deepEqual(latestStep([doneTool, answer], plan), { kind: 'plan', text: 'Write the tests' });
        assert.deepEqual(latestStep([runningTool, doneTool], plan), { kind: 'tool', text: 'npm test' });
        assert.deepEqual(latestStep([runningTool, ask], plan), { kind: 'permission', text: 'Run rm -rf build?' });
        assert.equal(latestStep([{ kind: 'user' }, { kind: 'assistant', text: '  ' }]), null);
    });

    it('cuts a long step to one line', () => {
        const text = oneLine(`${'word '.repeat(60)}`, 20);
        assert.equal(text.length <= 20, true);
        assert.match(text, /…$/);
        assert.equal(oneLine('a\n\tb'), 'a b');
    });

    it('offers the oldest open approval, with allow options before reject options', () => {
        const items: BoardTranscriptItem[] = [
            { kind: 'permission', id: 'old', title: 'Edit a.ts?', options: ALLOW_REJECT, outcome: 'yes' },
            { kind: 'permission', id: 'p2', title: 'Run npm test?', options: ALLOW_REJECT },
            { kind: 'permission', id: 'p3', title: 'Run npm run build?', options: ALLOW_REJECT },
        ];
        assert.equal(pendingPermission(items)?.requestId, 'p2');
        assert.equal(pendingPermission([{ kind: 'permission', id: 'p', title: 'x', options: [] }]), null);
        assert.deepEqual(orderPermissionOptions(ALLOW_REJECT).map((option) => option.id), ['yes', 'always', 'no']);
    });
});

describe('moving among cards (#530)', () => {
    const counts = [2, 0, 3, 1];
    it('moves within a column and clamps at its ends', () => {
        assert.deepEqual(boardMove('ArrowDown', { column: 0, row: 0 }, counts), { column: 0, row: 1 });
        assert.equal(boardMove('ArrowDown', { column: 0, row: 1 }, counts), null);
        assert.equal(boardMove('ArrowUp', { column: 0, row: 0 }, counts), null);
        assert.deepEqual(boardMove('End', { column: 2, row: 0 }, counts), { column: 2, row: 2 });
        assert.deepEqual(boardMove('Home', { column: 2, row: 2 }, counts), { column: 2, row: 0 });
    });

    it('skips empty columns sideways and keeps the row where it can', () => {
        assert.deepEqual(boardMove('ArrowRight', { column: 0, row: 1 }, counts), { column: 2, row: 1 });
        assert.deepEqual(boardMove('ArrowRight', { column: 2, row: 2 }, counts), { column: 3, row: 0 });
        assert.equal(boardMove('ArrowRight', { column: 3, row: 0 }, counts), null);
        assert.deepEqual(boardMove('ArrowLeft', { column: 2, row: 2 }, counts), { column: 0, row: 1 });
        assert.deepEqual(boardMove('Home', { column: 3, row: 0 }, counts, true), { column: 0, row: 0 });
        assert.deepEqual(boardMove('End', { column: 0, row: 0 }, counts, true), { column: 3, row: 0 });
        assert.equal(boardMove('a', { column: 0, row: 0 }, counts), null);
        assert.equal(boardMove('ArrowDown', { column: 1, row: 0 }, counts), null);
    });
});

describe('the IDE board model (#530)', () => {
    const projects: ProjectSessions[] = [
        { root: '/shop', name: 'shop', current: true, sessions: [
            summary({ id: 'ask', title: 'Add login', status: 'awaiting', updatedAt: at(3) }),
            summary({ id: 'work', title: 'Fix tests', status: 'running', updatedAt: at(4) }),
            summary({ id: 'quiet', title: 'Old', updatedAt: at(1) }),
        ] },
        { root: '/blog', name: 'blog', current: false, sessions: [summary({ id: 'fail', title: 'Deploy', status: 'error', unread: true, agentName: 'Codex', workspaceRoot: '/blog', updatedAt: at(2) })] },
    ];

    function stateOf(id: string, events: Parameters<typeof applySessionEvent>[1][]): AgentSessionState {
        let state = emptySession({ id, title: id, agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/shop', createdAt: at(0), updatedAt: at(0) });
        for (const event of events) {
            state = applySessionEvent(state, event);
        }
        return state;
    }

    it('builds cards with project, agent, step and the inline approval', () => {
        const details = new Map([
            ['ask', stateOf('ask', [{ type: 'user', id: 'u', text: 'go', at: at(0) }, { type: 'permission', id: 'p1', title: 'Edit src/login.ts?', options: ALLOW_REJECT }])],
            ['work', stateOf('work', [{ type: 'tool', id: 't', title: 'npm test', status: 'in_progress' }])],
            ['quiet', stateOf('quiet', [{ type: 'tool', id: 't', title: 'never shown', status: 'in_progress' }])],
        ]);
        const columns = buildBoard(projects, details);
        const [approval, working, , error, idle] = columns;
        const ask = approval?.cards[0];
        assert.equal(ask?.projectName, 'shop');
        assert.equal(ask?.current, true);
        assert.deepEqual(ask?.step, { kind: 'permission', text: 'Edit src/login.ts?' });
        assert.deepEqual(ask?.permission?.options.map((option) => option.name), ['Allow', 'Always allow', 'Reject']);
        assert.equal(ask?.permission?.requestId, 'p1');
        assert.deepEqual(working?.cards[0]?.step, { kind: 'tool', text: 'npm test' });
        assert.equal(working?.cards[0]?.permission, null);
        assert.equal(error?.cards[0]?.projectRoot, '/blog');
        assert.equal(error?.cards[0]?.current, false);
        assert.equal(error?.cards[0]?.step, null, 'no transcript read yet');
        // The collapsed Idle column shows no step, so its transcripts are never read.
        assert.equal(idle?.cards[0]?.step, null);
    });

    it('drops the approval once the chat no longer waits', () => {
        const details = new Map([['ask', stateOf('ask', [{ type: 'permission', id: 'p1', title: 'Edit?', options: ALLOW_REJECT }])]]);
        const moved = projects.map((project) => ({ ...project, sessions: project.sessions.map((session) => (session.id === 'ask' ? { ...session, status: 'running' as const } : session)) }));
        assert.equal(buildBoard(moved, details)[1]?.cards.find((card) => card.id === 'ask')?.permission, null);
    });

    it('reads again only the shown chats whose summary moved', () => {
        assert.deepEqual(staleDetails(projects, new Map()), ['ask', 'work', 'fail']);
        assert.deepEqual(staleDetails(projects, new Map([['ask', { updatedAt: at(3) }], ['work', { updatedAt: at(1) }]])), ['work', 'fail']);
        assert.equal(needsDetail({ status: 'idle', unread: false }), false);
        assert.equal(needsDetail({ status: 'error', unread: false }), true);
    });

    it('reloads the list only for events that can move a card between columns', () => {
        for (const type of ['status', 'permission', 'permission-resolved', 'turn-end', 'read', 'title', 'user']) {
            assert.equal(movesColumns(type), true, type);
        }
        for (const type of ['tool', 'plan', 'assistant-chunk', 'usage']) {
            assert.equal(movesColumns(type), false, type);
        }
    });

    it('has a tab id no other tab resolver claims', () => {
        assert.equal(chatIdOf(BOARD_TAB_ID), null);
        assert.equal(changesIdOf(BOARD_TAB_ID), null);
    });

    it('speaks English and Spanish', () => {
        assert.equal(columnLabel('approval'), 'Needs approval');
        // #540: the column says "Failed", as the Chats view's status does.
        assert.equal(columnLabel('error'), 'Failed');
        assert.equal(stepLabel({ kind: 'tool', text: 'npm test' }), 'Tool: npm test');
        setLocale('es');
        assert.equal(columnLabel('approval'), 'Necesita aprobación');
        assert.equal(columnLabel('idle'), 'Inactivo');
        assert.equal(columnLabel('error'), 'Con error');
        assert.equal(stepLabel({ kind: 'plan', text: 'x' }), 'Paso del plan: x');
    });
});

describe('board updates from session activity, not polling (#537)', () => {
    it('reads again only the listed chats it shows a step for', () => {
        const projects: ProjectSessions[] = [{
            root: '/p', name: 'p', current: false,
            sessions: [summary({ id: 'work', status: 'running' }), summary({ id: 'rest' }), summary({ id: 'done', unread: true })],
        }];
        assert.deepEqual(activityToRead(projects, ['work', 'rest', 'done', 'unknown']), ['work', 'done']);
        assert.deepEqual(activityToRead(projects, []), []);
    });

    it('names the events that move a card\'s step', () => {
        assert.equal(changesAgentStep('tool'), true);
        assert.equal(changesAgentStep('plan'), true);
        assert.equal(changesAgentStep('assistant-chunk'), true);
        assert.equal(changesAgentStep('usage'), false);
        assert.equal(changesAgentStep('terminal-output'), false);
    });
});
