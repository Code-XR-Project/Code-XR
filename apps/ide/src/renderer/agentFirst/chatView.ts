import { autosizeTextarea } from '../fieldSizing.ts';
import type { ChatAttachment } from '../../shared/agents.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import {
    applySessionEvent, configValueLabel, startsTurn, type AgentSessionMessage, type AgentSessionState, type AgentSessionsApi, type ChatSyncAgentView, type ConfigOptionView,
    type PlanEntryView, type PromptAttachment, type PromptCommandView, type ToolContentView, type TranscriptItem, type TurnMetricDeltaView,
} from '../../shared/agentSession.ts';
import { metricDeltaFileLines, metricDeltaFunctionLines, metricDeltaHeadline, restorePrompt } from './changesModel.ts';
import { renderRegressionChip } from './regressionChip.ts';
import { renderPermissionPreview } from './permissionPreview.ts';
import { createTurnGroups } from './turnGroups.ts';
import { createSuggestionChips } from './suggestionChips.ts';
import type { MetricThresholds } from '../../shared/problems.ts';
import { renderMarkdown } from '../agents/chatMarkdown.ts';
import { createAttachmentBar, type AttachmentSources } from '../agents/chatAttachments.ts';
import { el, icon } from '../dom.ts';
import { showContextMenu } from '../contextMenu.ts';
import { getLocale, t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { formatAgentCost } from '@codexr/core/agent-prompts/agentActivity';
import { createWorktreeBar } from './worktreeBar.ts';
import { branchLabel, branchTitle } from './worktreeModel.ts';
import {
    changeCounts, chatAnnouncement, chatPhase, composerAction, diffLinesForCard, displayPath, escapeIntent, ESCAPE_STOP_WINDOW_MS, formatTokens, lastUserIndex,
    imageRejection, mergeSlashCommands, promptAttachmentsFor, slashSuggestions, starterPrompts, thumbnailSize, TOOL_ICONS, toolStatusLabel, turnChanges,
    type ComposerSnapshots, type SlashSuggestion,
} from './chatModel.ts';
import { MAX_IMAGE_THUMBNAIL_CHARS } from '@codexr/core/agent-prompts/contextMentions';
import { canOfferFork, forkRestoreCheckpoint } from '../../shared/sessionFork.ts';
import { openForkPanel } from './forkPanel.ts';
import { turnHighlightFiles } from './turnHighlightModel.ts';
import type { TurnSceneHighlight } from '../sceneHighlightStore.ts';
import { SCENE_HIGHLIGHT_BLOCK_KEYS } from '../../shared/sceneHighlight.ts';
import { createTurnRail } from './turnRail.ts';
import { createSubagentStrip } from './subagentsView.ts';
import { renderCompaction } from './compactionView.ts';
import { contextWarning } from './contextModel.ts';
import { createContextInspector } from './contextInspector.ts';
import { openInEntries } from './openInModel.ts';
import { currentChatPreferences, onChatPreferences } from '../preferences/applyPreferences.ts';
import { composerKeyAction, toolCardOpen } from '../../shared/workbenchPreferences.ts';
import type { DictationApi } from '../../shared/dictation.ts';
import { createComposerDictation } from './composerDictation.ts';
import { editQueued, enqueue, nextToSend, promoteForInterrupt, removeQueued, sendNowStrategy, takeQueued, type QueuedMessage } from '@codexr/core/agent-prompts/messageQueue';
import { createQueueCards } from './queueCards.ts';
import { chatConnectionBanner, chatConnectionLabel } from './agentHubModel.ts';
import { createSidePanel } from './sidePanel.ts';

/**
 * One agent chat (AF3, #268): a normal coding chat, the way the person works
 * with Claude Code, Codex, Gemini CLI or the built-in agent. It is drawn in an
 * editor tab of the agent-first workbench:
 * - the transcript: the person's messages, the agent's Markdown answers, its
 *   thinking (collapsed), a card per tool call (read, edit, run...) with its
 *   diff or terminal output, and approval cards;
 * - the agent's plan, pinned above the composer as a checklist;
 * - the composer: `@` attachments, the agent's slash commands, its modes and
 *   options (model, reasoning...), Send, Stop, and messages queued while the
 *   agent works.
 * The state is the shared `AgentSessionState`; every change arrives as a
 * `SessionEvent` and goes through the same reducer the main process uses.
 */

export interface ChatViewDeps {
    readonly api: AgentSessionsApi;
    readonly attachments: AttachmentSources;
    openFile(path: string, line?: number): void;
    copy(text: string): void;
    onStatus(message: string): void;
    /** Called whenever the title or status changes, so the tab and the sessions list follow. */
    onDidChange?(state: AgentSessionState): void;
    /** AF6: puts the project's files back as they were before a message. */
    restoreCheckpoint?(state: AgentSessionState, checkpointId: string): Promise<void>;
    /** AF6: the files a restore would write, for the inline confirmation (without it, the restore runs at once). */
    previewRestore?(state: AgentSessionState, checkpointId: string): Promise<readonly string[]>;
    /** AF5: opens the review of the chat's pending changes. */
    openChanges?(state: AgentSessionState): void;
    /** #531: forks the chat from one of the person's messages and opens the new chat (no action without it). */
    forkChat?(state: AgentSessionState, messageId: string, options: { readonly worktree: boolean; readonly restore: boolean }): Promise<void>;
    /** AF9: lets the analysis add its line under a finished turn. */
    decorateTurn?(state: AgentSessionState, turnStart: number, footer: HTMLElement): void;
    /** #527: the Problems limits, for the regression chip under a turn (no chip without them). */
    metricThresholds?(): MetricThresholds | null;
    /** #431: runs a program in a terminal of its own in the panel (`TerminalPanel.runTask`), for Continue in terminal. */
    runInTerminal?(label: string, start: (cols: number, rows: number) => Promise<TerminalCreated>): Promise<number | null>;
    /**
     * "Open in" claude.ai: opens the chat's Remote Control link in the browser (no claude.ai entry
     * without it). A rejection means no browser took the link: the view says so in plain words.
     */
    openLink?(url: string): Promise<void> | void;
    /** #538: "Export chat as Markdown" in the header's More actions menu (no menu without it). */
    exportMarkdown?(state: AgentSessionState): void;
    /** #948: opens two texts of a file (an agent's pending edit) in the editor's diff view. */
    openDiff?(path: string, original: string, modified: string, title: string): void;
    /** #541 (O38): "Show in scene" under a finished turn that edited files (no button without it). */
    readonly sceneHighlight?: TurnSceneHighlight;
    /** #951: dictation in the composer (no microphone button without it) and the key of `chat.dictate`. */
    readonly dictation?: DictationApi;
    dictationKey?(): string;
}

export interface ChatView {
    readonly element: HTMLElement;
    readonly sessionId: string;
    readonly state: AgentSessionState | null;
    /** Feeds a message from the main process; ignored when it is for another session. */
    handle(message: AgentSessionMessage): void;
    focus(): void;
    /** Puts text in the composer without sending it (for "Ask about this selection", the starter prompts and the like). */
    insert(text: string): void;
    /** #951: starts or stops dictation in the composer (the `chat.dictate` key). */
    toggleDictation(): void;
    /** #591: adds a chip to the composer (a scene note), without sending it. */
    attach(item: ChatAttachment): void;
    /**
     * #1021: sends `text` as the person's next message, as if typed and sent
     * (the scene's "Send to agent"): now when the chat is idle, else it waits
     * in the queue like any message sent while a turn runs. Null before the
     * chat has loaded.
     */
    submitText(text: string): 'sent' | 'queued' | null;
    /** Loads the chat again; a failure shows in the chat (with Retry) instead of rejecting. */
    reload(): Promise<void>;
    /** #592: opens the side question box (the agent must be able to answer one). */
    askSide(): void;
    dispose(): void;
}

const ICONS = {
    send: 'M5 12h14M13 6l6 6-6 6',
    stop: 'M7 7h10v10H7z',
    changes: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6zM18 9c0 6-12 3-12 6',
    restore: 'M4 12a8 8 0 1 0 3-6.2M4 4v5h5',
    fork: 'M7 3v6a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v4M17 3v6M7 21v-8M5 5l2-2 2 2M15 5l2-2 2 2',
    copy: 'M8 8h11v12H8zM5 16V4h11',
    chevron: 'M9 6l6 6-6 6',
    branch: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6zM18 9c0 4-4 5-12 6',
    flow: 'M3 19h18M6 19v-5M10 19V9M14 19v-7M18 19V6M6 14l4-5 4 3 4-6',
    scene: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    clear: 'M6 6l12 12M18 6L6 18',
    remote: 'M4 6h16v10H4zM9 20h6M12 16v4',
    terminal: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
    openIn: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    down: 'M12 5v14M6 13l6 6 6-6',
    more: 'M5 11h2v2H5zM11 11h2v2h-2zM17 11h2v2h-2z',
    spark: 'M4 5h16v11H10l-4 4v-4H4zM8 9h8M8 12h5',
    starter: 'M5 12h14M13 6l6 6-6 6',
    side: 'M4 5h11v8H8l-4 3zM15 9h5v8l-3-2h-6v-2',
} as const;

/** #943: the key that sends now, as this platform names it. */
function sendNowKey(): string {
    return /Mac|iPhone|iPad/.test(navigator.platform) ? t('chat.sendNowKeyMac') : t('chat.sendNowKey');
}

/** #713: the Send button's tooltip names the key the chat.sendKey setting picked. */
function sendTitle(): string {
    return currentChatPreferences().sendKey === 'ctrlEnter' ? t('chat.sendTitleCtrl') : t('chat.sendTitle');
}

/** Makes each chat's slash popup id unique: several chats can be open at once. */
let slashPopupCount = 0;

/**
 * #511: a header button. Below ~640px of chat width (a container query in
 * agentFirst.css) only its icon shows, so it always carries its label as
 * `aria-label`, and a `title` for the pointer.
 */
function headerButton(path: string, label: string, title: string, attrs: Record<string, string>, quiet = true): HTMLButtonElement {
    return el('button', { className: quiet ? 'af-header-button is-quiet' : 'af-header-button', attrs: { type: 'button', 'aria-label': label, title, ...attrs } }, [
        icon(path),
        el('span', { className: 'af-header-label', text: label }),
    ]);
}

function setHeaderLabel(button: HTMLButtonElement, label: string, title: string): void {
    button.setAttribute('aria-label', label);
    button.title = title;
    button.lastElementChild!.textContent = label;
}

export function createChatView(sessionId: string, deps: ChatViewDeps): ChatView {
    let state: AgentSessionState | null = null;
    let disposed = false;
    /** #943: messages written while the agent works (rules: core/agent-prompts/messageQueue). */
    let queue: QueuedMessage<PromptAttachment[]>[] = [];
    let queueSeq = 0;
    const rendered = new Map<string, { item: TranscriptItem; node: HTMLElement }>();
    const turnGroups = createTurnGroups(() => {
        if (state) {
            renderItems(state);
        }
    });
    let frame = 0;
    /** #510: why the last load failed, while nothing is loaded. */
    let loadError: string | null = null;
    /** #510: the items drawn last, to tell new output from a plain re-render (null right after a load). */
    let drawnItems: readonly TranscriptItem[] | null = null;
    /** #510: when the first Esc of a double Esc was pressed, or null. */
    let escapeArmedAt: number | null = null;
    let escapeTimer = 0;

    // ---- Header ------------------------------------------------------------
    const title = el('h2', { className: 'af-chat-title', text: t('chat.title') });
    const agentLabel = el('span', { className: 'af-chat-agent muted' });
    const statusPill = el('span', { className: 'af-status-pill', attrs: { 'data-testid': 'af-chat-status' } });
    // #1096: how the chat's agent is connected (nothing until it first starts).
    const connectionChip = el('span', { className: 'af-conn-chip', attrs: { hidden: '', 'data-testid': 'af-chat-connection' } });
    const connectionText = el('span', { className: 'af-conn-text' });
    const reconnectButton = el('button', { className: 'ui-button is-sm', text: t('agentHub.conn.reconnect'), attrs: { type: 'button', 'data-testid': 'af-chat-reconnect' } });
    const connectionBanner = el('div', { className: 'af-conn-banner', attrs: { role: 'status', hidden: '', 'data-testid': 'af-chat-connection-banner' } }, [
        el('span', { className: 'ui-dot is-crit af-conn-banner-dot', attrs: { 'aria-hidden': 'true' } }),
        connectionText,
        reconnectButton,
    ]);
    reconnectButton.addEventListener('click', () => {
        reconnectButton.disabled = true;
        deps.api.reconnect(sessionId)
            .catch((error: unknown) => deps.onStatus(t('agentHub.conn.failed', { reason: error instanceof Error ? error.message : String(error) })))
            .finally(() => {
                reconnectButton.disabled = false;
            });
    });
    const changesButton = headerButton(ICONS.changes, t('chat.changes'), t('chat.changes'), { hidden: '', 'data-testid': 'af-chat-changes' }, false);
    changesButton.addEventListener('click', () => {
        if (state) {
            deps.openChanges?.(state);
        }
    });
    // #944: the meter is a button: it opens the context inspector (instruction files, MCP servers, attachments).
    const usageMeter = el('button', { className: 'af-usage muted', attrs: { type: 'button', hidden: '', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'af-chat-usage' } });
    const inspector = createContextInspector({
        load: () => deps.api.contextFiles(sessionId),
        state: () => state,
        openFile: (path) => deps.openFile(path),
        copy: (text) => deps.copy(text),
        onStatus: (message) => deps.onStatus(message),
    });
    usageMeter.addEventListener('click', () => inspector.toggle(usageMeter));
    // AF12: the branch of a chat that runs in its own worktree, and its Worktree bar.
    const branchBadge = el('span', { className: 'af-badge af-branch', attrs: { hidden: '', 'data-testid': 'af-chat-branch' } });
    const worktreeBar = createWorktreeBar(sessionId, { api: deps.api, onStatus: deps.onStatus });
    const worktreeButton = headerButton(ICONS.branch, t('chat.worktree'), t('chat.worktreeTitle'), { hidden: '', 'aria-expanded': 'false', 'data-testid': 'af-chat-worktree' });
    worktreeButton.addEventListener('click', () => {
        worktreeBar.toggle();
        worktreeButton.setAttribute('aria-expanded', String(worktreeBar.isOpen));
    });
    // Agent Flow (#319): the chat on the table of the project's XR scene.
    const watchButton = headerButton(ICONS.flow, t('chat.watchXr'), t('chat.watchXrTitle'), { 'data-testid': 'af-chat-watch-xr' });
    watchButton.addEventListener('click', () => {
        watchButton.disabled = true;
        deps.api.watchInXr(sessionId)
            .then(({ scenes }) => {
                deps.onStatus(scenes > 0 ? t('chat.watchXrFollowing') : t('chat.watchXrNoScene'));
            })
            .catch((error: unknown) => deps.onStatus(error instanceof Error ? error.message : String(error)))
            .finally(() => {
                watchButton.disabled = false;
            });
    });
    // #984: opening the chat's claude.ai link says what happened, and when no browser takes it (a
    // machine with no default browser, or a launcher that fails) it points at Copy link instead of
    // showing the launcher's raw error.
    const openChatLink = (url: string): void => {
        void Promise.resolve()
            .then(() => deps.openLink?.(url))
            .then(() => deps.onStatus(t('chat.openIn.opened', { app: 'claude.ai' })), () => deps.onStatus(t('chat.openIn.noBrowser')));
    };
    // #431: one Claude Code session everywhere. #984: claude.ai is an entry of Open in; once the chat is
    // shared, its badge opens it, copies its link or stops sharing (no separate Share button).
    const remoteBadge = el('button', { className: 'af-badge af-remote', attrs: { type: 'button', hidden: '', 'aria-haspopup': 'menu', 'data-testid': 'af-chat-remote-link' } });
    remoteBadge.addEventListener('click', () => {
        const url = state?.remoteControl?.url ?? null;
        const rect = remoteBadge.getBoundingClientRect();
        showContextMenu([
            { label: t('chat.remoteMenu.open'), enabled: !!url && !!deps.openLink, testId: 'af-remote-open', run: () => url && openChatLink(url) },
            {
                label: t('chat.remoteMenu.copy'), enabled: !!url, testId: 'af-remote-copy', run: () => {
                    if (url) {
                        deps.copy(url);
                        deps.onStatus(t('chat.remoteCopied'));
                    }
                },
            },
            {
                label: t('chat.remoteMenu.stop'), testId: 'af-remote-stop', run: () => {
                    deps.api.setRemoteControl(sessionId, false)
                        .then((remote) => {
                            if (remote !== false) {
                                deps.onStatus(remote.error ? t('chat.shareFailed', { error: remote.error }) : t('chat.unshared'));
                            }
                        })
                        .catch((error: unknown) => deps.onStatus(errorText(error)));
                },
            },
        ], rect.left, rect.bottom + 2, { label: t('chat.remoteBadge') });
    });
    // #431, #953: the agent's own CLI resumes a session (claude --resume, codex resume, gemini --resume): an "Open in" entry.
    let agentSync: ChatSyncAgentView | null = null;
    let agentSyncRef: string | null = null;
    const continueLine = (current: AgentSessionState | null): string | null => {
        const template = agentSync?.continueCommand;
        return template && current?.agentSessionId ? template.replace('{id}', current.agentSessionId) : null;
    };
    const continueInTerminal = (): void => {
        const run = deps.runInTerminal;
        if (!run) {
            return;
        }
        run(agentSync ? `${agentSync.tool}: ${state?.title ?? t('chat.title')}` : t('chat.terminalLabel', { title: state?.title ?? t('chat.title') }), (cols, rows) => deps.api.continueInTerminal(sessionId, cols, rows).then((opened) => ({ ...opened.terminal, command: opened.command })))
            .catch((error: unknown) => deps.onStatus(errorText(error)));
    };
    // Adrian, 12-dic: "Open in" lists the official apps of the chat's agent (shared core `openTargets`).
    // #984: only the ones that can open it here.
    const shareAndOpen = (): void => {
        const open = (url: string | null | undefined): void => {
            if (url) {
                openChatLink(url);
            }
        };
        if (state?.remoteControl?.active) {
            open(state.remoteControl.url);
            return;
        }
        deps.onStatus(t('chat.openIn.waiting'));
        deps.api.setRemoteControl(sessionId, true)
            .then((remote) => {
                if (remote === false) {
                    return;
                }
                if (remote.error) {
                    // #1053: a missing claude.ai sign-in (an API key) is said as what to do, not as the raw reason.
                    deps.onStatus(remote.signIn ? t('chat.openIn.why.claudeWebSignIn') : t('chat.shareFailed', { error: remote.error }));
                } else if (remote.url) {
                    open(remote.url);
                } else {
                    deps.onStatus(t('chat.shared'));
                }
            })
            .catch((error: unknown) => deps.onStatus(errorText(error)));
    };
    const openInButton = headerButton(ICONS.openIn, t('chat.openIn'), t('chat.openInTitle'), { hidden: '', 'aria-haspopup': 'menu', 'data-testid': 'af-chat-open-in' });
    openInButton.addEventListener('click', () => {
        const current = state;
        if (!current || !agentSync) {
            return;
        }
        const remote = current.remoteControl;
        const entries = openInEntries(agentSync.openIn, {
            hasSession: !!current.agentSessionId,
            busy: current.status === 'running' || current.status === 'awaiting',
            canRunTerminal: !!deps.runInTerminal,
            canOpenLinks: !!deps.openLink,
            claudeAi: remote?.available === false ? 'none' : remote?.active ? 'shared' : remote?.signIn ? 'sign-in' : 'ready',
        }, (key) => t(key));
        const rect = openInButton.getBoundingClientRect();
        showContextMenu(entries.map((entry) => ({
            label: entry.label,
            enabled: entry.enabled,
            testId: `af-open-in-${entry.id}`,
            title: entry.why,
            run: () => {
                switch (entry.action) {
                    case 'terminal':
                        continueInTerminal();
                        break;
                    case 'link':
                        deps.api.openInApp(sessionId, entry.id)
                            .then(() => deps.onStatus(t('chat.openIn.opened', { app: entry.label })))
                            .catch((error: unknown) => deps.onStatus(errorText(error)));
                        break;
                    case 'share':
                    case 'open-shared':
                        shareAndOpen();
                        break;
                    default:
                        deps.onStatus(entry.why);
                }
            },
        })), rect.left, rect.bottom + 2, { label: t('chat.openIn') });
    });
    // #538: the chat's less frequent actions, in a menu (Export as Markdown).
    const moreButton = headerButton(ICONS.more, t('chat.more'), t('chat.more'), { 'aria-haspopup': 'menu', 'data-testid': 'af-chat-more' });
    moreButton.addEventListener('click', () => {
        const rect = moreButton.getBoundingClientRect();
        const line = continueLine(state);
        showContextMenu([
            { label: t('chat.exportMarkdown'), enabled: state !== null, testId: 'af-chat-export', run: () => {
                if (state) {
                    deps.exportMarkdown?.(state);
                }
            } },
            // #953: the tool's own command, to run it anywhere.
            ...(line && agentSync ? [{ label: t('chat.continueCopy', { tool: agentSync.tool }), enabled: true, testId: 'af-chat-copy-continue', run: () => {
                deps.copy(line);
                deps.onStatus(t('chat.continueCopied', { command: line }));
            } }] : []),
        ], rect.left, rect.bottom + 2, { label: t('chat.more') });
    });
    const header = el('header', { className: 'af-chat-header' }, [
        el('div', { className: 'af-chat-heading' }, [title, el('div', { className: 'af-chat-sub' }, [agentLabel, connectionChip, branchBadge, remoteBadge, statusPill])]),
        usageMeter,
        worktreeButton,
        openInButton,
        watchButton,
        ...(deps.exportMarkdown ? [moreButton] : []),
        changesButton,
    ]);

    // ---- Transcript --------------------------------------------------------
    // #511: aria-busy while the agent streams, so a screen reader reads the reply once it is complete.
    const transcript = el('div', { className: 'af-transcript', attrs: { role: 'log', 'aria-live': 'polite', 'aria-busy': 'true', 'aria-label': t('chat.conversation'), 'data-testid': 'af-transcript' } });
    // #510: until the first load resolves a skeleton shows, never the empty prompt (restored tabs flashed it).
    const skeleton = el('div', { className: 'af-skeleton', attrs: { 'data-testid': 'af-chat-loading' } }, [
        el('span', { className: 'sr-only', text: t('chat.loading') }),
        ...['is-user', 'is-long', 'is-short'].map((kind) => el('span', { className: `af-skeleton-bar ${kind}`, attrs: { 'aria-hidden': 'true' } })),
    ]);
    const loadErrorText = el('p', { className: 'af-load-error-text' });
    const retryButton = el('button', { className: 'ui-button is-sm', text: t('chat.retry'), attrs: { type: 'button', 'data-testid': 'af-chat-retry' } });
    retryButton.addEventListener('click', () => {
        retryButton.disabled = true;
        void reload().finally(() => {
            retryButton.disabled = false;
        });
    });
    const loadErrorBox = el('div', { className: 'af-notice is-error af-load-error', attrs: { role: 'alert', hidden: '', 'data-testid': 'af-chat-error' } }, [loadErrorText, retryButton]);
    const starters = el('div', { className: 'af-starters', attrs: { role: 'group', 'aria-label': t('chat.starters') } }, starterPrompts().map((key: MessageKey) => {
        const chip = el('button', { className: 'af-starter', attrs: { type: 'button', 'data-testid': 'af-starter' } }, [el('span', { className: 'af-starter-text', text: t(key) }), icon(ICONS.starter, 'af-starter-icon')]);
        chip.addEventListener('click', () => insertText(t(key)));
        return chip;
    }));
    const empty = el('div', { className: 'af-empty ui-empty', attrs: { hidden: '' } }, [
        el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(ICONS.spark)]),
        el('h3', { className: 'ui-empty-title', text: t('chat.empty.heading') }),
        el('p', { className: 'ui-empty-text', text: t('chat.empty.text') }),
        starters,
    ]);
    // #531: "Forked from ..." at the top of a forked chat.
    const forkNote = el('p', { className: 'af-fork-note muted', attrs: { hidden: '', 'data-testid': 'af-fork-note' } });
    // #953: the tool changed the conversation outside Code-XR (it was read again from the tool).
    const syncNote = el('p', { className: 'af-sync-banner', attrs: { hidden: '', role: 'status', 'data-testid': 'af-chat-sync-note' } });
    transcript.append(skeleton, loadErrorBox, forkNote, syncNote, empty);
    let stickToBottom = true;
    // #510: when the reader scrolled up, new output raises this pill instead of arriving unseen.
    const newActivity = el('button', { className: 'af-new-activity', attrs: { type: 'button', hidden: '', title: t('chat.newActivityTitle'), 'data-testid': 'af-new-activity' } }, [
        icon(ICONS.down),
        el('span', { text: t('chat.newActivity') }),
    ]);
    newActivity.addEventListener('click', () => {
        stickToBottom = true;
        newActivity.hidden = true;
        transcript.scrollTop = transcript.scrollHeight;
    });
    transcript.addEventListener('scroll', () => {
        stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
        if (stickToBottom) {
            newActivity.hidden = true;
        }
    });
    // #589: the turn navigator rail beside the transcript.
    const turnRail = createTurnRail({ nodeFor: (itemId) => rendered.get(`user:${itemId}`)?.node ?? null });
    const transcriptArea = el('div', { className: 'af-transcript-area' }, [transcript, turnRail.element, newActivity]);
    // #511: speaks transitions only (finished, needs permission, error), never the stream.
    const announcer = el('div', { className: 'sr-only', attrs: { role: 'status', 'data-testid': 'af-chat-announcer' } });

    // ---- Plan --------------------------------------------------------------
    const planList = el('ol', { className: 'af-plan-list' });
    const planSummary = el('summary', { className: 'af-plan-summary' });
    const plan = el('details', { className: 'af-plan', attrs: { open: '', hidden: '', 'data-testid': 'af-plan' } }, [planSummary, planList]);
    // #587: the agent's subagents, each with its state and (when it allows it) its own Stop.
    const subagentStrip = createSubagentStrip({ cancel: (child) => deps.api.cancelSubagent(sessionId, child), onStatus: (message) => deps.onStatus(message) });

    // ---- Composer ----------------------------------------------------------
    // #511: a combobox whose popup is the slash commands (or the attachment bar's `@` list).
    const input = el('textarea', {
        className: 'af-input',
        attrs: { rows: '3', placeholder: t('chat.placeholder'), 'aria-label': t('chat.message'), role: 'combobox', 'aria-expanded': 'false', 'aria-haspopup': 'listbox', 'data-testid': 'af-input' },
    });
    // #487: grows with its text on WebKit too, which has no `field-sizing`.
    const fitInput = autosizeTextarea(input);
    const bar = createAttachmentBar(input, { ...deps.attachments, contextMentions: true });
    /** #528: the prompt library of the chat's project, read when the chat loads and each time `/` opens the list. */
    let prompts: readonly PromptCommandView[] = [];
    const refreshPrompts = (): void => {
        deps.api.listPrompts(sessionId).then((list) => {
            prompts = list;
            if (!disposed && input.value.startsWith('/')) {
                showSlash();
            }
        }, () => undefined);
    };
    const snapshots: ComposerSnapshots = {
        selection: () => {
            const selection = deps.attachments.activeSelection();
            return selection?.kind === 'selection' ? selection : null;
        },
        activeFile: () => deps.attachments.activeFile?.() ?? null,
        problems: () => deps.attachments.problems?.() ?? '',
        terminal: () => deps.attachments.terminalOutput?.() ?? '',
    };
    slashPopupCount += 1;
    const slashId = `af-slash-${slashPopupCount}`;
    const slashPopup = el('ul', { className: 'chat-mention af-slash', attrs: { role: 'listbox', id: slashId, hidden: '', 'aria-label': t('chat.commands') } });
    let slashItems: SlashSuggestion[] = [];
    let slashSelected = 0;
    // The attachment bar shows and hides its own popup: the combobox follows it.
    const mentionObserver = new MutationObserver(() => syncCombobox());
    mentionObserver.observe(bar.popup, { attributes: true, attributeFilter: ['hidden'] });
    // #943: the composer's key hint while the agent works (and the double-Esc prompt).
    const composerHint = el('p', { className: 'af-composer-hint muted', attrs: { hidden: '', 'data-testid': 'af-composer-hint' } });
    const queueCards = createQueueCards<PromptAttachment[]>({
        sendNow: (message) => void sendNow(message),
        edit: (id, text) => {
            queue = editQueued(queue, id, text);
            updateSendButton();
        },
        remove: (id) => {
            queue = removeQueued(queue, id);
            updateSendButton();
        },
        focusComposer: () => input.focus(),
    });
    // #592: the read-only side question box.
    const sidePanel = createSidePanel({
        ask: (question) => deps.api.askSide(sessionId, question),
        stop: (sideId) => deps.api.closeSide(sessionId, sideId),
        insert: (text) => insertText(text),
        copy: (text) => deps.copy(text),
        onStatus: (message) => deps.onStatus(message),
        onClose: () => input.focus(),
    });
    const sideButton = el('button', { className: 'icon-button', attrs: { type: 'button', hidden: '', title: t('side.openTitle'), 'aria-label': t('side.open'), 'data-testid': 'af-side-open' } }, [icon(ICONS.side)]);
    sideButton.addEventListener('click', () => openSide());
    const modeSelect = el('select', { className: 'af-select', attrs: { 'aria-label': t('chat.agentMode'), hidden: '', 'data-testid': 'af-mode' } });
    const optionsSlot = el('span', { className: 'af-options' });
    const sendButton = el('button', { className: 'af-send', attrs: { type: 'button', 'aria-label': t('chat.send'), title: sendTitle(), 'data-testid': 'af-send' } }, [icon(ICONS.send)]);
    // #951: the microphone button and the dictation panel (composerDictation.ts).
    const dictation = deps.dictation
        ? createComposerDictation({ api: deps.dictation, input, keyLabel: () => deps.dictationKey?.() ?? '', onInput: () => { fitInput(); updateSendButton(); }, announce: (text) => announce(text) })
        : null;
    const composer = el('div', { className: 'af-composer' }, [
        bar.chips,
        el('div', { className: 'af-input-wrap' }, [input, bar.popup, slashPopup]),
        ...(dictation ? [dictation.panel] : []),
        composerHint,
        el('div', { className: 'af-composer-row' }, [bar.attachButton, sideButton, el('label', { className: 'af-option' }, [el('span', { className: 'af-option-name', text: t('chat.mode') }), modeSelect]), optionsSlot, el('span', { className: 'af-spacer' }), ...(dictation ? [dictation.button] : []), sendButton]),
    ]);
    dictation?.attach(composer);

    // #586: suggested next prompts over the composer; a chip fills the composer, never sends.
    const suggestions = createSuggestionChips((text, files) => {
        insertText(text);
        files.forEach((path) => bar.restore({ kind: 'file', path }));
    });
    const element = el('section', { className: 'af-chat', attrs: { 'data-testid': 'af-chat', 'data-session': sessionId } }, [header, worktreeBar.element, transcriptArea, subagentStrip.element, plan, suggestions.element, sidePanel.element, queueCards.element, connectionBanner, composer, announcer]);

    // ---- Rendering ---------------------------------------------------------
    function schedule(): void {
        if (frame || disposed) {
            return;
        }
        frame = requestAnimationFrame(() => {
            frame = 0;
            render();
        });
    }

    /** #510: skeleton, load error, empty prompt or conversation; #511: aria-busy while loading or streaming. */
    function updatePhase(): void {
        const phase = chatPhase(state, loadError);
        skeleton.hidden = phase !== 'loading';
        loadErrorBox.hidden = phase !== 'error';
        empty.hidden = phase !== 'empty';
        transcript.setAttribute('aria-busy', String(phase === 'loading' || state?.status === 'running'));
    }

    /** #1096: the header chip and, while the agent is not connected, the line above the composer. */
    function renderConnection(current: AgentSessionState): void {
        const label = chatConnectionLabel(current.connection);
        connectionChip.hidden = label === null;
        connectionChip.textContent = label?.text ?? '';
        connectionChip.dataset['tone'] = label?.tone ?? '';
        const banner = chatConnectionBanner(current.connection, current.agentName);
        connectionBanner.hidden = banner === null;
        connectionText.textContent = banner?.text ?? '';
        connectionBanner.dataset['state'] = current.connection?.state ?? '';
        reconnectButton.hidden = banner?.reconnect !== true;
        reconnectButton.title = t('agentHub.conn.reconnectTitle', { agent: current.agentName });
    }

    function render(): void {
        updatePhase();
        if (!state) {
            return;
        }
        title.textContent = state.title;
        agentLabel.textContent = state.agentName;
        statusPill.textContent = statusText(state);
        statusPill.dataset['status'] = state.status;
        renderConnection(state);
        changesButton.hidden = state.pendingChanges === 0 || !deps.openChanges;
        setHeaderLabel(changesButton, t('chat.changesCount', { count: state.pendingChanges }), t('chat.changesTitle', { count: state.pendingChanges }));
        // #944: shown as soon as the chat is loaded, so the inspector is there before the first answer.
        usageMeter.hidden = false;
        usageMeter.classList.remove('is-low');
        usageMeter.textContent = t('chat.contextUnknown');
        usageMeter.title = t('chat.contextOpen');
        if (state.usage) {
            // #523: "Context 41k / 200k · $0.42"; no figure (never $0.00) when the agent reports no cost.
            const cost = formatAgentCost(state.usage.cost, getLocale());
            usageMeter.textContent = t('chat.context', { tokens: formatTokens(state.usage.used, state.usage.size) }) + (cost ? ` · ${cost}` : '');
            usageMeter.title = `${t('chat.contextTitle', { used: state.usage.used.toLocaleString(), size: state.usage.size.toLocaleString() })}\n${cost ? t('chat.costTitle', { cost }) : t('chat.costNone')}\n${t('chat.contextOpen')}`;
            // #588: 20 % or less of the window left: said in words, not only by the colour.
            const low = contextWarning(state.usage);
            usageMeter.classList.toggle('is-low', low !== null);
            if (low) {
                usageMeter.textContent += ` · ${t('chat.contextLow', { percent: low.percentLeft })}`;
                usageMeter.title += `\n${t('chat.contextLowTitle')}`;
            }
        }
        const worktree = state.worktree;
        branchBadge.hidden = !worktree;
        worktreeButton.hidden = !worktree;
        if (worktree) {
            branchBadge.textContent = worktree.removed ? t('chat.discarded', { branch: branchLabel(worktree) }) : branchLabel(worktree);
            branchBadge.title = branchTitle(worktree);
            worktreeBar.update(state);
        }
        // #1063: say it before the person types, not after Send drops the message.
        const readOnly = !!worktree?.removed;
        input.readOnly = readOnly;
        input.placeholder = readOnly ? t('chat.readOnlyPlaceholder') : t('chat.placeholder');
        input.setAttribute('aria-readonly', String(readOnly));
        if (escapeArmedAt !== null && state.status !== 'running' && state.status !== 'awaiting') {
            disarmEscape();
        }
        renderRemote(state);
        const grew = drawnItems !== null && drawnItems !== state.items;
        drawnItems = state.items;
        renderItems(state);
        turnRail.update(state.items);
        renderFork(state);
        markStreaming(state);
        renderPlan(state.plan);
        subagentStrip.update(state.subagents);
        suggestions.update(state, deps.metricThresholds?.() ?? null);
        renderControls(state);
        updateSendButton();
        if (stickToBottom) {
            transcript.scrollTop = transcript.scrollHeight;
        } else if (grew) {
            newActivity.hidden = false;
        }
    }

    /** #531: the fork note, and "Fork from here" only on the messages main lists (rendered nodes are cached). */
    function renderFork(current: AgentSessionState): void {
        const sync = current.sync;
        syncNote.hidden = !sync?.updatedElsewhere;
        syncNote.textContent = sync?.updatedElsewhere ? t(sync.conflict ? 'chat.syncConflict' : 'chat.syncUpdated', { tool: sync.tool }) : '';
        forkNote.hidden = !current.forkedFrom;
        forkNote.textContent = current.forkedFrom ? t('chat.forkedFrom', { title: current.forkedFrom.title }) : '';
        for (const button of transcript.querySelectorAll<HTMLButtonElement>('button[data-fork-id]')) {
            button.hidden = !deps.forkChat || !canOfferFork(current, button.dataset['forkId'] ?? '');
        }
    }

    /** The caret sits on the reply being written, and only while the turn runs (rendered nodes are cached). */
    function markStreaming(current: AgentSessionState): void {
        for (const node of transcript.querySelectorAll('.af-message.is-streaming')) {
            node.classList.remove('is-streaming');
        }
        const last = current.items.at(-1);
        if (last?.kind === 'assistant' && current.status === 'running') {
            rendered.get(`assistant:${last.id}`)?.node.classList.add('is-streaming');
        }
    }

    function renderItems(current: AgentSessionState): void {
        const seen = new Set<string>();
        let previous: Node = empty;
        // #952: the "Worked for" header after each finished turn's message, and the steps it folds.
        const turns = turnGroups.layout(current.items, workRootOf(current), currentChatPreferences().collapseFinishedTurns);
        current.items.forEach((item, index) => {
            const key = `${item.kind}:${item.id}`;
            seen.add(key);
            const cached = rendered.get(key);
            let node: HTMLElement;
            if (cached && cached.item === item) {
                node = cached.node;
            } else {
                node = renderItem(item, index, current);
                if (cached) {
                    cached.node.replaceWith(node);
                }
                rendered.set(key, { item, node });
            }
            if (previous.nextSibling !== node) {
                transcript.insertBefore(node, previous.nextSibling);
            }
            previous = node;
            node.classList.toggle('is-turn-folded', turns.folded.has(index));
            const header = turns.headers.get(index);
            if (header) {
                if (previous.nextSibling !== header) {
                    transcript.insertBefore(header, previous.nextSibling);
                }
                previous = header;
            }
        });
        for (const [key, entry] of rendered) {
            if (!seen.has(key)) {
                entry.node.remove();
                rendered.delete(key);
            }
        }
    }

    /** #431: the "On claude.ai" badge follows the chat's Remote Control state (#984: no Share button). */
    function renderRemote(current: AgentSessionState): void {
        const remote = current.remoteControl;
        remoteBadge.hidden = !remote?.active;
        remoteBadge.textContent = t('chat.remoteBadge');
        remoteBadge.title = remote?.url ? t('chat.remoteBadgeUrlTitle', { url: remote.url }) : t('chat.remoteBadgeTitle');
        if (agentSyncRef !== current.agentRef) {
            agentSyncRef = current.agentRef;
            void deps.api.listAgents().then((agents) => {
                agentSync = agents.find((agent) => agent.ref === current.agentRef)?.chatSync ?? null;
                if (state) {
                    renderRemote(state);
                }
            }, () => undefined);
        }
        openInButton.hidden = !agentSync || agentSync.openIn.length === 0 || !!current.worktree?.removed;
    }

    function renderItem(item: TranscriptItem, index: number, current: AgentSessionState): HTMLElement {
        switch (item.kind) {
            case 'user': {
                const actions = el('div', { className: 'af-message-actions' });
                if (item.checkpoint && deps.restoreCheckpoint) {
                    const restore = el('button', { className: 'af-link-button', attrs: { type: 'button', title: t('chat.restoreTitle'), 'data-testid': 'af-restore' } }, [icon(ICONS.restore), el('span', { text: t('chat.restore') })]);
                    const checkpoint = item.checkpoint;
                    const confirmBox = el('div', { className: 'af-restore-confirm', attrs: { hidden: '', role: 'group', 'aria-label': t('chat.restoreGroup'), 'data-testid': 'af-restore-confirm' } });
                    restore.addEventListener('click', () => {
                        if (state) {
                            restore.disabled = true;
                            confirmRestore(state, checkpoint, confirmBox).finally(() => {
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
            const toolCard = item.toolCallId ? rendered.get(`tool:${item.toolCallId}`)?.node : undefined;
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
            const current = state;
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
            if (state?.worktree) {
                // AF12: the file is in the chat's worktree; the editor shows the project's own copy.
                deps.onStatus(t('chat.inWorktree', { label, path: state.worktree.path }));
                return;
            }
            deps.openFile(path, line);
        });
        return link;
    }

    function renderPlan(entries: readonly PlanEntryView[]): void {
        plan.hidden = entries.length === 0;
        if (entries.length === 0) {
            return;
        }
        const done = entries.filter((entry) => entry.status === 'completed').length;
        planSummary.textContent = t('chat.plan', { done, total: entries.length });
        planList.replaceChildren(...entries.map((entry) => el('li', { className: 'af-plan-entry', attrs: { 'data-status': entry.status } }, [
            el('span', { className: 'af-plan-mark', attrs: { 'aria-hidden': 'true', 'data-status': entry.status } }),
            el('span', { text: entry.content }),
        ])));
    }

    let renderedModes = '';
    let renderedOptions = '';
    function renderControls(current: AgentSessionState): void {
        const modesKey = JSON.stringify(current.modes);
        if (modesKey !== renderedModes) {
            renderedModes = modesKey;
            modeSelect.hidden = !current.modes || current.modes.available.length === 0;
            modeSelect.replaceChildren(...(current.modes?.available ?? []).map((mode) => {
                const option = el('option', { text: mode.name, attrs: { value: mode.id, title: mode.description ?? '' } });
                option.selected = mode.id === current.modes?.current;
                return option;
            }));
        }
        const optionsKey = JSON.stringify(current.configOptions);
        if (optionsKey !== renderedOptions) {
            renderedOptions = optionsKey;
            optionsSlot.replaceChildren(...current.configOptions.map((option) => configSelect(option)));
        }
    }

    /** One of the agent's options (model, effort...): its name stays visible above the value (visual polish V4). */
    function configSelect(option: ConfigOptionView): HTMLElement {
        const select = el('select', { className: 'af-select', attrs: { 'aria-label': option.name, title: option.name, 'data-option': option.id } });
        select.append(...option.values.map((value) => {
            const node = el('option', { text: configValueLabel(value), attrs: { value: value.id, title: value.description ?? '' } });
            node.selected = value.id === option.current;
            return node;
        }));
        const chosen = option.values.find((value) => value.id === option.current);
        if (chosen) {
            // The full name and what it means, also when the picker is too narrow for it.
            select.title = `${option.name}: ${configValueLabel(chosen)}${chosen.description && !configValueLabel(chosen).includes(chosen.description) ? ` (${chosen.description})` : ''}`;
        }
        select.addEventListener('change', () => {
            deps.api.setConfigOption(sessionId, option.id, select.value).catch((error: unknown) => deps.onStatus(errorText(error)));
        });
        return el('label', { className: 'af-option' }, [el('span', { className: 'af-option-name', text: option.name }), select]);
    }

    modeSelect.addEventListener('change', () => {
        deps.api.setMode(sessionId, modeSelect.value).catch((error: unknown) => deps.onStatus(errorText(error)));
    });

    // ---- Composer behaviour ------------------------------------------------
    function updateSendButton(): void {
        const action = state ? composerAction(state, input.value) : 'none';
        sendButton.replaceChildren(icon(action === 'stop' ? ICONS.stop : ICONS.send));
        const label = action === 'stop' ? t('chat.stop') : action === 'queue' ? t('chat.queue') : t('chat.send');
        sendButton.setAttribute('aria-label', label);
        sendButton.title = action === 'stop' ? t('chat.stopTitle') : action === 'queue' ? label : sendTitle();
        sendButton.disabled = action === 'none';
        sendButton.dataset['action'] = action;
        const armed = escapeArmedAt !== null;
        const busy = isBusy();
        composerHint.hidden = !armed && !busy;
        composerHint.classList.toggle('is-armed', armed);
        const queueKey = currentChatPreferences().sendKey === 'ctrlEnter' ? t('chat.queueKeyCtrl') : t('chat.queueKey');
        composerHint.textContent = armed
            ? t('chat.escAgain')
            : t(state?.steering ? 'chat.hintSteer' : 'chat.hintInterrupt', { queueKey, nowKey: sendNowKey() });
        queueCards.update(queue, state?.steering === true);
        sideButton.hidden = state?.sideQuestions !== true;
    }

    /** #943: a turn runs, or a message is on its way to start one. */
    function isBusy(): boolean {
        return sending || state?.status === 'running' || state?.status === 'awaiting';
    }

    /**
     * #943: "Send now". Into the running turn when the agent steers; else the
     * turn is stopped (ACP `session/cancel`, its end marked interrupted) and
     * the message goes first once it has stopped. Nothing running: a send.
     */
    async function sendNow(message: QueuedMessage<PromptAttachment[]>): Promise<void> {
        if (!state || disposed) {
            return;
        }
        const strategy = sendNowStrategy({ running: isBusy(), canSteer: state.steering === true });
        if (strategy === 'steer') {
            queue = takeQueued(queue, message.id)?.rest ?? queue;
            updateSendButton();
            let outcome: 'injected' | 'idle' | 'unsupported';
            try {
                outcome = await deps.api.steer(sessionId, message.text, message.payload);
            } catch (error) {
                // Not taken: it waits again, first.
                queue = [{ ...message, now: false }, ...queue];
                updateSendButton();
                deps.onStatus(errorText(error));
                return;
            }
            if (outcome === 'injected') {
                announce(t('queue.steered'));
                return;
            }
            if (outcome === 'idle') {
                queue = [{ ...message, now: false }, ...queue];
                drainQueue();
                return;
            }
        }
        queue = promoteForInterrupt(queue, message);
        if (strategy === 'send' && !sending) {
            drainQueue();
            return;
        }
        updateSendButton();
        announce(t('queue.interrupting'));
        deps.api.cancel(sessionId, { sendNow: true }).catch((error: unknown) => deps.onStatus(errorText(error)));
    }

    function openSide(): void {
        if (state?.sideQuestions !== true) {
            deps.onStatus(t('side.unavailable'));
            return;
        }
        sidePanel.open();
    }

    function disarmEscape(): void {
        escapeArmedAt = null;
        if (escapeTimer) {
            clearTimeout(escapeTimer);
            escapeTimer = 0;
        }
    }

    /** #510: Esc in the composer: the first press arms, a second one within 1.5 s stops the turn. */
    function handleEscape(event: KeyboardEvent): void {
        if (!state) {
            return;
        }
        const now = performance.now();
        const intent = escapeIntent(state.status, escapeArmedAt, now);
        if (intent === 'none') {
            return;
        }
        event.preventDefault();
        disarmEscape();
        if (intent === 'arm') {
            escapeArmedAt = now;
            escapeTimer = window.setTimeout(() => {
                escapeTimer = 0;
                escapeArmedAt = null;
                updateSendButton();
            }, ESCAPE_STOP_WINDOW_MS);
            announce(t('chat.escAgain'));
        } else {
            deps.api.cancel(sessionId).catch((error: unknown) => deps.onStatus(errorText(error)));
        }
        updateSendButton();
    }

    function announce(text: string): void {
        announcer.textContent = '';
        requestAnimationFrame(() => {
            if (!disposed) {
                announcer.textContent = text;
            }
        });
    }

    function insertText(text: string): void {
        input.value = input.value ? `${input.value}\n${text}` : text;
        fitInput();
        input.focus();
        updateSendButton();
    }

    function toPromptAttachments(text: string, items: readonly ChatAttachment[]): PromptAttachment[] {
        return promptAttachmentsFor(text, items, snapshots, prompts, state?.commands ?? []);
    }

    // ---- #522: images pasted or dropped into the composer --------------------
    /** A small JPEG/PNG data URL of the image, for its chip and the message in the transcript. */
    async function thumbnailOf(file: Blob): Promise<string> {
        const bitmap = await createImageBitmap(file);
        try {
            const size = thumbnailSize(bitmap.width, bitmap.height);
            const canvas = document.createElement('canvas');
            canvas.width = size.width;
            canvas.height = size.height;
            canvas.getContext('2d')?.drawImage(bitmap, 0, 0, size.width, size.height);
            const url = canvas.toDataURL('image/jpeg', 0.7);
            return url.length <= MAX_IMAGE_THUMBNAIL_CHARS ? url : canvas.toDataURL('image/jpeg', 0.4);
        } finally {
            bitmap.close();
        }
    }

    function base64Of(file: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const url = String(reader.result ?? '');
                resolve(url.slice(url.indexOf(',') + 1));
            };
            reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
            reader.readAsDataURL(file);
        });
    }

    /** Attaches the images among `files`; true when there was at least one image (so the paste or drop is handled). */
    function attachImages(files: readonly File[]): boolean {
        const images = files.filter((file) => file.type.startsWith('image/'));
        if (images.length === 0) {
            return false;
        }
        for (const file of images) {
            const count = bar.items().filter((item) => item.kind === 'image').length;
            const rejected = imageRejection(file.type, file.size, count, state?.promptImages);
            if (rejected) {
                deps.onStatus(t(rejected));
                continue;
            }
            Promise.all([base64Of(file), thumbnailOf(file)]).then(([data, thumbnail]) => {
                if (!disposed) {
                    bar.restore({ kind: 'image', mimeType: file.type, data, name: file.name || `image-${count + 1}.${file.type.split('/')[1] ?? 'png'}`, thumbnail });
                }
            }, () => deps.onStatus(t('chat.image.unreadable')));
        }
        return true;
    }

    input.addEventListener('paste', (event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (attachImages(files)) {
            event.preventDefault();
        }
    });
    input.addEventListener('dragover', (event) => {
        if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === 'file' && item.type.startsWith('image/'))) {
            event.preventDefault();
        }
    });
    input.addEventListener('drop', (event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (attachImages(files)) {
            event.preventDefault();
        }
    });

    function submit(): void {
        if (!state) {
            return;
        }
        const action = composerAction(state, input.value);
        if (action === 'stop') {
            deps.api.cancel(sessionId).catch((error: unknown) => deps.onStatus(errorText(error)));
            return;
        }
        if (action === 'none') {
            return;
        }
        const text = input.value;
        const attachments = toPromptAttachments(text, bar.items());
        input.value = '';
        fitInput();
        bar.clear();
        hideSlash();
        stickToBottom = true;
        // #574: a message sent while the previous one is still on its way (the chat's
        // status has not turned to running yet) waits in the queue too.
        if (action === 'queue' || sending) {
            queue = enqueue(queue, newQueued(text, attachments));
            updateSendButton();
            return;
        }
        send(text, attachments);
    }

    function newQueued(text: string, attachments: PromptAttachment[]): QueuedMessage<PromptAttachment[]> {
        queueSeq += 1;
        return { id: `q${queueSeq}`, text, payload: attachments };
    }

    /** #943: Alt/Option+Enter: the composer's message goes now (interrupting or steering) instead of queueing. */
    function submitNow(): void {
        if (!state || !input.value.trim() || !isBusy()) {
            submit();
            return;
        }
        const text = input.value;
        const attachments = toPromptAttachments(text, bar.items());
        input.value = '';
        fitInput();
        bar.clear();
        hideSlash();
        stickToBottom = true;
        void sendNow(newQueued(text, attachments));
    }

    /**
     * True from a send until the main process has finished that turn (`prompt`
     * resolves after the turn's wrap-up). The queue drains only then: draining on
     * the turn-end event raced the wrap-up and the main process refused the
     * message (#574).
     */
    let sending = false;

    function send(text: string, attachments: PromptAttachment[]): void {
        sending = true;
        deps.api.prompt(sessionId, text, attachments)
            .catch((error: unknown) => deps.onStatus(errorText(error)))
            .finally(() => {
                sending = false;
                if (!disposed) { drainQueue(); }
            });
    }

    function drainQueue(): void {
        if (!state || sending || state.status === 'running' || state.status === 'awaiting') {
            return;
        }
        const next = nextToSend(queue);
        if (next) {
            queue = next.rest;
            send(next.message.text, next.message.payload);
        }
        updateSendButton();
    }

    function showSlash(): void {
        slashItems = state ? slashSuggestions(input.value, mergeSlashCommands(state.commands, prompts)) : [];
        slashPopup.hidden = slashItems.length === 0;
        slashSelected = Math.min(slashSelected, Math.max(0, slashItems.length - 1));
        slashPopup.replaceChildren(...slashItems.map((command, index) => {
            const row = el('li', { className: 'chat-mention-row', attrs: { role: 'option', id: `${slashId}-${index}`, 'aria-selected': String(index === slashSelected) } }, [
                el('span', { className: 'af-slash-name', text: `/${command.name}` }),
                el('span', { className: 'muted', text: ` ${command.description}` }),
                ...(command.library ? [el('span', { className: 'af-slash-badge', text: t(command.library === 'builtin' ? 'chat.prompt.builtin' : 'chat.prompt.project') })] : []),
            ]);
            row.addEventListener('mousedown', (event) => {
                event.preventDefault();
                pickSlash(index);
            });
            return row;
        }));
        syncCombobox();
    }

    function hideSlash(): void {
        slashItems = [];
        slashPopup.hidden = true;
        syncCombobox();
    }

    /** #511: the combobox state of the composer: which popup it controls, whether one is open, the active option. */
    function syncCombobox(): void {
        const slashOpen = !slashPopup.hidden;
        const mentionOpen = !bar.popup.hidden;
        input.setAttribute('aria-expanded', String(slashOpen || mentionOpen));
        if (slashOpen) {
            input.setAttribute('aria-controls', slashId);
            input.setAttribute('aria-activedescendant', `${slashId}-${slashSelected}`);
            return;
        }
        if (bar.popup.id) {
            input.setAttribute('aria-controls', bar.popup.id);
        }
        if (!mentionOpen) {
            input.removeAttribute('aria-activedescendant');
        }
    }

    function pickSlash(index: number): void {
        const command = slashItems[index];
        if (command) {
            input.value = `/${command.name} `;
            fitInput();
            hideSlash();
            input.focus();
            updateSendButton();
        }
    }

    input.addEventListener('input', () => {
        slashSelected = 0;
        if (input.value === '/') {
            // #528: an edited or new prompt file shows the next time the list opens.
            refreshPrompts();
        }
        showSlash();
        updateSendButton();
    });
    input.addEventListener('keydown', (event) => {
        if (!slashPopup.hidden && slashItems.length > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                slashSelected = (slashSelected + (event.key === 'ArrowDown' ? 1 : slashItems.length - 1)) % slashItems.length;
                showSlash();
                return;
            }
            if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault();
                pickSlash(slashSelected);
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                hideSlash();
                return;
            }
        }
        if (bar.handleKey(event)) {
            return;
        }
        // #713: Enter or Ctrl/Cmd+Enter sends, as the chat.sendKey setting says.
        const keyAction = composerKeyAction(event, currentChatPreferences().sendKey);
        if (keyAction === 'send') {
            event.preventDefault();
            submit();
            return;
        }
        if (keyAction === 'sendNow') {
            event.preventDefault();
            submitNow();
            return;
        }
        if (keyAction === 'newline') {
            // The textarea's own Enter: a new line.
            return;
        }
        if (event.key === 'Escape' && !event.isComposing) {
            if (suggestions.dismissOnEscape()) {
                event.preventDefault();
                return;
            }
            handleEscape(event);
        }
    });
    sendButton.addEventListener('click', submit);
    // #713: the tooltip follows a change of chat.sendKey.
    const stopPreferences = onChatPreferences(() => {
        updateSendButton();
        // #952: "Collapse finished turns" applies to the turns the person has not opened or folded.
        if (state) {
            renderItems(state);
        }
    });

    // ---- Lifecycle ---------------------------------------------------------
    /** #510: never rejects: a failure shows the error notice with Retry (or, over a chat on screen, a status message). */
    async function reload(): Promise<void> {
        loadError = null;
        updatePhase();
        let loaded: AgentSessionState;
        try {
            loaded = await deps.api.get(sessionId);
        } catch (error) {
            if (disposed) {
                return;
            }
            loadError = errorText(error);
            loadErrorText.textContent = t('chat.loadFailed', { error: loadError });
            if (state) {
                deps.onStatus(loadErrorText.textContent);
            }
            updatePhase();
            return;
        }
        if (disposed) {
            return;
        }
        state = loaded;
        refreshPrompts();
        rendered.forEach((entry) => entry.node.remove());
        rendered.clear();
        drawnItems = null;
        render();
        deps.onDidChange?.(state);
        if (state.unread) {
            deps.api.markRead(sessionId).catch(() => undefined);
        }
    }

    void reload();

    return {
        element,
        sessionId,
        get state() {
            return state;
        },
        handle(message: AgentSessionMessage): void {
            if (message.kind === 'side' && message.sessionId === sessionId) {
                sidePanel.handle(message.sideId, message.event);
                return;
            }
            if (message.kind !== 'event' || message.sessionId !== sessionId || !state) {
                return;
            }
            const before = state;
            state = applySessionEvent(state, message.event, message.updatedAt);
            if (message.event.type === 'turn-end') {
                // The person is looking at this chat: what just finished is read.
                if (element.isConnected) {
                    deps.api.markRead(sessionId).catch(() => undefined);
                }
                queueMicrotask(drainQueue);
            }
            if (before.title !== state.title || before.status !== state.status || before.pendingChanges !== state.pendingChanges) {
                deps.onDidChange?.(state);
            }
            const said = chatAnnouncement(before, state);
            if (said) {
                announce(said);
            }
            schedule();
        },
        focus(): void {
            input.focus();
        },
        insert: insertText,
        toggleDictation: () => dictation?.toggle(),
        attach: (item) => bar.restore(item),
        submitText(text: string): 'sent' | 'queued' | null {
            if (!state || disposed || !text.trim()) {
                return null;
            }
            stickToBottom = true;
            if (isBusy()) {
                queue = enqueue(queue, newQueued(text, []));
                updateSendButton();
                return 'queued';
            }
            send(text, []);
            return 'sent';
        },
        reload,
        askSide: openSide,
        dispose(): void {
            disposed = true;
            dictation?.dispose();
            sidePanel.dispose();
            stopPreferences();
            stopSceneSync?.();
            sceneButtons.clear();
            disarmEscape();
            mentionObserver.disconnect();
            inspector.dispose();
            if (frame) {
                cancelAnimationFrame(frame);
            }
        },
    };
}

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
function workRootOf(state: AgentSessionState): string | null {
    return state.worktree ? state.worktree.cwd : state.workspaceRoot;
}

function statusText(state: AgentSessionState): string {
    switch (state.status) {
        case 'idle':
            return t('chat.status.idle');
        case 'running':
            return t('chat.status.running');
        case 'awaiting':
            return t('chat.status.awaiting');
        case 'error':
            return t('chat.status.error');
    }
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export { lastUserIndex };
