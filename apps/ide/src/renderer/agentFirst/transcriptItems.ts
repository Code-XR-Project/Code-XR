import {
    startsTurn,
    type AgentSessionState,
    type ToolContentView,
    type TranscriptItem,
    type TurnMetricDeltaView,
} from '../../shared/agentSession.ts';
import { metricDeltaFileLines, metricDeltaFunctionLines, metricDeltaHeadline, restorePrompt } from './changesModel.ts';
import { renderRegressionChip } from './regressionChip.ts';
import { renderPermissionPreview } from './permissionPreview.ts';
import { renderMarkdown } from '../agents/chatMarkdown.ts';
import { el, icon } from '../dom.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { changeCounts, diffLinesForCard, displayPath, TOOL_ICONS, toolStatusLabel, turnChanges } from './chatModel.ts';
import { forkRestoreCheckpoint } from '../../shared/sessionFork.ts';
import { openForkPanel } from './forkPanel.ts';
import { turnHighlightFiles } from './turnHighlightModel.ts';
import { SCENE_HIGHLIGHT_BLOCK_KEYS } from '../../shared/sceneHighlight.ts';
import { renderCompaction } from './compactionView.ts';
import { currentChatPreferences } from '../preferences/applyPreferences.ts';
import { toolCardOpen } from '../../shared/workbenchPreferences.ts';
import type { ChatViewDeps } from './chatView.ts';
import { errorText } from '../../shared/errorText.ts';

const ICONS = {
    restore: 'M4 12a8 8 0 1 0 3-6.2M4 4v5h5',
    fork: 'M7 3v6a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v4M17 3v6M7 21v-8M5 5l2-2 2 2M15 5l2-2 2 2',
    chevron: 'M9 6l6 6-6 6',
    scene: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    clear: 'M6 6l12 12M18 6L6 18',
} as const;

/** #948: the complexity limit when the Problems one is off or unknown (the scene's "high" band starts above it). */
const DEFAULT_COMPLEXITY_LIMIT = 10;

const STOP_TEXT: Readonly<Record<Extract<TranscriptItem, { kind: 'turn-end' }>['stopReason'], MessageKey | null>> = {
    end_turn: null,
    max_tokens: 'chat.stopReason.maxTokens',
    max_turn_requests: 'chat.stopReason.maxTurnRequests',
    refusal: 'chat.stopReason.refusal',
    cancelled: 'chat.stopReason.cancelled',
    error: 'chat.stopReason.error',
};

/** AF12: the folder the agent's paths are relative to: its worktree, or the project. */
export function workRootOf(state: AgentSessionState): string | null {
    return state.worktree ? state.worktree.cwd : state.workspaceRoot;
}

export interface TranscriptItemsHost {
    readonly sessionId: string;
    readonly deps: ChatViewDeps;
    /** The chat as it is now (a drawn item outlives the state it was drawn from). */
    state(): AgentSessionState | null;
    /** The node drawn for an item, by `kind:id`. */
    nodeOf(key: string): HTMLElement | undefined;
    /** Puts text in the composer without sending it. */
    insertText(text: string): void;
}

export interface TranscriptItems {
    /** The node of one item of the transcript; `index` is its place in `current.items`. */
    render(item: TranscriptItem, index: number, current: AgentSessionState): HTMLElement;
    dispose(): void;
}

/**
 * What a chat's transcript is made of: the person's messages with Restore and
 * Fork, the agent's answers and thinking, tool cards, permissions, and the
 * footer of a finished turn (files, metric delta, Show in scene).
 */
export function createTranscriptItems({ sessionId, deps, state, nodeOf, insertText }: TranscriptItemsHost): TranscriptItems {
    function renderItem(item: TranscriptItem, index: number, current: AgentSessionState): HTMLElement {
        switch (item.kind) {
            case 'user': {
                const actions = el('div', { className: 'af-message-actions' });
                if (item.checkpoint && deps.restoreCheckpoint) {
                    const restore = el('button', { className: 'af-link-button', attrs: { type: 'button', title: t('chat.restoreTitle'), 'data-testid': 'af-restore' } }, [icon(ICONS.restore), el('span', { text: t('chat.restore') })]);
                    const checkpoint = item.checkpoint;
                    const confirmBox = el('div', { className: 'af-restore-confirm', attrs: { hidden: '', role: 'group', 'aria-label': t('chat.restoreGroup'), 'data-testid': 'af-restore-confirm' } });
                    restore.addEventListener('click', () => {
                        const shown = state();
                        if (shown) {
                            restore.disabled = true;
                            confirmRestore(shown, checkpoint, confirmBox).finally(() => {
                                restore.disabled = false;
                            });
                        }
                    });
                    actions.append(restore, confirmBox);
                }
                if (deps.forkChat) {
                    actions.append(...forkAction(item.id));
                }
                const chips = item.attachments?.length
                    ? el('div', { className: 'chat-chips is-static' }, item.attachments.map((label) => el('span', { className: 'chat-chip', attrs: { title: label } }, [el('span', { className: 'chat-chip-label', text: label })])))
                    : null;
                // #522: the images the message carried, as their thumbnails.
                const images = item.images?.length
                    ? el('div', { className: 'af-user-images' }, item.images.map((image) => (image.thumbnail
                        ? el('img', { className: 'af-user-image', attrs: { src: image.thumbnail, alt: t('chat.image.alt', { name: image.name }), title: image.name } })
                        : el('span', { className: 'chat-chip', text: image.name }))))
                    : null;
                return el('div', { className: item.remote ? 'af-message is-user is-remote' : 'af-message is-user', attrs: { 'data-testid': 'af-user' } }, [
                    ...(item.remote ? [el('span', { className: 'af-remote-origin muted', text: t('chat.fromClaude') })] : []),
                    ...(item.steered ? [el('span', { className: 'af-steered-origin muted', text: t('chat.steered'), attrs: { title: t('chat.steeredTitle'), 'data-testid': 'af-user-steered' } })] : []),
                    el('p', { className: 'af-user-text', text: item.text }),
                    ...(images ? [images] : []),
                    ...(chips ? [chips] : []),
                    actions,
                ]);
            }
            case 'assistant': {
                const body = el('div', { className: 'af-message-body' });
                body.append(renderMarkdown(item.text, { copy: deps.copy }));
                return el('div', { className: 'af-message is-assistant', attrs: { 'data-testid': 'af-assistant' } }, [body]);
            }
            case 'thought':
                return el('details', { className: 'af-thought' }, [
                    el('summary', { text: t('chat.thinking') }),
                    el('div', { className: 'af-thought-body', text: item.text }),
                ]);
            case 'tool':
                return renderTool(item, current);
            case 'permission':
                return renderPermission(item, current);
            case 'notice':
                return el('p', { className: `af-notice is-${item.level}`, text: item.text, attrs: { role: item.level === 'error' ? 'alert' : 'note' } });
            case 'turn-end':
                return renderTurnEnd(item, index, current);
            case 'compaction':
                return renderCompaction(item);
        }
    }

    function renderTool(item: Extract<TranscriptItem, { kind: 'tool' }>, current: AgentSessionState): HTMLElement {
        const location = item.locations[0];
        const head = el('summary', { className: 'af-tool-head' }, [
            icon(ICONS.chevron, 'af-tool-chevron'),
            icon(TOOL_ICONS[item.toolKind], 'af-tool-icon'),
            el('span', { className: 'af-tool-title', text: item.title }),
            ...(location ? [fileLink(location.path, location.line, workRootOf(current))] : []),
            el('span', { className: 'af-tool-status', text: toolStatusLabel(item.status), attrs: { 'data-status': item.status } }),
        ]);
        const body = el('div', { className: 'af-tool-body' });
        for (const block of item.content) {
            body.append(renderToolContent(block, workRootOf(current)));
        }
        if (item.rawInput && item.content.length === 0) {
            body.append(el('pre', { className: 'af-tool-raw', text: item.rawInput }));
        }
        // Edits and running commands open by default: they are what the person reviews.
        // #713: or as the chat.toolCalls setting says.
        const open = toolCardOpen(currentChatPreferences().toolCalls, item.content.some((block) => block.type === 'diff' || block.type === 'terminal') || item.status === 'failed');
        const card = el('details', { className: 'af-tool', attrs: { 'data-kind': item.toolKind, 'data-status': item.status, 'data-testid': 'af-tool' } }, [head, body]);
        card.open = open;
        return card;
    }

    function renderToolContent(block: ToolContentView, root: string | null): HTMLElement {
        switch (block.type) {
            case 'text': {
                const wrap = el('div', { className: 'af-tool-text' });
                wrap.append(renderMarkdown(block.text, { copy: deps.copy }));
                return wrap;
            }
            case 'diff': {
                const counts = changeCounts(block.oldText, block.newText);
                const lines = diffLinesForCard(block.oldText, block.newText);
                const pre = el('pre', { className: 'af-diff' }, lines.map((line) => el('span', {
                    className: `af-diff-line is-${line.kind}`,
                    text: line.kind === 'gap' ? (line.text || '...') : `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '} ${line.text}`,
                })));
                return el('div', { className: 'af-diff-block' }, [
                    el('div', { className: 'af-diff-head' }, [
                        fileLink(block.path, undefined, root),
                        el('span', { className: 'af-diff-counts' }, [el('span', { className: 'is-add', text: `+${counts.added}` }), el('span', { className: 'is-remove', text: ` -${counts.removed}` })]),
                    ]),
                    pre,
                ]);
            }
            case 'terminal':
                return el('div', { className: 'af-terminal' }, [
                    el('pre', { className: 'af-terminal-output', text: block.output || (block.exitCode === null ? t('chat.terminalRunning') : t('chat.terminalNoOutput')) }),
                    ...(block.exitCode !== null ? [el('p', {
                        className: `af-terminal-exit muted${block.exitCode === 0 ? '' : ' is-error'}`,
                        text: t(block.truncated ? 'chat.exitCodeTruncated' : 'chat.exitCode', { code: block.exitCode }),
                    })] : []),
                ]);
        }
    }

    function renderPermission(item: Extract<TranscriptItem, { kind: 'permission' }>, current: AgentSessionState): HTMLElement {
        const card = el('div', { className: 'af-permission', attrs: { role: 'group', 'aria-label': item.title, 'data-testid': 'af-permission' } }, [
            el('p', { className: 'af-permission-title', text: item.title }),
        ]);
        if (item.outcome !== undefined) {
            const chosen = item.options.find((option) => option.id === item.outcome);
            card.classList.add('is-resolved');
            card.append(el('p', { className: 'muted', text: chosen ? t('chat.youChose', { option: chosen.name }) : item.outcome === 'cancelled' ? t('chat.permissionCancelled') : t('chat.answered', { outcome: item.outcome }) }));
            return card;
        }
        // #948: a file edit shows its diff and metric impact; the buttons below never wait for them.
        const preview = renderPermissionPreview(sessionId, item, current.items, {
            api: deps.api,
            complexityLimit: () => deps.metricThresholds?.()?.complexity || DEFAULT_COMPLEXITY_LIMIT,
            ...(deps.openDiff ? { openDiff: deps.openDiff } : {}),
            onStatus: deps.onStatus,
            fileLink: (path) => fileLink(path, undefined, workRootOf(current)),
        });
        if (preview) {
            card.append(preview);
            // The permission card shows the same diff: the tool card above it folds instead of repeating it.
            const toolCard = item.toolCallId ? nodeOf(`tool:${item.toolCallId}`) : undefined;
            if (toolCard instanceof HTMLDetailsElement) {
                toolCard.open = false;
            }
        }
        const buttons = el('div', { className: 'af-permission-actions' }, item.options.map((option) => {
            const button = el('button', {
                className: option.kind.startsWith('allow') ? (option.kind === 'allow_once' ? 'ui-button is-primary is-sm' : 'ui-button is-sm') : 'ui-button is-ghost is-sm',
                text: option.name,
                attrs: { type: 'button', 'data-kind': option.kind },
            });
            button.addEventListener('click', () => {
                for (const other of buttons.querySelectorAll('button')) {
                    other.disabled = true;
                }
                deps.api.respondPermission(sessionId, item.id, option.id).catch((error: unknown) => deps.onStatus(errorText(error)));
            });
            return button;
        }));
        card.append(buttons);
        return card;
    }

    function renderTurnEnd(item: Extract<TranscriptItem, { kind: 'turn-end' }>, index: number, current: AgentSessionState): HTMLElement {
        const footer = el('div', { className: 'af-turn-end', attrs: { 'data-reason': item.stopReason } });
        let start = 0;
        for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
            if (startsTurn(current.items[cursor])) {
                start = cursor;
                break;
            }
        }
        const changed = turnChanges(current.items.slice(0, index), start);
        if (changed.length > 0) {
            footer.append(el('div', { className: 'af-turn-files' }, [
                el('span', { className: 'muted', text: changed.length === 1 ? t('chat.filesChangedOne') : t('chat.filesChangedMany', { count: changed.length }) }),
                ...changed.map((change) => {
                    const counts = changeCounts(change.oldText, change.newText);
                    return el('span', { className: 'af-turn-file' }, [fileLink(change.path, undefined, workRootOf(current)), el('span', { className: 'is-add', text: ` +${counts.added}` }), el('span', { className: 'is-remove', text: ` -${counts.removed}` })]);
                }),
            ]));
        }
        const reasonKey = item.interrupted ? 'chat.stopReason.interrupted' : STOP_TEXT[item.stopReason];
        const reason = reasonKey ? t(reasonKey) : '';
        if (reason) {
            footer.append(el('p', { className: `af-stop muted${item.stopReason === 'error' ? ' is-error' : ''}`, text: reason }));
        }
        if (item.metricDelta) {
            footer.append(renderMetricDelta(item.metricDelta));
            const chip = renderRegressionChip(item.metricDelta, deps.metricThresholds?.() ?? null, (text) => {
                insertText(text);
                deps.onStatus(t('regression.drafted'));
            });
            if (chip) {
                footer.append(chip);
            }
        }
        const sceneActions = renderSceneActions(current, index);
        if (sceneActions) {
            footer.append(sceneActions);
        }
        deps.decorateTurn?.(current, start, footer);
        return footer;
    }

    // ---- #541 (O38): the turn in the scene -----------------------------------
    /** The Show in scene buttons drawn, by turn, with the turn's file count, to follow the scene. */
    const sceneButtons = new Map<string, { readonly show: HTMLButtonElement; readonly clear: HTMLButtonElement; readonly fileCount: number }>();

    function syncSceneButtons(): void {
        const hooks = deps.sceneHighlight;
        for (const entry of sceneButtons.values()) {
            const blocked = hooks?.block(entry.fileCount) ?? 'noScene';
            // aria-disabled, not disabled: the button keeps its tooltip and focus, and a press says why.
            entry.show.setAttribute('aria-disabled', blocked ? 'true' : 'false');
            entry.show.title = blocked ? t(SCENE_HIGHLIGHT_BLOCK_KEYS[blocked]) : t('chat.sceneHighlight.showTitle');
            entry.clear.hidden = !hooks?.active;
        }
    }
    const stopSceneSync = deps.sceneHighlight?.onDidChange(syncSceneButtons);

    function renderSceneActions(current: AgentSessionState, index: number): HTMLElement | null {
        const hooks = deps.sceneHighlight;
        const files = hooks ? turnHighlightFiles(current, index) : [];
        if (!hooks || files.length === 0) {
            return null;
        }
        const show = el('button', { className: 'af-link-button', attrs: { type: 'button', 'data-testid': 'af-turn-show-in-scene' } }, [icon(ICONS.scene), el('span', { text: t('chat.sceneHighlight.show') })]);
        const clear = el('button', { className: 'af-link-button', attrs: { type: 'button', hidden: '', title: t('chat.sceneHighlight.clearTitle'), 'data-testid': 'af-turn-clear-scene' } }, [icon(ICONS.clear), el('span', { text: t('chat.sceneHighlight.clear') })]);
        show.addEventListener('click', () => {
            const blocked = hooks.block(files.length);
            if (blocked) {
                deps.onStatus(t(SCENE_HIGHLIGHT_BLOCK_KEYS[blocked]));
                return;
            }
            void hooks.show(files);
        });
        clear.addEventListener('click', () => void hooks.clear());
        const turnId = current.items[index]?.id ?? String(index);
        sceneButtons.set(turnId, { show, clear, fileCount: files.length });
        // Drawn before it is in the document: synced on the next frame, then on every scene change.
        requestAnimationFrame(syncSceneButtons);
        return el('div', { className: 'af-turn-actions' }, [show, clear]);
    }

    /** AF9: "Complexity max 9 -> 1, LOC -6", the per-file detail folded under it. */
    function renderMetricDelta(delta: TurnMetricDeltaView): HTMLElement {
        const lines = metricDeltaFileLines(delta);
        const functions = metricDeltaFunctionLines(delta);
        return el('details', { className: 'af-metric-delta', attrs: { 'data-testid': 'af-metric-delta' } }, [
            el('summary', { attrs: { title: delta.summary } }, [el('span', { className: 'af-metric-delta-label', text: t('chat.metrics') }), el('span', { text: ` ${metricDeltaHeadline(delta)}` })]),
            el('p', { className: 'muted', text: delta.summary }),
            ...(functions.length > 0 ? [el('ul', { className: 'af-metric-delta-files af-metric-delta-functions', attrs: { 'data-testid': 'af-metric-delta-functions' } }, functions.map((line) => el('li', { text: line })))] : []),
            ...(lines.length > 0 ? [el('ul', { className: 'af-metric-delta-files' }, lines.map((line) => el('li', { text: line })))] : []),
        ]);
    }

    /** #531: "Fork from here" and its inline box; `renderFork` shows the button only where it applies. */
    function forkAction(messageId: string): HTMLElement[] {
        const button = el('button', { className: 'af-link-button', attrs: { type: 'button', hidden: '', title: t('chat.forkTitle'), 'data-fork-id': messageId, 'data-testid': 'af-fork' } }, [icon(ICONS.fork), el('span', { text: t('chat.fork') })]);
        const box = el('div', { className: 'af-restore-confirm', attrs: { hidden: '', role: 'group', 'aria-label': t('chat.forkGroup'), 'data-testid': 'af-fork-confirm' } });
        button.addEventListener('click', () => {
            const current = state();
            if (!current || !deps.forkChat) {
                return;
            }
            // #540: a second press closes the open box (Escape and Cancel do too).
            if (!box.hidden) {
                box.hidden = true;
                box.replaceChildren();
                return;
            }
            button.disabled = true;
            void openForkPanel(box, { restoreCheckpoint: current.worktree ? null : forkRestoreCheckpoint(current.items, messageId) }, {
                worktreeAvailable: () => deps.api.worktreeAvailability().then((availability) => availability.ok),
                ...(deps.previewRestore ? { previewRestore: (checkpoint: string) => deps.previewRestore!(current, checkpoint) } : {}),
                fork: (options) => deps.forkChat!(current, messageId, options),
                onError: (error) => deps.onStatus(errorText(error)),
                onClose: () => button.focus(),
            }).finally(() => {
                button.disabled = false;
                // Disabling the pressed button dropped the focus: it comes back when no box took it.
                if (box.hidden && (document.activeElement === document.body || document.activeElement === null)) {
                    button.focus();
                }
            });
        });
        return [button, box];
    }

    /** AF6: lists what a restore would write, inline under the message, and restores on confirmation. */
    async function confirmRestore(current: AgentSessionState, checkpoint: string, box: HTMLElement): Promise<void> {
        if (!deps.previewRestore) {
            await deps.restoreCheckpoint?.(current, checkpoint).catch((error: unknown) => deps.onStatus(errorText(error)));
            return;
        }
        let paths: readonly string[];
        try {
            paths = await deps.previewRestore(current, checkpoint);
        } catch (error) {
            deps.onStatus(errorText(error));
            return;
        }
        const close = (): void => {
            box.hidden = true;
            box.replaceChildren();
        };
        const cancel = el('button', { className: 'ui-button is-sm', text: paths.length === 0 ? t('chat.close') : t('chat.cancel'), attrs: { type: 'button' } });
        cancel.addEventListener('click', close);
        const confirm = el('button', { className: 'ui-button is-primary is-sm', text: paths.length === 1 ? t('chat.restoreOne') : t('chat.restoreMany', { count: paths.length }), attrs: { type: 'button', 'data-testid': 'af-restore-apply' } });
        confirm.addEventListener('click', () => {
            confirm.disabled = true;
            cancel.disabled = true;
            (deps.restoreCheckpoint?.(current, checkpoint) ?? Promise.resolve())
                .then(close, (error: unknown) => {
                    deps.onStatus(errorText(error));
                    confirm.disabled = false;
                    cancel.disabled = false;
                });
        });
        const shown = paths.slice(0, 20);
        box.replaceChildren(
            el('p', { text: restorePrompt(paths) }),
            ...(shown.length > 0 ? [el('ul', { className: 'af-restore-files' }, [
                ...shown.map((path) => el('li', { text: path })),
                ...(paths.length > shown.length ? [el('li', { className: 'muted', text: t('chat.andMore', { count: paths.length - shown.length }) })] : []),
            ])] : []),
            el('div', { className: 'af-restore-actions' }, paths.length === 0 ? [cancel] : [confirm, cancel]),
        );
        box.hidden = false;
        (paths.length === 0 ? cancel : confirm).focus();
    }

    function fileLink(path: string, line: number | undefined, root: string | null): HTMLElement {
        const label = displayPath(path, root) + (line ? `:${line}` : '');
        const link = el('button', { className: 'af-file-link', text: label, attrs: { type: 'button', title: t('chat.openFile', { label }) } });
        link.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const worktree = state()?.worktree;
            if (worktree) {
                // AF12: the file is in the chat's worktree; the editor shows the project's own copy.
                deps.onStatus(t('chat.inWorktree', { label, path: worktree.path }));
                return;
            }
            deps.openFile(path, line);
        });
        return link;
    }

    return {
        render: renderItem,
        dispose(): void {
            stopSceneSync?.();
            sceneButtons.clear();
        },
    };
}
