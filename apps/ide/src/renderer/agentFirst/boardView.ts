import { boardMove, type BoardColumn } from '@codexr/core/agent-board/agentBoard';
import { t } from '../../shared/i18n/i18n.ts';
import type { AgentSessionMessage, AgentSessionsApi, AgentSessionState, ProjectSessions } from '../../shared/agentSession.ts';
import { el } from '../dom.ts';
import { applySessionEvent } from '../../shared/agentSession.ts';
import { BOARD_THROTTLE_MS, activityToRead, buildBoard, columnLabel, movesColumns, staleDetails, stepLabel, type BoardCard } from './boardModel.ts';
import { shortTime, statusLabel } from './sessionsModel.ts';

/**
 * #530 (O27): the agent board, an editor tab (`board:agents`) that shows every
 * chat of every project as a card in a column: Needs approval, Working, Done
 * (not read), Error (not read) and, collapsed, Idle. A card says what the
 * agent does now and opens its chat; a card that waits for an approval
 * answers it in place with the options the agent offered.
 *
 * It reads the same list as the Chats view (`listProjects`) and each shown
 * chat's transcript (`get`), and follows the same messages, throttled:
 * `sessions-changed` (broadcast to every window) reloads the list, the
 * events of the chats this window owns update their cards' steps directly,
 * and `sessions-activity` (#537: the other windows' chats moved on) reads
 * just those chats' transcripts again. Nothing polls.
 * The cards are one roving tab stop; the arrow keys move between them.
 */

export interface BoardViewDeps {
    readonly api: Pick<AgentSessionsApi, 'listProjects' | 'get' | 'respondPermission'>;
    /** Opens the chat (in this window's project), or switches the window to `root` first. */
    openChat(card: Pick<BoardCard, 'id' | 'projectRoot' | 'current'>): void;
    onStatus(message: string): void;
}

export interface BoardView {
    readonly element: HTMLElement;
    handle(message: AgentSessionMessage): void;
    refresh(): Promise<void>;
    show(): void;
    hide(): void;
    focus(): void;
    dispose(): void;
}

const IDLE_OPEN_KEY = 'codexr.agentFirst.boardIdleOpen';

export function createBoardView(deps: BoardViewDeps): BoardView {
    let projects: readonly ProjectSessions[] = [];
    const details = new Map<string, AgentSessionState>();
    let columns: BoardColumn<BoardCard>[] = [];
    let visible = false;
    let disposed = false;
    let renderTimer = 0;
    let refreshTimer = 0;
    let detailTimer = 0;
    /** #537: chats another window owns whose step changed, read again at the next throttle tick. */
    const toRead = new Set<string>();
    /** The card that holds the board's single Tab stop. */
    let focusId: string | null = null;
    /** Approvals answered from this board, until the list says they are gone (the buttons stay off meanwhile). */
    const answering = new Set<string>();
    let idleOpen = readIdleOpen();

    const grid = el('div', { className: 'af-board-grid', attrs: { 'data-testid': 'af-board-grid' } });
    const empty = el('p', { className: 'muted af-board-empty', text: t('board.empty'), attrs: { hidden: '' } });
    // #540: "Reading the chats" until the first list arrives, and a failed read says so in place, with Retry.
    const loadNote = el('p', { className: 'muted af-board-empty', text: t('board.loading'), attrs: { role: 'status', 'data-testid': 'af-board-status' } });
    const retry = el('button', { className: 'secondary-button af-small-button', text: t('chat.retry'), attrs: { type: 'button', hidden: '', 'data-testid': 'af-board-retry' } });
    let loaded = false;
    grid.hidden = true;
    const element = el('section', { className: 'af-board', attrs: { 'aria-label': t('board.label'), 'data-testid': 'af-board', tabindex: '-1' } }, [
        el('header', { className: 'af-board-head' }, [el('h2', { className: 'af-board-title', text: t('board.title') }), el('span', { className: 'muted small', text: t('board.hint') })]),
        loadNote,
        retry,
        empty,
        grid,
    ]);
    retry.addEventListener('click', () => {
        retry.hidden = true;
        loadNote.textContent = t('board.loading');
        firstLoad();
    });
    function firstLoad(): void {
        refresh().catch((error: unknown) => {
            if (loaded || disposed) {
                deps.onStatus(errorText(error));
                return;
            }
            loadNote.textContent = t('board.loadFailed', { error: errorText(error) });
            retry.hidden = false;
            retry.focus();
        });
    }

    // ---- Data ----------------------------------------------------------------
    async function refresh(): Promise<void> {
        const listed = await deps.api.listProjects();
        if (disposed) {
            return;
        }
        projects = listed;
        const known = new Set(listed.flatMap((project) => project.sessions.map((session) => session.id)));
        for (const id of details.keys()) {
            if (!known.has(id)) {
                details.delete(id);
            }
        }
        const stale = staleDetails(listed, details);
        await Promise.all(stale.map((id) => deps.api.get(id).then((state) => {
            details.set(id, state);
        }, () => undefined)));
        if (!disposed) {
            render();
        }
    }

    function refreshSoon(): void {
        if (refreshTimer || disposed) {
            return;
        }
        refreshTimer = window.setTimeout(() => {
            refreshTimer = 0;
            refresh().catch(() => undefined);
        }, BOARD_THROTTLE_MS);
    }

    function renderSoon(): void {
        if (renderTimer || disposed) {
            return;
        }
        renderTimer = window.setTimeout(() => {
            renderTimer = 0;
            render();
        }, BOARD_THROTTLE_MS);
    }

    /** #537: reads again the transcripts of the chats `sessions-activity` named (throttled; only those the board shows a step for). */
    function readActivitySoon(sessionIds: readonly string[]): void {
        // A hidden board catches up when shown: `refresh` reads every transcript whose chat moved since.
        if (!visible) {
            return;
        }
        for (const id of activityToRead(projects, sessionIds)) {
            toRead.add(id);
        }
        if (detailTimer || disposed || toRead.size === 0) {
            return;
        }
        detailTimer = window.setTimeout(() => {
            detailTimer = 0;
            const ids = [...toRead];
            toRead.clear();
            Promise.all(ids.map((id) => deps.api.get(id).then((state) => {
                details.set(id, state);
            }, () => undefined))).then(() => {
                if (!disposed) {
                    render();
                }
            }, () => undefined);
        }, BOARD_THROTTLE_MS);
    }

    // ---- Drawing -------------------------------------------------------------
    function render(): void {
        if (!loaded) {
            loaded = true;
            loadNote.hidden = true;
            retry.hidden = true;
        }
        // #540: the board itself holds the focus while its first list loads: the first card takes it then.
        const boardFocused = document.activeElement === element;
        const restore = element.contains(document.activeElement) ? focusId : null;
        columns = buildBoard(projects, details);
        for (const id of answering) {
            if (!columns.some((column) => column.cards.some((card) => card.permission?.requestId === id))) {
                answering.delete(id);
            }
        }
        const total = columns.reduce((sum, column) => sum + column.cards.length, 0);
        empty.hidden = total > 0;
        grid.hidden = total === 0;
        const nowMs = Date.now();
        grid.replaceChildren(...columns.map((column) => renderColumn(column, nowMs)));
        const cards = cardElements();
        if (!cards.some((card) => card.dataset['session'] === focusId)) {
            focusId = cards[0]?.dataset['session'] ?? null;
        }
        updateRoving();
        if (restore) {
            cards.find((card) => card.dataset['session'] === restore)?.focus();
        } else if (boardFocused) {
            cards.find((card) => card.dataset['session'] === focusId)?.focus();
        }
    }

    function renderColumn(column: BoardColumn<BoardCard>, nowMs: number): HTMLElement {
        const titleId = `af-board-col-${column.id}`;
        const list = el('ul', { className: 'af-board-cards', attrs: { 'aria-labelledby': titleId } }, column.cards.map((card) => renderCard(card, nowMs)));
        if (column.cards.length === 0) {
            list.append(el('li', { className: 'muted small af-board-none', text: t('board.column.empty') }));
        }
        const heading = [el('span', { className: 'af-board-col-name', text: columnLabel(column.id), attrs: { id: titleId } }), el('span', { className: 'af-badge', text: String(column.cards.length) })];
        if (column.id === 'idle') {
            const fold = el('details', { className: 'af-board-col', attrs: { 'data-column': column.id } }, [el('summary', { className: 'af-board-col-head' }, heading), list]);
            fold.open = idleOpen;
            fold.addEventListener('toggle', () => {
                idleOpen = fold.open;
                writeIdleOpen(idleOpen);
                if (!idleOpen && focusId && column.cards.some((card) => card.id === focusId)) {
                    focusId = cardElements()[0]?.dataset['session'] ?? null;
                }
                updateRoving();
            });
            return fold;
        }
        return el('section', { className: 'af-board-col', attrs: { 'data-column': column.id } }, [el('h3', { className: 'af-board-col-head' }, heading), list]);
    }

    function renderCard(card: BoardCard, nowMs: number): HTMLElement {
        const status = statusLabel(card);
        const open = el('button', {
            className: 'secondary-button af-small-button',
            text: t('board.openChat'),
            attrs: { type: 'button', title: card.current ? t('board.openChatTitle') : t('board.openOtherProject', { project: card.projectName }), 'data-testid': 'af-board-open' },
        });
        open.addEventListener('click', (event) => {
            event.stopPropagation();
            deps.openChat(card);
        });
        const step = card.step
            ? [el('p', { className: 'af-board-step', text: card.step.text, attrs: { 'data-kind': card.step.kind, title: stepLabel(card.step) } })]
            : [];
        const actions: HTMLElement[] = [];
        if (card.permission) {
            const permission = card.permission;
            const busy = answering.has(permission.requestId);
            for (const option of permission.options) {
                const allow = option.kind === 'allow_once' || option.kind === 'allow_always';
                const button = el('button', {
                    className: `${allow ? 'primary-button' : 'secondary-button'} af-small-button`,
                    text: option.name,
                    attrs: { type: 'button', 'data-kind': option.kind, 'data-testid': 'af-board-permission', 'aria-label': `${option.name}: ${permission.title}` },
                });
                button.disabled = busy;
                button.addEventListener('click', (event) => {
                    event.stopPropagation();
                    answer(card, permission.requestId, option.id);
                });
                actions.push(button);
            }
        }
        const item = el('li', {
            className: `af-board-card${card.unread ? ' is-unread' : ''}`,
            attrs: {
                tabindex: '-1',
                'data-session': card.id,
                'data-status': card.status,
                'data-testid': 'af-board-card',
                'aria-label': t('board.cardLabel', { title: card.title, status, project: card.projectName, agent: card.agentName }),
            },
        }, [
            el('div', { className: 'af-board-card-head' }, [
                el('span', { className: 'af-dot', attrs: { 'data-status': card.status, 'data-unread': String(card.unread), 'aria-hidden': 'true' } }),
                el('span', { className: 'af-board-card-title', text: card.title }),
                el('time', { className: 'muted small', text: shortTime(card.updatedAt, nowMs), attrs: { datetime: card.updatedAt } }),
            ]),
            el('p', { className: 'muted small af-board-card-sub', text: `${card.projectName} · ${card.agentName}` }),
            ...step,
            el('div', { className: 'af-board-card-actions' }, [...actions, el('span', { className: 'af-spacer' }), open]),
        ]);
        item.addEventListener('click', () => {
            focusId = card.id;
            updateRoving();
        });
        item.addEventListener('dblclick', () => deps.openChat(card));
        return item;
    }

    function answer(card: BoardCard, requestId: string, optionId: string): void {
        answering.add(requestId);
        // #540: the clicked button goes disabled, which would drop the focus to the page: it stays on the card.
        const host = element.querySelector<HTMLElement>(`.af-board-card[data-session="${CSS.escape(card.id)}"]`);
        if (host?.contains(document.activeElement)) {
            focusId = card.id;
            host.focus();
        }
        for (const button of element.querySelectorAll<HTMLButtonElement>(`[data-session="${CSS.escape(card.id)}"] [data-testid="af-board-permission"]`)) {
            button.disabled = true;
        }
        deps.api.respondPermission(card.id, requestId, optionId).catch((error: unknown) => {
            answering.delete(requestId);
            deps.onStatus(errorText(error));
            render();
        }).finally(() => refreshSoon());
    }

    // ---- Keyboard (roving tab stop) ------------------------------------------
    /** The cards that can take the focus, by column (the idle column only while open). */
    function navigable(): HTMLElement[][] {
        return columns.map((column) => {
            if (column.id === 'idle' && !idleOpen) {
                return [];
            }
            const host = grid.querySelector<HTMLElement>(`[data-column="${column.id}"]`);
            return host ? [...host.querySelectorAll<HTMLElement>('.af-board-card')] : [];
        });
    }

    function cardElements(): HTMLElement[] {
        return navigable().flat();
    }

    function updateRoving(): void {
        for (const card of grid.querySelectorAll<HTMLElement>('.af-board-card')) {
            const on = card.dataset['session'] === focusId;
            card.tabIndex = on ? 0 : -1;
            // The buttons of the card with the Tab stop are reachable with Tab; the others' only through their card.
            for (const button of card.querySelectorAll<HTMLButtonElement>('button')) {
                button.tabIndex = on ? 0 : -1;
            }
        }
    }

    grid.addEventListener('focusin', (event) => {
        const card = (event.target as HTMLElement | null)?.closest<HTMLElement>('.af-board-card');
        if (card && card.dataset['session'] !== focusId) {
            focusId = card.dataset['session'] ?? null;
            updateRoving();
        }
    });

    grid.addEventListener('keydown', (event) => {
        const target = event.target as HTMLElement | null;
        if (!target?.classList.contains('af-board-card')) {
            return;
        }
        if (event.key === 'Enter') {
            const card = columns.flatMap((column) => column.cards).find((candidate) => candidate.id === target.dataset['session']);
            if (card) {
                event.preventDefault();
                deps.openChat(card);
            }
            return;
        }
        const lists = navigable();
        const column = lists.findIndex((list) => list.includes(target));
        if (column < 0) {
            return;
        }
        const next = boardMove(event.key, { column, row: lists[column]?.indexOf(target) ?? 0 }, lists.map((list) => list.length), event.ctrlKey || event.metaKey);
        if (!next) {
            return;
        }
        const card = lists[next.column]?.[next.row];
        if (card) {
            event.preventDefault();
            focusId = card.dataset['session'] ?? null;
            updateRoving();
            card.focus();
        }
    });

    firstLoad();

    return {
        element,
        refresh,
        handle(message): void {
            if (disposed) {
                return;
            }
            if (message.kind === 'sessions-changed') {
                refreshSoon();
                return;
            }
            if (message.kind === 'sessions-activity') {
                readActivitySoon(message.sessionIds);
                return;
            }
            if (message.kind !== 'event') {
                return;
            }
            const detail = details.get(message.sessionId);
            if (detail) {
                details.set(message.sessionId, applySessionEvent(detail, message.event, message.updatedAt));
            }
            if (movesColumns(message.event.type)) {
                refreshSoon();
            } else if (detail) {
                renderSoon();
            }
        },
        show(): void {
            visible = true;
            refresh().catch(() => undefined);
        },
        hide(): void {
            visible = false;
        },
        focus(): void {
            const card = cardElements().find((candidate) => candidate.dataset['session'] === focusId) ?? cardElements()[0];
            (card ?? element).focus();
        },
        dispose(): void {
            disposed = true;
            window.clearTimeout(renderTimer);
            window.clearTimeout(refreshTimer);
            window.clearTimeout(detailTimer);
        },
    };
}

function readIdleOpen(): boolean {
    try {
        return localStorage.getItem(IDLE_OPEN_KEY) === 'true';
    } catch {
        return false;
    }
}

function writeIdleOpen(open: boolean): void {
    try {
        localStorage.setItem(IDLE_OPEN_KEY, String(open));
    } catch {
        // Remembering the fold is a convenience.
    }
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
