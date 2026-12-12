import type { FuturesApi, FuturesBoardState } from '../../shared/futures.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import {
    addRow, boardModel, canAddRow, canRemoveRow, defaultRows, letterOf, removeRow, startInputOf, TABLE_COLUMNS,
    type BoardModel, type FutureCardModel, type StrategyRow, type Tone,
} from './futuresBoardModel.ts';
import './futures.css';

/**
 * #1004: the Futures board, an editor tab (`futures:project`) beside the
 * agent board and Automations. "Explore a change" (the agent panel's button,
 * or the palette's "Alternative Futures: Explore a change...") opens the
 * start form at the top of it: the task, 2 to 4 strategies prefilled with the
 * core's defaults, and an optional test command. Then one card per future
 * (status, what its Claude Code chat is doing or that it waits for the
 * person's permission, tests, files) with Open chat / Open diff / Adopt, the
 * comparison table, the winners per criterion, the trade-offs and the
 * suggestion, and Cancel all / Discard all / Open in XR. Everything shown
 * comes from main's state (futuresBoardModel.ts derives it); nothing runs
 * here.
 */

export interface FuturesViewDeps {
    readonly api: FuturesApi;
    openChat(chatId: string): void;
    /** The future's diff: its chat's Changes view, on the future's worktree. */
    openDiff(chatId: string, title: string): void;
    openInXr(): void;
    confirm(message: string): Promise<boolean>;
    onStatus(message: string): void;
}

export interface FuturesView {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
    /** Opens the start form (when no session is open). */
    showForm(): void;
    focus(): void;
    dispose(): void;
}

const ICONS = {
    branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    chat: 'M4 5h16v11H8l-4 4z',
    diff: 'M8 4v16M16 4v16M4 8h8M12 16h8',
    check: 'M5 12l5 5 9-11',
    stop: 'M6 6h12v12H6z',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    xr: 'M3 8h18v8h-6l-3-3-3 3H3z',
    plus: 'M12 5v14M5 12h14',
    minus: 'M5 12h14',
    info: 'M12 8h.01M11 12h1v5h1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
};

const TONE_CLASS: Readonly<Record<Tone, string>> = { neutral: '', accent: 'is-accent', ok: 'is-ok', warn: 'is-warn', crit: 'is-crit' };

function button(text: string, className: string, testId: string, iconPath?: string): HTMLButtonElement {
    return el('button', { className: `ui-button ${className}`, attrs: { type: 'button', 'data-testid': testId } }, [...(iconPath ? [icon(iconPath)] : []), el('span', { text })]);
}

function badge(text: string, tone: Tone, testId?: string): HTMLElement {
    return el('span', { className: `ui-badge ${TONE_CLASS[tone]}`.trim(), text, attrs: testId ? { 'data-testid': testId } : {} });
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/** Builds the board's DOM from the model; exported so a static render (the screenshot fixture) draws the same nodes. */
export function renderBoardSession(model: BoardModel, actions: {
    openChat(card: FutureCardModel): void;
    openDiff(card: FutureCardModel): void;
    adopt(card: FutureCardModel): void;
    cancelAll(): void;
    discardAll(): void;
    openInXr(): void;
    explore(): void;
}): HTMLElement[] {
    const session = model.session;
    if (!session) {
        return [];
    }
    const [firstLine, ...rest] = session.task.split(/\r?\n/);
    const openXr = button(t('futures.openInXr'), 'is-sm', 'fx-open-xr', ICONS.xr);
    openXr.addEventListener('click', () => actions.openInXr());
    const cancelAll = button(t('futures.cancelAll'), 'is-ghost is-sm', 'fx-cancel-all', ICONS.stop);
    cancelAll.hidden = !model.canCancelAll;
    cancelAll.addEventListener('click', () => actions.cancelAll());
    const discardAll = button(t('futures.discardAll'), 'is-ghost is-sm is-danger', 'fx-discard-all', ICONS.trash);
    discardAll.hidden = !model.canDiscardAll;
    discardAll.addEventListener('click', () => actions.discardAll());
    const explore = button(t('futures.newExploration'), 'is-primary is-sm', 'fx-new', ICONS.plus);
    explore.hidden = !model.canExplore;
    explore.addEventListener('click', () => actions.explore());
    const head = el('div', { className: 'ui-card fx-session', attrs: { 'data-testid': 'fx-session' } }, [
        el('div', { className: 'fx-session-head' }, [
            el('div', { className: 'fx-session-text' }, [
                el('span', { className: 'fx-eyebrow', text: t('futures.task') }),
                el('h3', { className: 'fx-task', text: firstLine ?? '' }),
                ...(rest.join('\n').trim() ? [el('p', { className: 'fx-task-more', text: rest.join('\n').trim() })] : []),
            ]),
            badge(model.sessionStatus ?? '', model.sessionTone, 'fx-session-status'),
        ]),
        el('p', { className: 'fx-meta' }, [
            icon(ICONS.branch),
            el('span', { text: model.baseText ?? '' }),
            ...(session.testCommand ? [el('span', { className: 'fx-sep', text: '·' }), el('code', { className: 'fx-code', text: t('futures.tests', { command: session.testCommand }) })] : []),
        ]),
        el('div', { className: 'fx-session-actions' }, [openXr, el('span', { className: 'fx-spacer' }), cancelAll, discardAll, explore]),
    ]);
    const notices = model.notices.map((text) => el('p', { className: 'fx-banner', text, attrs: { role: 'status' } }));
    const cards = el('ul', { className: 'fx-cards', attrs: { 'data-testid': 'fx-cards', 'aria-label': t('futures.title') } }, model.cards.map((card) => cardOf(card, actions)));
    return [head, ...notices, cards, comparisonOf(model)];
}

function cardOf(card: FutureCardModel, actions: Parameters<typeof renderBoardSession>[1]): HTMLElement {
    const openChat = button(t('futures.openChat'), 'is-ghost is-sm', 'fx-open-chat', ICONS.chat);
    openChat.disabled = !card.canOpenChat;
    openChat.addEventListener('click', () => actions.openChat(card));
    const openDiff = button(t('futures.openDiff'), 'is-ghost is-sm', 'fx-open-diff', ICONS.diff);
    openDiff.disabled = !card.canOpenDiff;
    openDiff.addEventListener('click', () => actions.openDiff(card));
    const adopt = button(t('futures.adopt'), card.suggested ? 'is-primary is-sm' : 'is-sm', 'fx-adopt', ICONS.check);
    adopt.disabled = !card.canAdopt;
    adopt.hidden = card.adopted;
    adopt.addEventListener('click', () => actions.adopt(card));
    const shownFiles = card.files.slice(0, 6);
    return el('li', { className: 'ui-card fx-card', attrs: { 'data-testid': 'fx-card', 'data-future': card.id, 'data-status': card.status, ...(card.suggested ? { 'data-suggested': 'true' } : {}), ...(card.waiting ? { 'data-waiting': 'true' } : {}) } }, [
        el('div', { className: 'fx-card-head' }, [
            el('span', { className: 'fx-letter', text: card.id, attrs: { 'aria-hidden': 'true' } }),
            el('span', { className: 'fx-card-title' }, [
                el('span', { className: 'fx-card-label', text: card.label }),
                el('span', { className: 'fx-card-brief', text: card.brief, attrs: { title: card.brief } }),
            ]),
        ]),
        el('div', { className: 'fx-badges' }, [
            badge(card.statusText, card.waiting ? 'warn' : card.tone, 'fx-status'),
            ...(card.suggested ? [badge(t('futures.suggested'), 'accent', 'fx-suggested')] : []),
            ...(card.testsText ? [badge(card.testsText, card.testsTone, 'fx-tests')] : []),
        ]),
        el('p', { className: `fx-activity${card.waiting ? ' is-waiting' : ''}`, attrs: { 'data-testid': 'fx-activity', ...(card.activity ? {} : { hidden: '' }) } }, [
            ...(card.waiting ? [icon(ICONS.info)] : [el('span', { className: `fx-dot${card.status === 'running' || card.status === 'measuring' || card.status === 'preparing' ? ' is-live' : ''}` })]),
            el('span', { text: card.activity ?? '' }),
        ]),
        ...(card.error ? [el('p', { className: 'fx-error', text: card.error, attrs: { role: 'status' } })] : []),
        el('div', { className: 'fx-files', attrs: card.filesShown ? {} : { hidden: '' } }, [
            el('span', { className: 'fx-files-count', text: card.filesText }),
            ...(shownFiles.length > 0 ? [el('ul', { className: 'fx-file-list' }, shownFiles.map((file) => el('li', {}, [
                el('span', { className: 'fx-file-status', text: file.status }),
                el('span', { className: 'fx-file-path', text: file.path, attrs: { title: file.path } }),
                ...(file.delta ? [el('span', { className: `fx-file-delta${file.delta.startsWith('+') ? ' is-up' : ' is-down'}`, text: file.delta })] : []),
            ])))] : []),
        ]),
        ...(card.summary ? [el('details', { className: 'fx-summary' }, [el('summary', { text: t('futures.summary') }), el('p', { text: card.summary })])] : []),
        el('div', { className: 'fx-card-actions' }, [openChat, openDiff, el('span', { className: 'fx-spacer' }), adopt]),
    ]);
}

function comparisonOf(model: BoardModel): HTMLElement {
    const table = el('table', { className: 'fx-table', attrs: { 'data-testid': 'fx-table' } }, [
        el('thead', {}, [el('tr', {}, TABLE_COLUMNS.map((key, index) => el('th', { text: t(key), attrs: { scope: 'col', ...(index >= 2 && index <= 7 ? { class: 'is-num' } : {}) } })))]),
        el('tbody', {}, model.table.map((row) => el('tr', { attrs: { 'data-future': row.id, ...(row.suggested ? { 'data-suggested': 'true' } : {}) } }, [
            el('th', { text: row.future, attrs: { scope: 'row' } }),
            el('td', { text: row.status }),
            ...row.cells.map((cell, index) => el('td', { className: `is-num${row.best.includes(index) ? ' is-best' : ''}`, text: cell })),
            el('td', { text: row.tests }),
        ]))),
    ]);
    const criteria = el('ul', { className: 'fx-criteria', attrs: { 'data-testid': 'fx-criteria' } }, model.criteria.map((line) => el('li', { className: line.decided ? '' : 'is-undecided' }, [
        el('span', { className: 'fx-criterion', text: line.label }),
        el('span', { className: 'fx-winners', text: line.winners }),
    ])));
    const sections: HTMLElement[] = [
        el('h3', { className: 'fx-section-title', text: t('futures.compare.title') }),
        el('div', { className: 'fx-table-wrap' }, [table]),
    ];
    if (model.tableWaiting) {
        sections.push(el('p', { className: 'muted fx-waiting', text: t('futures.compare.waiting') }));
    } else {
        sections.push(el('div', { className: 'fx-grid' }, [
            el('div', {}, [el('h4', { className: 'fx-subtitle', text: t('futures.criteria.title') }), criteria]),
            el('div', {}, [
                el('h4', { className: 'fx-subtitle', text: t('futures.tradeoffs.title') }),
                el('ul', { className: 'fx-tradeoffs', attrs: { 'data-testid': 'fx-tradeoffs' } }, model.tradeoffs.map((line) => el('li', { text: line }))),
            ]),
        ]));
    }
    if (model.suggestion) {
        sections.push(el('div', { className: 'fx-suggestion', attrs: { role: 'note', 'data-testid': 'fx-suggestion' } }, [
            icon(ICONS.check),
            el('div', {}, [
                el('p', { className: 'fx-suggestion-text', text: model.suggestion.text }),
                el('p', { className: 'fx-suggestion-caveat', text: model.suggestion.caveat }),
            ]),
        ]));
    }
    return el('section', { className: 'ui-card fx-compare', attrs: { 'aria-label': t('futures.compare.title') } }, sections);
}

export function createFuturesView(deps: FuturesViewDeps): FuturesView {
    let state: FuturesBoardState | null = null;
    let formOpen = false;
    let wantForm = false;
    let disposed = false;
    let rows: StrategyRow[] = [];

    const notices = el('div', { className: 'fx-notices' });
    const formSlot = el('div', { className: 'fx-form-slot' });
    const sessionSlot = el('div', { className: 'fx-session-slot' });
    const status = el('p', { className: 'muted fx-status', text: t('futures.loading'), attrs: { role: 'status' } });
    const exploreButton = button(t('futures.explore'), 'is-primary', 'fx-explore', ICONS.plus);
    exploreButton.addEventListener('click', () => openForm());
    const element = el('section', { className: 'fx-view', attrs: { 'aria-label': t('futures.title'), 'data-testid': 'fx-view', tabindex: '-1' } }, [
        el('header', { className: 'fx-head' }, [
            el('div', { className: 'fx-head-text' }, [
                el('h2', { className: 'fx-title', text: t('futures.title') }),
                el('p', { className: 'fx-lede', text: t('futures.subtitle') }),
            ]),
            exploreButton,
        ]),
        notices,
        formSlot,
        status,
        sessionSlot,
    ]);

    const unsubscribe = deps.api.onDidChange((next) => apply(next));

    function apply(next: FuturesBoardState): void {
        state = next;
        if (rows.length === 0) {
            rows = defaultRows(next.defaultStrategies);
        }
        if (wantForm) {
            wantForm = false;
            openForm();
            return;
        }
        render();
    }

    async function refresh(): Promise<void> {
        try {
            const next = await deps.api.state();
            if (!disposed) {
                apply(next);
            }
        } catch (error) {
            status.textContent = errorText(error);
            status.hidden = false;
        }
    }

    function render(): void {
        if (!state) {
            return;
        }
        status.hidden = true;
        const model = boardModel(state);
        notices.replaceChildren(...(model.unavailable ? [el('p', { className: `fx-banner${state.availability.reason === 'restricted' ? ' is-warn' : ''}`, text: model.unavailable, attrs: { role: 'status', 'data-testid': 'fx-unavailable' } })] : []));
        const canStart = state.availability.ok && (!model.session || model.canExplore);
        exploreButton.hidden = !!model.session && !model.canExplore;
        exploreButton.disabled = !canStart || formOpen;
        if (!formOpen) {
            formSlot.replaceChildren();
        }
        if (!model.session) {
            sessionSlot.replaceChildren(...(formOpen ? [] : [el('div', { className: 'ui-empty' }, [
                el('div', { className: 'ui-empty-icon' }, [icon(ICONS.branch)]),
                el('p', { className: 'ui-empty-title', text: t('futures.title') }),
                el('p', { className: 'ui-empty-text', text: t('futures.form.permissions') }),
            ])]));
            return;
        }
        sessionSlot.replaceChildren(...renderBoardSession(model, {
            openChat: (card) => {
                const chatId = state?.session?.futures.find((future) => future.id === card.id)?.chatId;
                if (chatId) {
                    deps.openChat(chatId);
                }
            },
            openDiff: (card) => {
                const chatId = state?.session?.futures.find((future) => future.id === card.id)?.chatId;
                if (chatId) {
                    deps.openDiff(chatId, `${card.id} · ${card.label}`);
                }
            },
            adopt: (card) => {
                void deps.confirm(t('futures.adoptConfirm', { id: card.id, label: card.label })).then((yes) => {
                    if (!yes) {
                        return;
                    }
                    deps.api.adopt(card.id).then((result) => {
                        apply(result.state);
                        deps.onStatus(t('futures.adopted', { id: card.id, branch: result.into ?? '' }));
                    }, (error: unknown) => deps.onStatus(errorText(error)));
                });
            },
            cancelAll: () => {
                void deps.confirm(t('futures.cancelConfirm')).then((yes) => {
                    if (yes) {
                        deps.api.cancel().then(apply, (error: unknown) => deps.onStatus(errorText(error)));
                    }
                });
            },
            discardAll: () => {
                void deps.confirm(t('futures.discardConfirm')).then((yes) => {
                    if (yes) {
                        deps.api.discard().then((next) => {
                            apply(next);
                            deps.onStatus(t('futures.discarded'));
                        }, (error: unknown) => deps.onStatus(errorText(error)));
                    }
                });
            },
            openInXr: () => deps.openInXr(),
            explore: () => openForm(),
        }));
    }

    // ---- The start form ------------------------------------------------------

    function openForm(): void {
        if (!state) {
            wantForm = true;
            return;
        }
        const model = boardModel(state);
        if (!state.availability.ok) {
            deps.onStatus(state.availability.message ?? t('futures.noFolder'));
            render();
            return;
        }
        if (model.session && !model.canExplore) {
            // A session is open: the board shows it; it must be adopted or discarded first.
            render();
            return;
        }
        formOpen = true;
        renderForm();
        render();
        formSlot.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    }

    function closeForm(): void {
        formOpen = false;
        formSlot.replaceChildren();
        render();
    }

    function renderForm(): void {
        const task = el('textarea', { attrs: { id: 'fx-task', rows: '4', maxlength: '8000', placeholder: t('futures.form.taskPlaceholder'), 'data-testid': 'fx-task' } });
        const strategyList = el('ol', { className: 'fx-strategies', attrs: { 'data-testid': 'fx-strategies' } });
        const addButton = button(t('futures.form.addStrategy'), 'is-ghost is-sm', 'fx-add-strategy', ICONS.plus);
        const resetButton = button(t('futures.form.resetStrategies'), 'is-ghost is-sm', 'fx-reset-strategies');
        const testCommand = el('input', { attrs: { id: 'fx-test-command', type: 'text', maxlength: '500', placeholder: t('futures.form.testCommandPlaceholder'), 'data-testid': 'fx-test-command' } });
        const error = el('p', { className: 'fx-form-error', attrs: { role: 'alert', hidden: '' } });
        const start = button(t('futures.form.start', { count: rows.length }), 'is-primary', 'fx-start');
        start.type = 'submit';
        const startLabel = start.querySelector('span') ?? start;
        const cancel = button(t('futures.form.cancel'), '', 'fx-form-cancel');
        cancel.addEventListener('click', closeForm);

        const drawRows = (): void => {
            strategyList.replaceChildren(...rows.map((row, index) => {
                const letter = letterOf(index);
                const label = el('input', { className: 'ui-input', attrs: { type: 'text', maxlength: '48', 'aria-label': t('futures.form.strategyName', { letter }), 'data-testid': 'fx-strategy-label' } });
                label.value = row.label;
                label.addEventListener('input', () => {
                    rows[index] = { ...rows[index] ?? { brief: '' }, label: label.value };
                });
                const brief = el('textarea', { className: 'ui-input', attrs: { rows: '2', maxlength: '1200', 'aria-label': t('futures.form.strategyBrief', { letter }), 'data-testid': 'fx-strategy-brief' } });
                brief.value = row.brief;
                brief.addEventListener('input', () => {
                    rows[index] = { ...rows[index] ?? { label: '' }, brief: brief.value };
                });
                const remove = el('button', { className: 'ui-button is-ghost is-icon is-sm', attrs: { type: 'button', 'aria-label': t('futures.form.removeStrategy', { letter }), title: t('futures.form.removeStrategy', { letter }), 'data-testid': 'fx-remove-strategy' } }, [icon(ICONS.minus)]);
                remove.disabled = !canRemoveRow(rows);
                remove.addEventListener('click', () => {
                    rows = removeRow(rows, index);
                    drawRows();
                });
                return el('li', { className: 'fx-strategy' }, [
                    el('span', { className: 'fx-letter', text: letter, attrs: { 'aria-hidden': 'true' } }),
                    el('div', { className: 'fx-strategy-fields' }, [label, brief]),
                    remove,
                ]);
            }));
            addButton.disabled = !canAddRow(rows);
            startLabel.textContent = t('futures.form.start', { count: rows.length });
        };
        addButton.addEventListener('click', () => {
            rows = addRow(rows);
            drawRows();
            strategyList.querySelector<HTMLInputElement>('li:last-child input')?.focus();
        });
        resetButton.addEventListener('click', () => {
            rows = defaultRows(state?.defaultStrategies ?? []);
            drawRows();
        });
        drawRows();

        const form = el('form', { className: 'ui-card fx-form', attrs: { 'data-testid': 'fx-form', novalidate: '', 'aria-labelledby': 'fx-form-title' } }, [
            el('h3', { className: 'fx-section-title', text: t('futures.form.title'), attrs: { id: 'fx-form-title' } }),
            el('div', { className: 'ui-field' }, [el('label', { text: t('futures.form.task'), attrs: { for: 'fx-task' } }), task, el('p', { className: 'ui-field-hint', text: t('futures.form.taskHint') })]),
            el('fieldset', { className: 'fx-fieldset' }, [
                el('legend', { text: t('futures.form.strategies') }),
                el('p', { className: 'ui-field-hint', text: t('futures.form.strategiesHint') }),
                strategyList,
                el('div', { className: 'fx-row' }, [addButton, resetButton]),
            ]),
            el('div', { className: 'ui-field' }, [el('label', { text: t('futures.form.testCommand'), attrs: { for: 'fx-test-command' } }), testCommand, el('p', { className: 'ui-field-hint', text: t('futures.form.testCommandHint') })]),
            el('p', { className: 'fx-note' }, [icon(ICONS.info), el('span', { text: t('futures.form.permissions') })]),
            error,
            el('div', { className: 'fx-form-actions' }, [cancel, start]),
        ]);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const request = startInputOf(task.value, rows, testCommand.value);
            if ('error' in request) {
                error.hidden = false;
                error.textContent = t(request.error);
                return;
            }
            start.disabled = true;
            deps.api.start(request.input).then((next) => {
                formOpen = false;
                formSlot.replaceChildren();
                apply(next);
                deps.onStatus(t('futures.started', { count: request.input.strategies.length }));
            }, (failure: unknown) => {
                start.disabled = false;
                error.hidden = false;
                error.textContent = errorText(failure);
            });
        });
        form.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeForm();
            }
        });
        formSlot.replaceChildren(form);
    }

    void refresh();

    return {
        element,
        refresh,
        showForm: () => openForm(),
        focus: () => element.focus(),
        dispose() {
            disposed = true;
            unsubscribe();
        },
    };
}
